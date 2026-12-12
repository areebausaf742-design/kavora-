import type { Message, Thread, WorkspaceSnapshot } from '@/types/workspace';

// The database assigns its own IDs and only supports appending turns. Keep the
// correspondence beside the instant workspace cache, including across reloads.
const KEY = 'kavora.workspace.api-sync.v1';
type ThreadLink = {
  remoteId: string;
  version: number;
  metadata: string;
  messages: string[];
  messageIds?: string[];
};
/**
 * Links persisted by earlier builds also carried artifact maps for the removed
 * Artifact feature. Reads ignore them and writes never recreate them, so old
 * storage keys keep loading without throwing.
 */
type Links = {
  threads: Record<string, ThreadLink>;
};
type RemoteThread = Thread & { version: number };
type RemoteMessage = Message & { artifactId?: string | null; sequence: number };
type Page<T> = { items: T[]; nextCursor: string | null };
type Detail = {
  thread: RemoteThread;
  messages: RemoteMessage[];
  /** Tolerated for older backends; never read. */
  artifacts?: unknown[];
};

const syncableStatus = (status: Message['status']): 'complete' | 'streaming' | 'stopped' =>
  status === 'error' ? 'stopped' : (status ?? 'complete');
const metadata = (t: Thread) => JSON.stringify([t.title, t.group, t.modelId]);
const fingerprint = (m: Message) =>
  JSON.stringify([
    m.role,
    m.content,
    m.thoughts ?? [],
    syncableStatus(m.status),
    m.thought ?? '',
    m.thoughtMs ?? null,
  ]);
// Browsers cap the aggregate keepalive request body to 64 KiB. Leave room for
// other requests in flight, and fall back to an ordinary fetch for larger turns.
const KEEPALIVE_BODY_LIMIT = 60_000;
const safeKeepalive = (body: string | undefined): boolean =>
  body === undefined || new TextEncoder().encode(body).byteLength <= KEEPALIVE_BODY_LIMIT;
const request = async <T>(url: string, init?: RequestInit, keepalive = false): Promise<T> => {
  const body = typeof init?.body === 'string' ? init.body : undefined;
  const response = await fetch(url, {
    credentials: 'include',
    ...init,
    ...(keepalive && safeKeepalive(body) ? { keepalive: true } : {}),
  });
  if (!response.ok) {
    const error = new Error(
      `Workspace database unavailable: ${response.status}`,
    ) as Error & { status?: number };
    error.status = response.status;
    throw error;
  }
  return response.json() as Promise<T>;
};
const write = <T>(url: string, method: string, body: unknown, keepalive = false): Promise<T> =>
  request<T>(
    url,
    {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    keepalive,
  );
const urlFor = (id: string) => `/api/threads/${encodeURIComponent(id)}`;
const messageInput = (m: Message) => ({
  role: m.role,
  content: m.content,
  thoughts: (m.thoughts ?? []).slice(0, 32),
  status: syncableStatus(m.status),
  ...(m.thought ? { thought: m.thought } : {}),
  ...(m.thoughtMs === undefined ? {} : { thoughtMs: m.thoughtMs }),
});

function readLinks(): Links {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Links>;
    return { threads: parsed.threads ?? {} };
  } catch {
    return { threads: {} };
  }
}

/** One instance per mounted workspace. All writes are serialized by the hook. */
export function createWorkspaceApiSync() {
  const links = readLinks();
  const save = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify(links));
    } catch {
      /* offline/private storage */
    }
  };
  const pages = async <T>(url: string): Promise<T[]> => {
    const items: T[] = [];
    let cursor: string | null = null;
    do {
      const page: Page<T> = await request(
        `${url}?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    return items;
  };

  async function hydrate(readCurrent: () => WorkspaceSnapshot): Promise<WorkspaceSnapshot> {
    // Fetch the thread list before changing state: a 503 must leave the local
    // cache untouched.
    const threads = await pages<RemoteThread>('/api/threads');
    const details = await Promise.all(threads.map((thread) => request<Detail>(urlFor(thread.id))));
    const current = readCurrent();
    const local = new Map(current.threads.map((t) => [t.id, t]));
    const conversations = { ...current.conversations };
    const remoteIds = new Map(
      Object.entries(links.threads).map(([id, link]) => [link.remoteId, id]),
    );
    let changed = false;
    for (const detail of details) {
      if (detail.messages.length === 0) continue;
      const remote = detail.thread;
      const id = remoteIds.get(remote.id) ?? remote.id;
      const previous = local.get(id);
      const link = links.threads[id];
      const localMessages = conversations[id] ?? [];
      // Never discard offline edits or a still-streaming reply just because the
      // server clock is ahead of the last local timestamp.
      const dirty =
        link &&
        (link.metadata !== metadata(previous ?? remote) ||
          localMessages.length !== link.messages.length ||
          localMessages.some((m, i) => fingerprint(m) !== link.messages[i]));
      if (previous && (dirty || Date.parse(previous.updatedAt) > Date.parse(remote.updatedAt))) {
        if (!link) {
          links.threads[id] = {
            remoteId: remote.id,
            version: remote.version,
            metadata: metadata(remote),
            messages: detail.messages.map(fingerprint),
            messageIds: detail.messages.map((m) => m.id),
          };
        }
        continue;
      }
      const restored: Message[] = detail.messages.map((m) => {
        const localId = link?.messageIds?.[m.sequence - 1] ?? m.id;
        return {
          id: localId,
          role: m.role,
          content: m.content,
          thoughts: m.thoughts,
          status: m.status,
          ...(m.thought ? { thought: m.thought } : {}),
          ...(m.thoughtMs === undefined ? {} : { thoughtMs: m.thoughtMs }),
        };
      });
      const next: Thread = {
        id,
        title: remote.title,
        group: remote.group,
        modelId: remote.modelId,
        updatedAt: remote.updatedAt,
      };
      local.set(id, next);
      conversations[id] = restored;
      links.threads[id] = {
        remoteId: remote.id,
        version: remote.version,
        metadata: metadata(next),
        messages: restored.map(fingerprint),
        messageIds: detail.messages.map((m) => m.id),
      };
      changed = true;
    }
    save();
    // Replace the transient welcome placeholder once real remote rows exist —
    // even when nothing merged, so a junk "New thread" row can never wedge the
    // sidebar behind the `changed` early return (P3.2).
    const droppedPlaceholder =
      local.size > 1 && (conversations['new-thread'] ?? []).length === 0;
    if (droppedPlaceholder) {
      local.delete('new-thread');
      delete conversations['new-thread'];
    }
    if (!changed && !droppedPlaceholder) return current;
    const merged = [...local.values()].sort(
      (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id),
    );
    return {
      ...current,
      threads: merged,
      conversations,
      activeId: current.activeId && local.has(current.activeId) ? current.activeId : null,
    };
  }

  async function sync(
    snapshot: WorkspaceSnapshot,
    { keepalive = true }: { keepalive?: boolean } = {},
  ): Promise<void> {
    const present = new Set(snapshot.threads.map((t) => t.id));
    for (const [id, link] of Object.entries(links.threads)) {
      if (present.has(id)) continue;
      try {
        await request(urlFor(link.remoteId), { method: 'DELETE' }, keepalive);
      } catch (error) {
        // The row is already gone — a previous delete lost its response, or
        // the server never saw the thread. 404 is the idempotent completion
        // of that pending tombstone; anything else is a real failure.
        if ((error as { status?: number }).status !== 404) throw error;
      }
      delete links.threads[id];
      save();
    }
    for (const thread of snapshot.threads) {
      // Finished turns only — but a turn that died mid-thought still syncs when
      // it carries a thought transcript, so the thinking block survives reloads.
      const messages = (snapshot.conversations[thread.id] ?? []).filter(
        (m) => m.status !== 'streaming' && (m.content.length > 0 || (m.thought?.length ?? 0) > 0),
      );
      let link = links.threads[thread.id];
      const inputs = messages.map(messageInput);
      const fingerprints = messages.map(fingerprint);
      if (!link) {
        const created = await write<{ thread: RemoteThread; messages: RemoteMessage[] }>(
          '/api/threads',
          'POST',
          {
            title: thread.title,
            group: thread.group,
            modelId: thread.modelId,
            messages: inputs.slice(0, 50),
          },
          keepalive,
        );
        link = {
          remoteId: created.thread.id,
          version: created.thread.version,
          metadata: metadata(thread),
          messages: fingerprints.slice(0, 50),
          messageIds: created.messages.map((m) => m.id),
        };
        links.threads[thread.id] = link;
        save();
      }
      // PATCH cannot edit/remove messages. If an earlier turn changed, copy the
      // complete local conversation to a new server thread BEFORE deleting the
      // old row; retain the stable local ID in the cache.
      const diverged = link.messages.some((value, i) => value !== fingerprints[i]);
      if (diverged) {
        const replacement = await write<{ thread: RemoteThread; messages: RemoteMessage[] }>(
          '/api/threads',
          'POST',
          {
            title: thread.title,
            group: thread.group,
            modelId: thread.modelId,
            messages: inputs.slice(0, 50),
          },
          keepalive,
        );
        const oldId = link.remoteId;
        link = {
          remoteId: replacement.thread.id,
          version: replacement.thread.version,
          metadata: metadata(thread),
          messages: fingerprints.slice(0, 50),
          messageIds: replacement.messages.map((m) => m.id),
        };
        links.threads[thread.id] = link;
        save();
        try {
          await request(urlFor(oldId), { method: 'DELETE' }, keepalive);
        } catch {
          /* replacement is durable */
        }
      }
      for (let offset = link.messages.length; offset < inputs.length; offset += 50) {
        const appended = await write<{ thread: RemoteThread; messages: RemoteMessage[] }>(
          urlFor(link.remoteId),
          'PATCH',
          { expectedVersion: link.version, messages: inputs.slice(offset, offset + 50) },
          keepalive,
        );
        link.version = appended.thread.version;
        link.messages = fingerprints.slice(0, offset + 50);
        link.messageIds = [...(link.messageIds ?? []), ...appended.messages.map((m) => m.id)];
        save();
      }
      if (link.metadata !== metadata(thread)) {
        const updated = await write<{ thread: RemoteThread }>(
          urlFor(link.remoteId),
          'PATCH',
          {
            expectedVersion: link.version,
            title: thread.title,
            group: thread.group,
            modelId: thread.modelId,
          },
          keepalive,
        );
        link.version = updated.thread.version;
        link.metadata = metadata(thread);
        save();
      }
    }
    save();
  }
  return { hydrate, sync };
}

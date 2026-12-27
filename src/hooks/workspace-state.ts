import { loadMemories, type MemoryItem } from '@/features/memory/memory-store';
import { initialConversations, initialThreads } from '@/lib/mock-threads';
import { DEFAULT_AUTOMATIC_MODEL_ID } from '@/lib/models';
import { DEFAULT_SETTINGS, isBrowserRuntime, isDemoThread, stripDemoThreadsForBrowser } from '@/lib/workspace-storage';
import type { Message, WorkspaceSnapshot } from '@/types/workspace';

type StreamTransport = 'auto' | 'sse' | 'local';
const MAX_SYSTEM_INSTRUCTIONS_PAYLOAD = 32_000;

const seededState = (): WorkspaceSnapshot => ({
  version: 1,
  threads: initialThreads,
  conversations: initialConversations,
  activeId: '1',
  modelId: 'kavora',
  settings: { ...DEFAULT_SETTINGS },
});

export const emptyState = (): WorkspaceSnapshot => ({
  version: 1,
  threads: [],
  conversations: {},
  activeId: null,
  modelId: DEFAULT_AUTOMATIC_MODEL_ID,
  settings: { ...DEFAULT_SETTINGS },
});

/** Browser sessions never seed demo threads; tests keep the seeded fixtures. */
export const initialState = (): WorkspaceSnapshot =>
  isBrowserRuntime()
    ? { ...stripDemoThreadsForBrowser(emptyState()), activeId: null }
    : seededState();

export function stripDemoThreads(snapshot: WorkspaceSnapshot): WorkspaceSnapshot {
  const threads = snapshot.threads.filter((thread) => !isDemoThread(thread));
  const conversations = Object.fromEntries(
    threads.map(({ id }) => [id, snapshot.conversations[id] ?? []]),
  );
  const activeId = threads.some(({ id }) => id === snapshot.activeId)
    ? snapshot.activeId
    : (threads[0]?.id ?? null);
  return { ...snapshot, threads, conversations, activeId };
}

function readPinnedMemories(): MemoryItem[] {
  try {
    return loadMemories().filter((item) => item.pinned && item.content.trim().length > 0);
  } catch {
    return [];
  }
}

export function buildSystemInstructionsWithMemory(baseInstructions: string): string {
  const sections: string[] = [];
  const trimmedBase = baseInstructions.trim();
  if (trimmedBase) sections.push(trimmedBase);
  const pinned = readPinnedMemories();
  if (pinned.length > 0) {
    const memoryEntries = pinned
      .map((item) => `[Pinned Memory · ${item.category}] ${item.title}\n${item.content.trim()}`)
      .join('\n\n');
    sections.push(`Pinned Knowledge Vault:\n${memoryEntries}`);
  }
  const combined = sections.join('\n\n');
  return combined.length > MAX_SYSTEM_INSTRUCTIONS_PAYLOAD
    ? combined.slice(0, MAX_SYSTEM_INSTRUCTIONS_PAYLOAD)
    : combined;
}

/** True when the runtime looks like a unit test (vitest/jest) environment. */
export function isUnitTestEnvironment(): boolean {
  return !isBrowserRuntime();
}

/** Decide, synchronously, whether to attempt the live SSE transport. */
export function shouldUseSse(transport: StreamTransport): boolean {
  if (transport === 'local') return false;
  if (typeof fetch !== 'function') return false;
  if (transport === 'sse') return true;
  if (isBrowserRuntime()) return true;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  if (isUnitTestEnvironment()) return false;
  return true;
}

/** How many file-bearing turns keep their processed payload available to Retry. */

/** Same content identity for local cache, database writes and hydration. */
export function persistableMessageContent(message: Message): string {
  return message.location?.places?.length ? 'Google Maps results are session-only. Regenerate this response for current places and routes.' : message.content;
}

export function persistableSnapshot(snapshot: WorkspaceSnapshot): WorkspaceSnapshot {
  let stripped = false;
  const conversations: Record<string, Message[]> = {};
  for (const [threadId, messages] of Object.entries(snapshot.conversations)) {
    conversations[threadId] = messages.map((message) => {
      if (message.location) {
        stripped = true;
        message = { ...message, content: persistableMessageContent(message) };
        delete message.location;
      }
      if (!message.attachments?.some((attachment) => attachment.previewUrl)) return message;
      stripped = true;
      return {
        ...message,
        attachments: message.attachments.map((attachment) => ({
          id: attachment.id,
          name: attachment.name,
          kind: attachment.kind,
          size: attachment.size,
          mimeType: attachment.mimeType,
          ...(attachment.storageBacked ? { storageBacked: true as const } : {}),
        })),
      };
    });
  }
  return stripped ? { ...snapshot, conversations } : snapshot;
}


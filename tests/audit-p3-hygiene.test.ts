import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createWorkspaceApiSync } from '@/hooks/workspace-api-sync';
import type { WorkspaceSnapshot } from '@/types/workspace';

/**
 * P3 hygiene & consistency defects from the professional UI/UX audit:
 *
 * 1. The `/plugins` sidebar must match `/chat`: the "Search chats" row and the
 *    New chat icon treatment travel with it.
 * 2. Phantom threads: `POST /api/threads` creates a row, but a later `DELETE`
 *    that 404s used to wedge the whole sync — leaving a junk "New thread" row
 *    in the sidebar. The 404 is now the idempotent completion of the delete,
 *    and the transient placeholder is dropped even when nothing merged.
 * 3. Dead code: the unused `/api/artifacts?limit=100` hydration fetch and the
 *    unused `--workbench-width` variable.
 */

const root = process.cwd();
const read = (relative: string) => readFileSync(join(root, relative), 'utf8');

const LINKS_KEY = 'kavora.workspace.api-sync.v1';

const workspaceSync = read('src/hooks/workspace-api-sync.ts');
const tokens = read('src/styles/tokens.css');
const premium = read('src/styles/premium.css');
const shell = read('src/styles/shell.css');
const sidebar = read('src/components/layout/Sidebar.tsx');
const pluginsWorkspace = read('src/components/plugins/PluginsWorkspace.tsx');

const snapshot = (
  threads: WorkspaceSnapshot['threads'],
  conversations: WorkspaceSnapshot['conversations'],
): WorkspaceSnapshot => ({
  version: 1,
  threads,
  conversations,
  activeId: threads[0]?.id ?? null,
  modelId: 'kavora',
  settings: { systemInstructions: '', defaultExtendedThinking: false },
});

const localThread = (id: string, title: string) => ({
  id,
  title,
  group: 'Today' as const,
  modelId: 'kavora',
  updatedAt: '2026-12-01T00:00:00.000Z',
});

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const seedLinks = (threads: Record<string, unknown>) => {
  localStorage.setItem(LINKS_KEY, JSON.stringify({ threads, artifacts: {}, deletedArtifacts: [] }));
};

beforeEach(() => localStorage.clear());

describe('P3.1 — phantom threads cannot wedge the sync', () => {
  it('treats a 404 on thread DELETE as done and keeps syncing later threads', async () => {
    seedLinks({
      'local-1': {
        remoteId: 'gone-remotely',
        version: 1,
        metadata: JSON.stringify(['Junk', 'Today', 'kavora']),
        messages: [],
      },
    });

    const calls: string[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? 'GET';
      calls.push(`${method} ${path}`);
      if (method === 'DELETE' && path === '/api/threads/gone-remotely') {
        return reply({ error: { code: 'THREAD_NOT_FOUND' } }, 404);
      }
      if (method === 'POST' && path === '/api/threads') {
        return reply({ thread: { id: 'srv-2', version: 1 }, messages: [{ id: 'srv-msg' }] }, 201);
      }
      if (path.startsWith('/api/artifacts')) return reply({ items: [], nextCursor: null });
      throw new Error(`Unexpected fetch ${method} ${path}`);
    });
    vi.stubGlobal('fetch', fetcher);

    const api = createWorkspaceApiSync();
    const state = snapshot([localThread('local-2', 'Real thread')], {
      'local-2': [{ id: 'm1', role: 'user', content: 'Hello' }],
    });

    // Before the fix the 404 threw out of `sync`, so the POST below never ran
    // and every later sync retried the phantom delete forever.
    await expect(api.sync(state, { keepalive: false })).resolves.toBeUndefined();

    expect(calls).toContain('DELETE /api/threads/gone-remotely');
    expect(calls).toContain('POST /api/threads');

    const links = JSON.parse(localStorage.getItem(LINKS_KEY) ?? '{}') as {
      threads: Record<string, { remoteId: string }>;
    };
    // The stale link is dropped (404 == already deleted)…
    expect(links.threads['local-1']).toBeUndefined();
    // …and the live thread still reached the server.
    expect(links.threads['local-2']?.remoteId).toBe('srv-2');
  });

  it('rethrows non-404 failures so real outages still surface', async () => {
    seedLinks({
      'local-1': {
        remoteId: 'server-locked',
        version: 1,
        metadata: JSON.stringify(['Junk', 'Today', 'kavora']),
        messages: [],
      },
    });
    const fetcher = vi.fn(async () => reply({ error: { code: 'PERSISTENCE_UNAVAILABLE' } }, 503));
    vi.stubGlobal('fetch', fetcher);

    const api = createWorkspaceApiSync();
    const state = snapshot([localThread('local-2', 'Real thread')], { 'local-2': [] });
    await expect(api.sync(state, { keepalive: false })).rejects.toThrow(
      'Workspace database unavailable: 503',
    );
    // The link survives so the next sync retries it.
    const links = JSON.parse(localStorage.getItem(LINKS_KEY) ?? '{}') as {
      threads: Record<string, unknown>;
    };
    expect(links.threads['local-1']).toBeDefined();
  });

  it('drops the transient New thread placeholder even when nothing merged remotely', async () => {
    const calls: string[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      calls.push(path);
      if (path.startsWith('/api/threads')) return reply({ items: [], nextCursor: null });
      if (path.startsWith('/api/artifacts')) return reply({ items: [], nextCursor: null });
      throw new Error(`Unexpected fetch ${path}`);
    });
    vi.stubGlobal('fetch', fetcher);

    const api = createWorkspaceApiSync();
    const state = snapshot(
      [localThread('new-thread', 'New thread'), localThread('t1', 'Kept thread')],
      { 'new-thread': [], t1: [{ id: 'm1', role: 'user', content: 'Kept' }] },
    );

    const merged = await api.hydrate(() => state);

    // The junk "New thread" row is gone even though the remote merge was a
    // no-op (the old code returned early on `!changed` and kept it).
    expect(merged.threads.map((thread) => thread.id)).toEqual(['t1']);
    expect(merged.conversations['new-thread']).toBeUndefined();
    // Hydration reads thread details — not the artifact list.
    expect(calls.some((path) => path.startsWith('/api/artifacts'))).toBe(false);
  });
});

describe('P3.3 — dead code stays dead', () => {
  it('removes the unused /api/artifacts?limit=100 hydration fetch', () => {
    expect(workspaceSync).not.toMatch(/pages<RemoteArtifact>\('\/api\/artifacts'\)/);
  });

  it('removes the unused --workbench-width variable', () => {
    expect(tokens).not.toContain('--workbench-width');
  });
});

describe('P3.1 — plugins sidebar matches chat', () => {
  it('uses the same quiet Sidebar and shell-owned row/icon treatment in both workspaces', () => {
    expect(pluginsWorkspace).toContain("import { Sidebar } from '@/components/layout/Sidebar'");
    expect(pluginsWorkspace).toContain('<Sidebar');
    expect(sidebar).toContain('action sidebar-new-thread');
    expect(shell).toMatch(
      /\.kv-sidebar \.action svg\s*\{[^}]*width:\s*16px[^}]*color:\s*var\(--text-muted\)/,
    );
    expect(shell).toMatch(
      /\.kv-sidebar \.sidebar-new-thread,\s*\n\.kv-sidebar \.sidebar-new-thread:hover\s*\{[^}]*background:\s*transparent/,
    );
    expect(premium).not.toContain('sidebar-new-thread');
  });
});

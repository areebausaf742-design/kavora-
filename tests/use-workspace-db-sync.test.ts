import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { useWorkspace } from '@/hooks/use-workspace';
import { STORAGE_KEY } from '@/lib/workspace-storage';
import type { WorkspaceSnapshot } from '@/types/workspace';

const empty = (): WorkspaceSnapshot => ({
  version: 1,
  threads: [],
  conversations: {},
  activeId: null,
  modelId: 'pro',
  settings: { systemInstructions: '', defaultExtendedThinking: true },
});
const thread = (id: string) => ({
  id,
  title: 'Project',
  group: 'Today' as const,
  modelId: 'pro',
  updatedAt: '2025-01-01T00:00:00.000Z',
});
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('owner-scoped workspace sync', () => {
  it('hydrates remote thread details while preserving local-only threads', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        ...empty(),
        threads: [thread('offline')],
        conversations: { offline: [{ id: 'local-message', role: 'user', content: 'Keep me' }] },
        activeId: 'offline',
      }),
    );
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.startsWith('/api/threads?'))
        return reply({
          items: [
            {
              ...thread('remote'),
              modelId: 'kavora-pro',
              version: 1,
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
          ],
          nextCursor: null,
        });
      if (path.startsWith('/api/artifacts'))
        throw new Error(`Artifacts were removed; unexpected fetch ${path}`);
      if (path === '/api/threads/remote')
        return reply({
          thread: {
            ...thread('remote'),
            modelId: 'kavora-pro',
            version: 1,
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
          messages: [
            {
              id: 'remote-message',
              role: 'assistant',
              content: 'Hello',
              thoughts: [],
              status: 'complete',
              sequence: 1,
            },
          ],
        });
      if (path === '/api/threads' && init?.method === 'POST')
        return reply(
          { thread: { id: 'saved-offline', version: 1 }, messages: [{ id: 'saved-message' }] },
          201,
        );
      throw new Error(`Unexpected fetch ${path}`);
    });
    vi.stubGlobal('fetch', fetcher);
    const { result } = renderHook(() => useWorkspace({ sync: true, transport: 'local' }));
    await waitFor(() => expect(result.current.state.threads.map((t) => t.id)).toContain('remote'));
    expect(result.current.state.threads.map((t) => t.id)).toContain('offline');
    expect(result.current.state.conversations.remote[0].content).toBe('Hello');
    await waitFor(() =>
      expect(
        fetcher.mock.calls.some(
          ([path, init]) => path === '/api/threads' && init?.method === 'POST',
        ),
      ).toBe(true),
    );
    expect(fetcher.mock.calls.every(([, init]) => init?.credentials === 'include')).toBe(true);
  });

  it('creates, appends, renames, and deletes threads through the database APIs', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(empty()));
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.startsWith('/api/threads?')) return reply({ items: [], nextCursor: null });
      if (path === '/api/threads' && init?.method === 'POST')
        return reply(
          {
            thread: { id: 'server-thread', version: 1 },
            messages: [],
          },
          201,
        );
      if (path === '/api/threads/server-thread' && init?.method === 'PATCH')
        return reply({
          thread: { id: 'server-thread', version: 2 },
          messages: [{ id: 'server-message' }],
        });
      if (path === '/api/threads/server-thread' && init?.method === 'DELETE')
        return reply({ deleted: true });
      throw new Error(`Unexpected fetch ${path}`);
    });
    vi.stubGlobal('fetch', fetcher);
    const { result } = renderHook(() => useWorkspace({ sync: true, transport: 'local' }));
    await waitFor(() => expect(result.current.ready).toBe(true));
    act(() =>
      result.current.setState((s) => ({
        ...s,
        threads: [thread('local')],
        conversations: { local: [] },
        activeId: 'local',
      })),
    );
    await waitFor(() =>
      expect(
        fetcher.mock.calls.some(
          ([path, init]) => path === '/api/threads' && init?.method === 'POST',
        ),
      ).toBe(true),
    );
    act(() =>
      result.current.setState((s) => ({
        ...s,
        conversations: {
          local: [
            {
              id: 'message',
              role: 'assistant',
              content: 'Code',
            },
          ],
        },
      })),
    );
    await waitFor(() =>
      expect(
        fetcher.mock.calls.some(
          ([path, init]) => path === '/api/threads/server-thread' && init?.method === 'PATCH',
        ),
      ).toBe(true),
    );
    act(() =>
      result.current.setState((s) => ({
        ...s,
        threads: [{ ...s.threads[0], title: 'Renamed' }],
      })),
    );
    await waitFor(() =>
      expect(
        fetcher.mock.calls.some(
          ([path, init]) =>
            path === '/api/threads/server-thread' &&
            init?.method === 'PATCH' &&
            JSON.parse(String(init.body)).title === 'Renamed',
        ),
      ).toBe(true),
    );
    act(() =>
      result.current.setState((s) => ({ ...s, threads: [], conversations: {}, activeId: null })),
    );
    await waitFor(() =>
      expect(
        fetcher.mock.calls.some(
          ([path, init]) => path === '/api/threads/server-thread' && init?.method === 'DELETE',
        ),
      ).toBe(true),
    );
  });

  it('flushes pending thread writes on pagehide and unmount in mutation order', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(empty()));
    let finishCreate!: (response: Response) => void;
    const creating = new Promise<Response>((resolve) => {
      finishCreate = resolve;
    });
    let creates = 0;
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.startsWith('/api/threads?')) return reply({ items: [], nextCursor: null });
      if (path === '/api/threads' && init?.method === 'POST') {
        creates++;
        return creates === 1
          ? creating
          : reply({ thread: { id: 'second-server', version: 1 }, messages: [] }, 201);
      }
      if (path === '/api/threads/first-server' && init?.method === 'DELETE')
        return reply({ deleted: true });
      throw new Error(`Unexpected fetch ${path}`);
    });
    vi.stubGlobal('fetch', fetcher);
    const workspace = renderHook(() => useWorkspace({ sync: true }));
    await waitFor(() => expect(workspace.result.current.ready).toBe(true));
    // Let the initial remote hydration finish without waiting for the debounce.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    act(() =>
      workspace.result.current.setState((s) => ({
        ...s,
        threads: [thread('first-local')],
        conversations: { 'first-local': [] },
        activeId: 'first-local',
      })),
    );
    act(() => window.dispatchEvent(new Event('pagehide')));
    expect(
      fetcher.mock.calls.some(
        ([path, init]) =>
          path === '/api/threads' && init?.method === 'POST' && init.keepalive === true,
      ),
    ).toBe(true);
    // The delete must wait for the pending POST to return its server-assigned ID.
    act(() =>
      workspace.result.current.setState((s) => ({
        ...s,
        threads: [],
        conversations: {},
        activeId: null,
      })),
    );
    act(() => window.dispatchEvent(new Event('pagehide')));
    expect(
      fetcher.mock.calls.some(
        ([path, init]) => path === '/api/threads/first-server' && init?.method === 'DELETE',
      ),
    ).toBe(false);
    await act(async () => {
      finishCreate(reply({ thread: { id: 'first-server', version: 1 }, messages: [] }, 201));
    });
    await waitFor(() =>
      expect(
        fetcher.mock.calls.some(
          ([path, init]) =>
            path === '/api/threads/first-server' &&
            init?.method === 'DELETE' &&
            init.keepalive === true,
        ),
      ).toBe(true),
    );

    act(() =>
      workspace.result.current.setState((s) => ({
        ...s,
        threads: [thread('second-local')],
        conversations: { 'second-local': [] },
        activeId: 'second-local',
      })),
    );
    workspace.unmount(); // no timer/visibility event: unmount itself flushes
    await waitFor(() => expect(creates).toBe(2));
    expect(
      fetcher.mock.calls
        .filter(([path, init]) => path === '/api/threads' && init?.method === 'POST')
        .at(-1)?.[1]?.keepalive,
    ).toBe(true);
  });

  it('keeps local data on 503 and network failure without an unhandled rejection', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        ...empty(),
        threads: [thread('offline')],
        conversations: { offline: [] },
        activeId: 'offline',
      }),
    );
    const fetcher = vi.fn(async () => reply({ error: { code: 'PERSISTENCE_UNAVAILABLE' } }, 503));
    vi.stubGlobal('fetch', fetcher);
    const { result } = renderHook(() => useWorkspace({ sync: true }));
    await waitFor(() => expect(fetcher).toHaveBeenCalled());
    expect(result.current.state.threads[0].id).toBe('offline');
    act(() =>
      result.current.setState((s) => ({ ...s, threads: [{ ...s.threads[0], title: 'Edited' }] })),
    );
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}').threads?.[0]?.title).toBe(
        'Edited',
      ),
    );
    const previousCalls = fetcher.mock.calls.length;
    fetcher.mockRejectedValueOnce(new TypeError('Network offline'));
    act(() => window.dispatchEvent(new Event('online')));
    await waitFor(() => expect(fetcher.mock.calls.length).toBeGreaterThan(previousCalls));
    expect(result.current.state.threads[0].title).toBe('Edited');
  });
});

import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useWorkspace } from '@/hooks/use-workspace';
import { STORAGE_KEY } from '@/lib/workspace-storage';

it('opens a fresh empty chat on initial load while preserving saved threads', async () => {
  const thread = {
    id: 'existing',
    title: 'Existing',
    group: 'Today',
    modelId: 'kavora',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const saved = {
    version: 1,
    threads: [thread],
    activeId: thread.id,
    modelId: 'kavora',
    conversations: { existing: [{ id: 'message', role: 'user', content: 'Keep this history' }] },
    settings: { systemInstructions: '', defaultExtendedThinking: false },
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
  let release!: (response: Response) => void;
  const delayed = new Promise<Response>((resolve) => {
    release = resolve;
  });
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      if (String(input).startsWith('/api/threads?')) return delayed;
      if (String(input).startsWith('/api/artifacts?'))
        return Promise.resolve(json({ items: [], nextCursor: null }));
      if (String(input) === '/api/threads/remote')
        return Promise.resolve(
          json({
            thread: { ...thread, id: 'remote', version: 1 },
            messages: [
              {
                id: 'remote-message',
                role: 'user',
                content: 'Remote history',
                thoughts: [],
                status: 'complete',
                sequence: 1,
              },
            ],
            artifacts: [],
          }),
        );
      return Promise.reject(new Error('No remote writes needed for this test'));
    }),
  );

  const { result, unmount } = renderHook(() => useWorkspace({ sync: true, transport: 'local' }));
  try {
    await waitFor(() => expect(result.current.ready).toBe(true));
    // Fresh empty chat: no active conversation selected on initial load
    expect(result.current.state.activeId).toBeNull();
    // But saved threads and history are preserved in the sidebar
    expect(result.current.state.threads.some((t) => t.id === 'existing')).toBe(true);
    expect(result.current.state.conversations.existing[0].content).toBe('Keep this history');

    act(() => result.current.newThread());
    act(() => window.dispatchEvent(new Event('kavora:workspace-sync')));
    expect(result.current.state.activeId).toBeNull();
    await act(async () => {
      release(json({ items: [{ ...thread, id: 'remote', version: 1 }], nextCursor: null }));
      await delayed;
    });
    await waitFor(() =>
      expect(result.current.state.threads.some((t) => t.id === 'remote')).toBe(true),
    );
    expect(result.current.state.activeId).toBeNull();
    expect(result.current.state.threads.some((t) => t.id === 'existing')).toBe(true);

    // Clicking a saved conversation opens it normally
    act(() => result.current.setState((s) => ({ ...s, activeId: 'existing' })));
    expect(result.current.state.activeId).toBe('existing');

    act(() => window.dispatchEvent(new Event('kavora:workspace-sync')));
    expect(result.current.state.activeId).toBe('existing');
    act(() => {
      result.current.newThread();
      result.current.send('A new conversation', false);
    });
    const freshId = result.current.state.activeId;
    expect(freshId).toBeTruthy();
    expect(freshId).not.toBe('existing');
    act(() => window.dispatchEvent(new Event('kavora:workspace-sync')));
    expect(result.current.state.activeId).toBe(freshId);
    expect(result.current.state.conversations[freshId!][0].content).toBe('A new conversation');
    expect(result.current.state.conversations.existing[0].content).toBe('Keep this history');
    act(() => {
      result.current.stop();
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).activeId).toBe(freshId);
  } finally {
    unmount();
    vi.unstubAllGlobals();
  }
});

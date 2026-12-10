/**
 * Tool-aware client watchdogs.
 *
 * A turn that uses a connected plugin tool ("Check my repo GitHub") must not
 * be killed by the client watchdog while the tool is actively working:
 * - SSE keep-alive chunks (proof the server is alive) refresh the first-byte
 *   watchdog before the first data frame, so slow plugin-context gathering
 *   cannot trip the 50 s deadline.
 * - While a tool is running, the idle watchdog widens to 60 s and is refreshed
 *   by `tool_start` / `tool_result`, so a slow GitHub call cannot trip the
 *   30 s idle deadline.
 * - Once the tool settles, the idle window returns to the normal 30 s.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useWorkspace } from '@/hooks/use-workspace';

/** An SSE stream the test drives chunk by chunk. */
function controllableSse() {
  const encoder = new TextEncoder();
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller;
    },
  });
  const send = (chunk: string) => controllerRef?.enqueue(encoder.encode(chunk));
  const sendEvent = (event: unknown) => send(`data: ${JSON.stringify(event)}\n\n`);
  const close = () => controllerRef?.close();
  return { stream, send, sendEvent, close };
}

async function pushChunk(
  sse: ReturnType<typeof controllableSse>,
  chunk: string,
) {
  await act(async () => {
    sse.send(chunk);
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function pushEvent(sse: ReturnType<typeof controllableSse>, event: unknown) {
  await pushChunk(sse, `data: ${JSON.stringify(event)}\n\n`);
}

async function closeStream(sse: ReturnType<typeof controllableSse>) {
  await act(async () => {
    sse.close();
    await Promise.resolve();
    await Promise.resolve();
  });
}

const TOOL_START = {
  type: 'tool_start',
  name: 'plugin_github_issues_list',
  provider: 'github',
  label: 'GitHub · List issues',
} as const;

async function freshWorkspace() {
  const hook = renderHook(() => useWorkspace({ transport: 'sse', sync: false }));
  await waitFor(() => expect(hook.result.current.ready).toBe(true));
  act(() => hook.result.current.newThread());
  return hook;
}

function assistantOf(result: { current: ReturnType<typeof useWorkspace> }) {
  const threadId = result.current.state.activeId!;
  return result.current.state.conversations[threadId]?.at(-1);
}

describe('tool-aware watchdogs', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('refreshes the first-byte watchdog on keep-alive chunks while plugin context gathers', async () => {
    const sse = controllableSse();
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(
        async () =>
          new Response(sse.stream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          }),
      ),
    );
    const { result } = await freshWorkspace();

    vi.useFakeTimers();
    act(() => {
      expect(result.current.send('Check my repo GitHub', false)).toBe(true);
    });
    // The route flushes `: ready` immediately, then pings every 5 s while
    // plugin context is gathered. No data frame has arrived yet.
    await pushChunk(sse, ': ready\n\n');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(40_000);
    });
    expect(result.current.streaming).toBe(true);
    await pushChunk(sse, ': ping\n\n');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(40_000);
    });
    // 80 s in, well past the old 50 s first-byte deadline — but the server is
    // alive and working, so the turn must still be streaming.
    expect(result.current.streaming).toBe(true);

    await pushEvent(sse, { type: 'delta', content: 'Two issues are open.' });
    await pushEvent(sse, { type: 'done' });
    await closeStream(sse);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.streaming).toBe(false);
    expect(assistantOf(result)?.content).toContain('Two issues are open.');
    expect(assistantOf(result)?.status).toBe('complete');
  });

  it('widens the idle watchdog to 60 s while a tool is running', async () => {
    const sse = controllableSse();
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(
        async () =>
          new Response(sse.stream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          }),
      ),
    );
    const { result } = await freshWorkspace();

    vi.useFakeTimers();
    act(() => {
      expect(result.current.send('Check my repo GitHub', false)).toBe(true);
    });
    await pushEvent(sse, TOOL_START);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(45_000);
    });
    // Past the normal 30 s idle deadline, but the tool is still running.
    expect(result.current.streaming).toBe(true);

    await pushEvent(sse, {
      type: 'tool_result',
      name: 'plugin_github_issues_list',
      provider: 'github',
      state: 'succeeded',
      durationMs: 45_000,
    });
    await pushEvent(sse, { type: 'delta', content: 'Two issues are open.' });
    await pushEvent(sse, { type: 'done' });
    await closeStream(sse);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.streaming).toBe(false);
    expect(assistantOf(result)?.content).toContain('Two issues are open.');
    expect(assistantOf(result)?.status).toBe('complete');
  });

  it('returns the idle watchdog to 30 s once the tool settles', async () => {
    const sse = controllableSse();
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(
        async () =>
          new Response(sse.stream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          }),
      ),
    );
    const { result } = await freshWorkspace();

    vi.useFakeTimers();
    act(() => {
      expect(result.current.send('Check my repo GitHub', false)).toBe(true);
    });
    await pushEvent(sse, TOOL_START);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    await pushEvent(sse, {
      type: 'tool_result',
      name: 'plugin_github_issues_list',
      provider: 'github',
      state: 'succeeded',
      durationMs: 10_000,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(29_000);
    });
    expect(result.current.streaming).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    // 31 s after the tool settled with no further data: the normal idle
    // deadline applies again.
    expect(result.current.streaming).toBe(false);
    expect(assistantOf(result)?.status).toBe('error');
    expect(assistantOf(result)?.error).toEqual({
      code: 'timeout',
      message: 'The server took too long to respond.',
    });
  });

  it('lets a tool_start that arrives just before the first-byte deadline extend the turn', async () => {
    const sse = controllableSse();
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(
        async () =>
          new Response(sse.stream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          }),
      ),
    );
    const { result } = await freshWorkspace();

    vi.useFakeTimers();
    act(() => {
      expect(result.current.send('Check my repo GitHub', false)).toBe(true);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(49_000);
    });
    expect(result.current.streaming).toBe(true);
    // The tool starts one second before the old first-byte deadline.
    await pushEvent(sse, TOOL_START);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(45_000);
    });
    expect(result.current.streaming).toBe(true);

    await pushEvent(sse, { type: 'delta', content: 'Two issues are open.' });
    await pushEvent(sse, { type: 'done' });
    await closeStream(sse);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.streaming).toBe(false);
    expect(assistantOf(result)?.status).toBe('complete');
  });

  it('keeps the 60 s window while any of several tools is still running', async () => {
    const sse = controllableSse();
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(
        async () =>
          new Response(sse.stream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          }),
      ),
    );
    const { result } = await freshWorkspace();

    vi.useFakeTimers();
    act(() => {
      expect(result.current.send('Check my repo GitHub', false)).toBe(true);
    });
    await pushEvent(sse, TOOL_START);
    await pushEvent(sse, {
      type: 'tool_start',
      name: 'plugin_github_repos_list',
      provider: 'github',
      label: 'GitHub · List repos',
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    // One tool settles; the other is still running.
    await pushEvent(sse, {
      type: 'tool_result',
      name: 'plugin_github_issues_list',
      provider: 'github',
      state: 'succeeded',
      durationMs: 10_000,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(45_000);
    });
    expect(result.current.streaming).toBe(true);

    await pushEvent(sse, {
      type: 'tool_result',
      name: 'plugin_github_repos_list',
      provider: 'github',
      state: 'succeeded',
      durationMs: 55_000,
    });
    await pushEvent(sse, { type: 'delta', content: 'Done.' });
    await pushEvent(sse, { type: 'done' });
    await closeStream(sse);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.streaming).toBe(false);
    expect(assistantOf(result)?.status).toBe('complete');
  });
});

// @vitest-environment jsdom
/**
 * Regression: Deep Research used to get stuck on "Planning the research ·
 * 0/6 searches" when the SSE stream went quiet. The client's 30 s idle
 * watchdog aborted the run and the catch block only set a generic message
 * error, leaving `research.status` in a non-terminal state. These tests pin
 * the fixed behaviour: a research timeout becomes a research error state.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useWorkspace } from '@/hooks/use-workspace';

const encoder = new TextEncoder();

function openSilentStream(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      // A plan frame arrives, then the server goes silent forever.
      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({
            type: 'plan',
            runId: 'run-silent-0000001',
            query: 'Research about Delhi',
            hops: 3,
            subQueries: [{ id: 'sq-1', question: 'What is Delhi known for?' }],
          })}\n\n`,
        ),
      );
    },
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('deep research client timeout recovery', () => {
  it('moves a silent run to an explicit research error instead of leaving it planning', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(openSilentStream(), {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }),
      ),
    );

    const { result } = renderHook(() => useWorkspace({ transport: 'sse', sync: false }));
    await waitFor(() => expect(result.current.ready).toBe(true));
    vi.useFakeTimers();

    act(() => {
      expect(
        result.current.send('Research about Delhi', false, false, undefined, true),
      ).toBe(true);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(result.current.streaming).toBe(true);

    // A chat turn would have been killed at 30 s. Deep Research must still be
    // alive then: its idle window is deliberately longer than one slow stage.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(result.current.streaming).toBe(true);
    expect(
      result.current.state.conversations[result.current.state.activeId!]?.at(-1)?.research?.status,
    ).toBe('running');

    // Past the deep-research idle watchdog (90 s).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000);
    });
    expect(result.current.streaming).toBe(false);

    const threadId = result.current.state.activeId!;
    const assistant = result.current.state.conversations[threadId]?.at(-1);
    expect(assistant?.status).toBe('error');
    expect(assistant?.research?.status).toBe('error');
    expect(assistant?.research?.error?.code).toBe('timeout');
    expect(assistant?.research?.error?.message).toMatch(/deep research/i);
    // The run must not remain frozen in a planning state.
    expect(assistant?.research?.completedAt).toBeTruthy();
    vi.useRealTimers();
  }, 15_000);

  it('marks a run interrupted when the stream closes without a terminal event', async () => {
    const planOnly = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              type: 'plan',
              runId: 'run-closed-0000001',
              query: 'Research about Delhi',
              hops: 3,
              subQueries: [{ id: 'sq-1', question: 'What is Delhi known for?' }],
            })}\n\n`,
          ),
        );
        controller.close();
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(planOnly, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }),
      ),
    );

    const { result } = renderHook(() => useWorkspace({ transport: 'sse', sync: false }));
    await waitFor(() => expect(result.current.ready).toBe(true));

    act(() => {
      expect(
        result.current.send('Research about Delhi', false, false, undefined, true),
      ).toBe(true);
    });
    await waitFor(() => expect(result.current.streaming).toBe(false));

    const threadId = result.current.state.activeId!;
    const assistant = result.current.state.conversations[threadId]?.at(-1);
    expect(assistant?.status).toBe('error');
    expect(assistant?.research?.status).toBe('error');
    expect(assistant?.research?.error?.code).toBe('interrupted');
    expect(assistant?.research?.error?.message).toMatch(/before a brief/i);
  });
});

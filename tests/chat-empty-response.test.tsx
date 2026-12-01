/**
 * Empty model responses must never be reported as a finished answer.
 *
 * Root cause this pins: when the SSE stream closed after a `done`/`: ping`
 * frame without a single `delta`, `finish()` still flipped the turn to
 * `status: 'complete'`, leaving a finished-looking turn with no content and no
 * way for the user to tell that nothing was generated.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useWorkspace, type WorkspaceError } from '@/hooks/use-workspace';

function createSseStream(chunks: string[]) {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

function sseResponse(chunks: string[]) {
  return new Response(createSseStream(chunks), {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('empty model responses', () => {
  it('reports an empty stream as a retryable error, not a completed turn', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      sseResponse([
        // A keep-alive comment plus the terminal frames, but no delta at all.
        ': ready\n\n',
        'data: {"type":"meta","usage":{"promptTokens":5,"completionTokens":0,"totalTokens":5,"latencyMs":12,"mode":"synthesizer"}}\n\n',
        'data: {"type":"done"}\n\n',
      ]),
    );

    const errors: WorkspaceError[] = [];
    const { result } = renderHook(() =>
      useWorkspace({ transport: 'sse', onError: (error) => errors.push(error) }),
    );

    await waitFor(() => expect(result.current.ready).toBe(true));
    act(() => result.current.newThread());
    await act(async () => {
      expect(result.current.send('Explain the CAP theorem', false)).toBe(true);
    });
    await waitFor(() => expect(result.current.streaming).toBe(false));

    const activeId = result.current.state.activeId!;
    const messages = result.current.state.conversations[activeId] ?? [];
    const assistant = messages.find((message) => message.role === 'assistant');

    // The turn exists, but it is explicitly an error and carries no fake text.
    expect(assistant).toBeDefined();
    expect(assistant!.status).toBe('error');
    expect(assistant!.content).toBe('');
    expect(assistant!.error?.code).toBe('empty_response');
    expect(assistant!.error?.message).toMatch(/empty response/i);

    // The user is told, at the hook level as well as inside the turn.
    expect(result.current.lastError?.code).toBe('empty_response');
    expect(errors).toHaveLength(1);
    expect(errors[0]?.code).toBe('empty_response');
  });

  it('reports a whitespace-only stream as empty too', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      sseResponse([
        'data: {"type":"delta","content":"   \\n  "}\n\n',
        'data: {"type":"done"}\n\n',
      ]),
    );

    const errors: WorkspaceError[] = [];
    const { result } = renderHook(() =>
      useWorkspace({ transport: 'sse', onError: (error) => errors.push(error) }),
    );

    await waitFor(() => expect(result.current.ready).toBe(true));
    act(() => result.current.newThread());
    await act(async () => {
      expect(result.current.send('Hello there', false)).toBe(true);
    });
    await waitFor(() => expect(result.current.streaming).toBe(false));

    expect(errors[0]?.code).toBe('empty_response');
  });

  it('still completes a normal stream with visible text', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      sseResponse([
        'data: {"type":"delta","content":"The CAP theorem "}\n\n',
        'data: {"type":"delta","content":"has three parts."}\n\n',
        'data: {"type":"done"}\n\n',
      ]),
    );

    const errors: WorkspaceError[] = [];
    const { result } = renderHook(() =>
      useWorkspace({ transport: 'sse', onError: (error) => errors.push(error) }),
    );

    await waitFor(() => expect(result.current.ready).toBe(true));
    act(() => result.current.newThread());
    await act(async () => {
      expect(result.current.send('Explain the CAP theorem', false)).toBe(true);
    });
    await waitFor(() => expect(result.current.streaming).toBe(false));

    const activeId = result.current.state.activeId!;
    const assistant = (result.current.state.conversations[activeId] ?? []).find(
      (message) => message.role === 'assistant',
    );
    expect(assistant?.status).toBe('complete');
    expect(assistant?.content).toBe('The CAP theorem has three parts.');
    expect(errors).toHaveLength(0);
  });
});

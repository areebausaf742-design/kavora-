import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/chat/route';
import { ComposerDock } from '@/components/chat/ComposerDock';
import { useWorkspace } from '@/hooks/use-workspace';
import {
  createSpeculativePrefixFilter,
  speculationHeaders,
  type SpeculationHit,
} from '@/hooks/useSpeculativeInput';
import { resetRateLimitStore } from '@/lib/ai/rate-limit';

function sseResponse(events: readonly unknown[]): Response {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
}

function hit(firstChunk: string, speculationId = 'spec-1234-abcd'): SpeculationHit {
  return {
    speculationId,
    semanticHash: 'hash',
    firstChunk,
    similarity: 0.95,
    intent: 'code',
    tier: 'sonnet',
    route: {
      tier: 'sonnet',
      intent: 'code',
      complexity: 'moderate',
      primary: { provider: 'anthropic', model: 'claude-sonnet' },
      secondary: null,
      lanes: [{ provider: 'anthropic', model: 'claude-sonnet' }],
      failoverAfterMs: 2500,
      rationale: 'test route',
    },
    prefetch: { ragChunks: 0, knowledgeHits: 0, webSources: 0, prewarmed: [] },
    draft: 'a draft',
    createdAt: Date.now(),
    ageMs: 10,
  };
}

function replyOf(result: { current: ReturnType<typeof useWorkspace> }) {
  const threadId = result.current.state.activeId ?? '';
  const messages = result.current.state.conversations[threadId] ?? [];
  return messages[messages.length - 1];
}

function lastRequestHeaders(fetchMock: ReturnType<typeof vi.fn>): Record<string, string> {
  const init = fetchMock.mock.calls[0][1] as RequestInit | undefined;
  const headers = new Headers(init?.headers);
  return Object.fromEntries(headers.entries());
}

beforeEach(() => {
  resetRateLimitStore();
  vi.stubEnv('OPENAI_API_KEY', '');
  vi.stubEnv('ANTHROPIC_API_KEY', '');
  vi.stubEnv('GEMINI_API_KEY', '');
  vi.stubEnv('GROQ_API_KEY', '');
  vi.stubEnv('OPENROUTER_API_KEY', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('speculative chat flow', () => {
  it('renders the speculative prefix at once and strips it from the live stream', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        { type: 'delta', content: 'Here is ' },
        { type: 'delta', content: 'the plan.' },
        { type: 'delta', content: ' Next steps follow.' },
        { type: 'done' },
      ]),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useWorkspace({ transport: 'sse' }));

    act(() => {
      expect(result.current.send('Write the plan', false, false, hit('Here is the plan.'))).toBe(
        true,
      );
    });
    // Speculative text is visible immediately, before any network event arrives.
    expect(replyOf(result).content).toBe('Here is the plan.');

    await waitFor(() => expect(result.current.streaming).toBe(false));
    const reply = replyOf(result);
    // The confirmed prefix is not duplicated; only the post-prefix text is appended.
    expect(reply.content).toBe('Here is the plan. Next steps follow.');
    expect(reply.status).toBe('complete');

    const headers = lastRequestHeaders(fetchMock);
    expect(headers['x-kavora-speculation-id']).toBe('spec-1234-abcd');
  });

  it('rolls the speculative text back to the authoritative stream on divergence', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        { type: 'delta', content: 'Here is ' },
        { type: 'delta', content: 'a different answer.' },
        { type: 'done' },
      ]),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useWorkspace({ transport: 'sse' }));

    act(() => {
      result.current.send('Write the plan', false, false, hit('Here is the plan.'));
    });
    await waitFor(() => expect(result.current.streaming).toBe(false));
    const reply = replyOf(result);
    // Nothing from the speculation survives; the exact server text wins.
    expect(reply.content).toBe('Here is a different answer.');
    expect(reply.status).toBe('complete');
  });

  it('drops an unconfirmed speculative prefix when the user presses Stop', async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              void init?.signal?.addEventListener('abort', () =>
                controller.error(new DOMException('aborted', 'AbortError')),
              );
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useWorkspace({ transport: 'sse' }));

    act(() => {
      result.current.send('Write the plan', false, false, hit('Here is the plan.'));
    });
    expect(replyOf(result).content).toBe('Here is the plan.');
    expect(result.current.streaming).toBe(true);

    act(() => {
      result.current.stop();
    });
    await waitFor(() => expect(result.current.streaming).toBe(false));
    const reply = replyOf(result);
    expect(reply.status).toBe('stopped');
    // The server never confirmed the speculation, so it is not left as the answer.
    expect(reply.content).toBe('');
  });

  it('settles to the shorter authoritative text when the server sends less than speculated', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([{ type: 'delta', content: 'Here is ' }, { type: 'done' }]),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useWorkspace({ transport: 'sse' }));

    act(() => {
      result.current.send('Write the plan', false, false, hit('Here is the plan.'));
    });
    await waitFor(() => expect(result.current.streaming).toBe(false));
    // The server confirmed only part of the speculation; its exact text is the answer.
    expect(replyOf(result).content).toBe('Here is ');
    expect(replyOf(result).status).toBe('complete');
  });

  it('keeps confirmed text when Stop is pressed after the stream has validated the prefix', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          // Confirms the whole speculative prefix, then hangs until aborted.
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({ type: 'delta', content: 'Here is the plan.' })}\n\n`,
            ),
          );
          void init?.signal?.addEventListener('abort', () => {
            try {
              controller.close();
            } catch {
              /* already closed */
            }
          });
        },
      });
      return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useWorkspace({ transport: 'sse' }));

    act(() => {
      result.current.send('Write the plan', false, false, hit('Here is the plan.'));
    });
    // Let the confirming delta arrive.
    await waitFor(() => expect(replyOf(result).status).toBe('streaming'));

    act(() => {
      result.current.stop();
    });
    await waitFor(() => expect(result.current.streaming).toBe(false));
    const reply = replyOf(result);
    expect(reply.status).toBe('stopped');
    expect(reply.content).toBe('Here is the plan.');
  });

  it('sends no speculation headers when there is no hit', async () => {
    const fetchMock = vi.fn(async () => sseResponse([{ type: 'done' }]));
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useWorkspace({ transport: 'sse' }));

    act(() => {
      result.current.send('Hello there', false, false);
    });
    await waitFor(() => expect(result.current.streaming).toBe(false));
    const headers = lastRequestHeaders(fetchMock);
    expect(headers['x-kavora-speculation-id']).toBeUndefined();
    expect(headers['x-kavora-speculation-similarity']).toBeUndefined();
  });
});

describe('POST /api/chat speculation header', () => {
  function chatRequest(extras: Record<string, string>): Request {
    return new Request('http://localhost/api/chat', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': 'spec-header-client',
        ...extras,
      },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Hello.' }] }),
    });
  }

  it('echoes a well-formed speculation id and leaves the SSE stream unchanged', async () => {
    const response = await POST(chatRequest({ 'x-kavora-speculation-id': 'spec-1234-abcd' }));
    expect(response.status).toBe(200);
    expect(response.headers.get('X-Kavora-Speculation-Accepted')).toBe('spec-1234-abcd');
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const raw = await response.text();
    expect(raw.startsWith(': ready\n\n')).toBe(true);
    expect(raw).toMatch(/"type":"delta"/);
    expect(raw.trimEnd().endsWith(JSON.stringify({ type: 'done' })));
  });

  it('ignores a malformed speculation id', async () => {
    const response = await POST(chatRequest({ 'x-kavora-speculation-id': 'bad id with spaces' }));
    expect(response.status).toBe(200);
    expect(response.headers.get('X-Kavora-Speculation-Accepted')).toBeNull();
    await response.body?.cancel().catch(() => undefined);
  });

  it('ignores a speculation id that is too short to be an id', async () => {
    const response = await POST(chatRequest({ 'x-kavora-speculation-id': 'abc' }));
    expect(response.status).toBe(200);
    expect(response.headers.get('X-Kavora-Speculation-Accepted')).toBeNull();
    await response.body?.cancel().catch(() => undefined);
  });
});

describe('createSpeculativePrefixFilter', () => {
  it('removes the rendered prefix across chunk boundaries and passes the rest through', () => {
    const filter = createSpeculativePrefixFilter('Hello world');
    expect(filter('Hel')).toBe('');
    expect(filter('lo wor')).toBe('');
    expect(filter('ld, friend')).toBe(', friend');
    expect(filter('!')).toBe('!');
    expect(filter.diverged).toBe(false);
  });

  it('reports divergence and forwards the remainder from the divergence point', () => {
    const filter = createSpeculativePrefixFilter('Hello world');
    expect(filter('Hell')).toBe('');
    // 'o ' still matches the remaining prefix; 't' diverges from 'w'.
    expect(filter('o there')).toBe('there');
    expect(filter.diverged).toBe(true);
    // Once diverged, nothing more is stripped.
    expect(filter(' world')).toBe(' world');
  });

  it('passes everything through once the prefix is fully consumed', () => {
    const filter = createSpeculativePrefixFilter('Hi');
    expect(filter('Hi')).toBe('');
    expect(filter(' again')).toBe(' again');
    expect(filter.diverged).toBe(false);
  });

  it('exposes the speculation id and similarity as request headers', () => {
    expect(speculationHeaders(null)).toEqual({});
    const headers = speculationHeaders(hit('x', 'spec-9876-wxyz'));
    expect(headers).toEqual({
      'x-kavora-speculation-id': 'spec-9876-wxyz',
      'x-kavora-speculation-similarity': '0.950',
    });
  });
});

describe('ComposerDock draft observation', () => {
  beforeAll(() => {
    window.matchMedia = vi.fn().mockImplementation(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    window.PointerEvent = MouseEvent as typeof PointerEvent;
    window.HTMLElement.prototype.hasPointerCapture = () => false;
    window.HTMLElement.prototype.setPointerCapture = vi.fn();
    window.HTMLElement.prototype.releasePointerCapture = vi.fn();
  });

  it('reports every keystroke and the reset after a successful send', () => {
    const onDraftChange = vi.fn();
    const onSend = vi.fn(() => true);
    render(
      <ComposerDock
        streaming={false}
        onSend={onSend}
        onStop={() => undefined}
        extended={false}
        onExtendedChange={() => undefined}
        webSearch={false}
        onWebSearchChange={() => undefined}
        onDraftChange={onDraftChange}
      />,
    );
    const textarea = screen.getByPlaceholderText('Message Kavora…');
    fireEvent.change(textarea, { target: { value: 'Write a plan' } });
    expect(onDraftChange).toHaveBeenLastCalledWith('Write a plan');

    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledWith('Write a plan', false, false, false, []);
    expect(onDraftChange).toHaveBeenLastCalledWith('');
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/chat/route';
import { isDefaultLiveEnabled } from '@/lib/ai/engine';
import { isBuiltInLiveEnabled, streamBuiltInFreeProvider } from '@/lib/ai/provider-client';
import { resetRateLimitStore } from '@/lib/ai/rate-limit';

const ENDPOINT = 'https://text.pollinations.ai/openai';
const OPT_IN = { 'x-kavora-default-live': 'true' };
const sse = (frames: unknown[]) =>
  new Response(frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join('') + 'data: [DONE]\n\n');
const completion = (content: string) => Response.json({ choices: [{ message: { content } }] });
const delta = (content: string) => ({ choices: [{ delta: { content } }] });
const chatRequest = (content: string, extra: Record<string, unknown> = {}) =>
  new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': 'dl-e2e', ...OPT_IN },
    body: JSON.stringify({ messages: [{ role: 'user', content }], ...extra }),
  });
const readEvents = async (response: Response) =>
  (await response.text())
    .split(/\r?\n\r?\n/)
    .filter((frame) => frame.startsWith('data: '))
    .map((frame) => JSON.parse(frame.slice(6)) as Record<string, unknown>);
const textOf = (events: Array<Record<string, unknown>>) =>
  events
    .filter((e) => e.type === 'delta')
    .map((e) => String(e.content))
    .join('');
const collect = async (stream: AsyncGenerator<string>) => {
  const chunks: string[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
};

beforeEach(() => {
  resetRateLimitStore();
  ['OPENAI', 'ANTHROPIC', 'GEMINI', 'GROQ', 'OPENROUTER'].forEach((k) =>
    vi.stubEnv(`${k}_API_KEY`, ''),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('built-in default live provider', () => {
  it('activates by runtime default or explicit opt-in header only', () => {
    expect(isBuiltInLiveEnabled(new Headers(OPT_IN))).toBe(true);
    expect(isBuiltInLiveEnabled(new Headers({ 'x-kavora-default-live': 'false' }))).toBe(false);
    // Vitest is the unit-test runtime: no implicit outbound calls happen here.
    expect(isBuiltInLiveEnabled(new Headers())).toBe(false);
    expect(isDefaultLiveEnabled(new Headers(OPT_IN))).toBe(true);
  });

  it('streams keyless SSE deltas with the system prompt, JSON body and abort timeout', async () => {
    const upstream = vi.fn<typeof fetch>().mockResolvedValue(sse([delta('Real '), delta('live.')]));
    const chunks = await collect(
      streamBuiltInFreeProvider([{ role: 'user', content: 'Hi' }], 'You are Kavora.', undefined, {
        fetchImpl: upstream,
      }),
    );
    expect(chunks.join('')).toBe('Real live.');
    const [url, init] = upstream.mock.calls[0]!;
    expect(url).toBe(ENDPOINT);
    expect(init?.method).toBe('POST');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init?.body))).toEqual({
      model: 'openai',
      messages: [
        { role: 'system', content: 'You are Kavora.' },
        { role: 'user', content: 'Hi' },
      ],
      stream: true,
    });
    expect(new Headers(init?.headers).get('authorization')).toBeNull();
  });

  it('accepts a buffered, non-streaming JSON completion body', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async () => completion('Buffered.')),
    );
    expect(
      await collect(streamBuiltInFreeProvider([{ role: 'user', content: 'Hi' }], 'Be brief.')),
    ).toEqual(['Buffered.']);
  });

  it('streams default-live tokens through POST /api/chat with ReAct grounding', async () => {
    const upstream = vi.fn<typeof fetch>(async () => completion('Grounded live reply.'));
    vi.stubGlobal('fetch', upstream);
    // Deep tier keeps the ReAct grounding pass; fast turns answer without a lookup.
    const response = await POST(chatRequest('What is the CAP theorem?', { extendedThinking: true }));
    expect(response.status).toBe(200);
    expect(response.headers.get('X-Kavora-Default-Live')).toBe('openai');
    const events = await readEvents(response);
    expect(textOf(events)).toBe('Grounded live reply.');
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'meta', usage: expect.objectContaining({ mode: 'live' }) }),
    );
    expect(events.at(-1)).toEqual({ type: 'done' });
    // The ReAct loop grounds the live prompt before the keyless model answers.
    const liveCall = upstream.mock.calls.find(([url]) => url === ENDPOINT)!;
    expect(String(liveCall[1]?.body)).toContain('Verified server-side tool observations');
  });

  it('surfaces a live-provider error instead of synthesizing when the endpoint is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new TypeError('offline')));
    const events = await readEvents(await POST(chatRequest('Write a Python fibonacci function.')));
    expect(textOf(events)).toBe('');
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'error', code: 'provider_unavailable' }),
    );
    expect(events.at(-1)).toEqual({ type: 'done' });
    expect(events.some((event) => event.type === 'meta')).toBe(false);
    expect(JSON.stringify(events)).not.toContain('offline');
  });
});

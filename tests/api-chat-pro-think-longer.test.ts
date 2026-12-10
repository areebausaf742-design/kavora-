// @vitest-environment node
/**
 * Regression contract for the reported Monkey-testing failure: selecting
 * "Kavora Pro" and "Think longer" (the client sends `modelId: 'pro'` and
 * `extendedThinking: true`) ended the turn in a hard server-side error instead
 * of a streamed answer.
 *
 * Why the combination was fragile: a think-longer turn plans the `deep` tier
 * with `high` thinking, and the provider chain is then restricted to the few
 * upstream models with a *documented* reasoning contract. When that heavy lane
 * failed (500, 503, timeout) the engine had nothing left to try, so it emitted
 * `provider_unavailable` and closed. There was also no per-turn execution
 * budget, so a slow lane could outlive the platform's `maxDuration` and the
 * browser saw a dropped connection ("Could not reach the server.").
 *
 * This file pins the four backend guarantees:
 *   1. the turn's normalized model + think-longer flag are traced, credential free;
 *   2. a failed heavy lane logs the exact upstream HTTP status, credential free;
 *   3. a failed deep-reasoning lane cascades to a general Groq/Gemini lane
 *      instead of ending the turn with an error;
 *   4. an over-budget turn closes with a typed `model_timeout` frame, and the
 *      route budget stays inside Vercel's supported `maxDuration`.
 *
 * BYOK turns stay single-lane: a user's own failing key must never spend the
 * server's provider quota.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHAT_MODEL_TIMEOUT_CODE,
  CHAT_ROUTE_BUDGET_MS,
  POST,
  maxDuration,
} from '@/app/api/chat/route';
import { resetRateLimitStore } from '@/lib/ai/rate-limit';

const sseText = (text: string) =>
  new Response(
    `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`,
    { headers: { 'content-type': 'text/event-stream' } },
  );

function chatRequest(
  body: unknown,
  clientKey = 'pro-think-client',
  extras: Record<string, string> = {},
): Request {
  return new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': clientKey,
      ...extras,
    },
    body: JSON.stringify(body),
  });
}

/** The exact payload the composer sends for "Kavora Pro" + "Think longer". */
const proThinkBody = {
  messages: [{ role: 'user', content: 'Design a multi-region payment system.' }],
  modelId: 'pro',
  extendedThinking: true,
};

async function readEvents(response: Response): Promise<Array<Record<string, unknown>>> {
  const rawBody = await response.text();
  return rawBody
    .split(/\r?\n\r?\n/)
    .filter((frame) => frame.startsWith('data: '))
    .map((frame) => JSON.parse(frame.slice('data: '.length)) as Record<string, unknown>);
}

const bodyOf = (init: RequestInit | undefined) =>
  JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;

beforeEach(() => {
  resetRateLimitStore();
  for (const key of [
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'GEMINI_API_KEY',
    'GROQ_API_KEY',
    'OPENROUTER_API_KEY',
    'NVIDIA_API_KEY',
    'POLLINATIONS_API_KEY',
    'KAVORA_PRIMARY_PROVIDER',
  ]) {
    vi.stubEnv(key, '');
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('POST /api/chat with Kavora Pro + Think longer', () => {
  it('traces the normalized model and the think-longer flag for the turn', async () => {
    vi.stubEnv('GROQ_API_KEY', 'groq-test-key-0001');
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async () => sseText('Traced answer.')),
    );
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    const response = await POST(chatRequest(proThinkBody, 'trace-client'));
    await readEvents(response);

    const turn = info.mock.calls.find(([label]) => label === '[chat] turn');
    expect(turn?.[1]).toMatchObject({
      requestedModel: 'pro',
      model: 'kavora-pro',
      extendedThinking: true,
      tier: 'deep',
      thinkingLevel: 'high',
    });
    // The trace is diagnostic context only: no credential may reach the logs.
    expect(JSON.stringify(info.mock.calls)).not.toContain('groq-test-key-0001');
  });

  it('logs the exact upstream HTTP status of a failed heavy lane without leaking the key', async () => {
    vi.stubEnv('GROQ_API_KEY', 'groq-test-key-0002');
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async () => new Response('upstream exploded', { status: 500 })),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const response = await POST(chatRequest(proThinkBody, 'lane-log-client'));
    await readEvents(response);

    const failure = warn.mock.calls.find(([label]) => label === '[chat] provider lane failed');
    expect(failure?.[1]).toMatchObject({
      provider: 'groq',
      model: 'openai/gpt-oss-120b',
      kind: 'http',
      status: 500,
      willFailover: true,
    });
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain('groq-test-key-0002');
    expect(logged).not.toContain('upstream exploded');
  });

  it('cascades to a general Groq lane when every documented reasoning lane fails', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'gemini-test-key-0001');
    vi.stubEnv('GROQ_API_KEY', 'groq-test-key-0003');
    const upstream = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes('generativelanguage.googleapis.com')) {
        return new Response('heavy lane down', { status: 500 });
      }
      const body = bodyOf(init);
      if (body.model === 'openai/gpt-oss-120b') {
        return new Response('reasoning model down', { status: 500 });
      }
      return sseText('Standard lane answer.');
    });
    vi.stubGlobal('fetch', upstream);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const events = await readEvents(await POST(chatRequest(proThinkBody, 'cascade-client')));

    const text = events
      .filter(({ type }) => type === 'delta')
      .map(({ content }) => String(content))
      .join('');
    expect(text).toBe('Standard lane answer.');
    expect(events.some(({ type }) => type === 'error')).toBe(false);
    expect(
      events.some(
        ({ type, step }) =>
          type === 'reasoning' && /deep reasoning was unavailable/i.test(String(step)),
      ),
    ).toBe(true);

    // The cascaded request is a plain completion: no reasoning fields, so a
    // provider that rejects them can still answer the turn.
    const degraded = upstream.mock.calls
      .map(([, init]) => bodyOf(init))
      .find((body) => body.model === 'llama-3.3-70b-versatile');
    expect(degraded).toBeDefined();
    expect(degraded).not.toHaveProperty('reasoning_effort');
    expect(degraded).not.toHaveProperty('include_reasoning');
  });

  it('does not cascade a BYOK turn onto the server keys', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'gemini-test-key-0002');
    const upstream = vi.fn<typeof fetch>(
      async () => new Response('user key rejected', { status: 500 }),
    );
    vi.stubGlobal('fetch', upstream);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const events = await readEvents(
      await POST(
        chatRequest(
          {
            ...proThinkBody,
            providerConfig: { provider: 'groq', apiKey: 'user-owned-key-0001' },
          },
          'byok-client',
        ),
      ),
    );

    // The failing BYOK lane is retried as a whole chain once (a 5xx earns one
    // retry), but the turn never cascades onto the server's Gemini key.
    expect(upstream).toHaveBeenCalledTimes(2);
    expect(String(upstream.mock.calls[0]?.[0])).not.toContain('generativelanguage');
    expect(String(upstream.mock.calls[1]?.[0])).not.toContain('generativelanguage');
    expect(events.some(({ type }) => type === 'error')).toBe(true);
  });

  it('closes an over-budget turn with a typed model_timeout frame', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.stubEnv('OPENAI_API_KEY', 'openai-test-key-0001');
    // An upstream that never answers and never respects the abort signal: only
    // the route's own execution budget can end this turn.
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(() => new Promise<Response>(() => undefined)),
    );
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const response = await POST(chatRequest(proThinkBody, 'budget-client'));
    expect(response.status).toBe(200);
    const rawBody = response.text();

    await vi.advanceTimersByTimeAsync(CHAT_ROUTE_BUDGET_MS + 5_000);
    const raw = await rawBody;

    expect(raw).toContain(`"code":"${CHAT_MODEL_TIMEOUT_CODE}"`);
    expect(raw).toContain('The model took too long to think');
    // The old generic frame must not be used for a budget stop.
    expect(raw).not.toContain('The response was interrupted');
  });

  it('keeps the route execution budget inside the declared Vercel maxDuration', () => {
    // Highest value Vercel supports for a Node.js function on every plan.
    expect(maxDuration).toBe(300);
    expect(CHAT_ROUTE_BUDGET_MS).toBeLessThan(maxDuration * 1_000);
    // A think-longer turn legitimately waits minutes for deliberation.
    expect(CHAT_ROUTE_BUDGET_MS).toBeGreaterThanOrEqual(120_000);
    // Leave real headroom so the typed frame is written before the platform kill.
    expect(maxDuration * 1_000 - CHAT_ROUTE_BUDGET_MS).toBeGreaterThanOrEqual(15_000);
  });
});

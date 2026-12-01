// @vitest-environment node
/**
 * Provider fallback + truncation plumbing for Deep Research synthesis.
 *
 * A lane that fails before emitting anything must not burn the run: the next
 * lane gets a turn. A lane that hits its output cap must report `truncated` so
 * the engine can label the brief partial instead of finished.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUILT_IN_LIVE_MODELS_ENDPOINT,
  resetBuiltInLiveModelCache,
} from '@/lib/ai/provider-client';
import {
  createDeepResearchCompleter,
  resolveSynthesisLanes,
  type SynthesisMeta,
} from '@/server/research/deep-research-completer';

const MESSAGES = [
  { role: 'system' as const, content: 'You write briefs.' },
  { role: 'user' as const, content: 'Research question: test.' },
];

/** Live-catalogue response for the built-in lane's server-side model discovery. */
const modelCatalogue = () =>
  Response.json({
    object: 'list',
    data: [
      {
        id: 'openai/gpt-5.4-nano',
        object: 'model',
        category: 'text',
        output_modalities: ['text'],
        supported_endpoints: ['/v1/chat/completions'],
        supported_parameters: ['stream'],
        paid_only: false,
      },
    ],
  });

beforeEach(() => {
  resetBuiltInLiveModelCache();
});

const OPENAI_SSE = (text: string, finish = 'stop'): string =>
  `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: finish }] })}\n\n` +
  'data: [DONE]\n\n';

const BYOK_HEADERS = new Headers({
  'x-kavora-provider': 'openai',
  'x-kavora-model': 'gpt-4.1-mini',
  'x-kavora-api-key': 'sk-test-key-1234',
});

describe('createDeepResearchCompleter — provider fallback', () => {
  it('falls through to the next lane when the first provider fails before any content', async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.startsWith('https://api.groq.com')) {
        return new Response('upstream outage', { status: 503 });
      }
      return new Response(OPENAI_SSE('## Executive Brief\nBrief text. [1]'), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    const headers = new Headers({
      'x-kavora-provider': 'openai',
      'x-kavora-model': 'gpt-4.1-mini',
      'x-kavora-api-key': 'sk-test-key-1234',
    });
    const completer = createDeepResearchCompleter(
      headers,
      {
        env: {
          // A configured deep-research lane is tried first and fails hard.
          KAVORA_DEEP_RESEARCH_PROVIDER: 'groq',
          KAVORA_DEEP_RESEARCH_MODEL: 'llama-3.3-70b-versatile',
          GROQ_API_KEY: 'gsk-test-key-1234',
        },
        fetchImpl: fetchImpl as unknown as typeof fetch,
        logger: () => undefined,
      },
    );
    expect(completer).not.toBeNull();
    const text = await completer!(MESSAGES, { maxTokens: 3_200 });
    expect(text).toContain('Executive Brief');
    expect(calls.some((url) => url.startsWith('https://api.groq.com'))).toBe(true);
    expect(calls.some((url) => url.startsWith('https://api.openai.com'))).toBe(true);
  });

  it('reports the winning lane and cleanly completes when no truncation happened', async () => {
    const meta: SynthesisMeta[] = [];
    const fetchImpl = vi.fn<typeof fetch>(
      async () =>
        new Response(OPENAI_SSE('## Executive Brief\nSupported text. [1]'), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
    );
    const completer = createDeepResearchCompleter(
      BYOK_HEADERS,
      { env: {}, fetchImpl: fetchImpl as unknown as typeof fetch, logger: () => undefined },
      (value) => meta.push(value),
    );
    const text = await completer!(MESSAGES, { maxTokens: 3_200 });
    expect(text).toContain('Supported text');
    expect(meta).toHaveLength(1);
    expect(meta[0]?.truncated).toBe(false);
    expect(meta[0]?.lane).toContain('openai');
  });

  it('surfaces truncated=true when the provider stops at its output cap', async () => {
    const meta: SynthesisMeta[] = [];
    const fetchImpl = vi.fn<typeof fetch>(
      async () =>
        new Response(OPENAI_SSE('## Executive Brief\nCut off here', 'length'), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
    );
    const completer = createDeepResearchCompleter(
      BYOK_HEADERS,
      { env: {}, fetchImpl: fetchImpl as unknown as typeof fetch, logger: () => undefined },
      (value) => meta.push(value),
    );
    await completer!(MESSAGES, { maxTokens: 3_200 });
    expect(meta[0]?.truncated).toBe(true);
  });

  it('does not interleave lanes once partial text has reached the user', async () => {
    const meta: SynthesisMeta[] = [];
    const deltas: string[] = [];
    let builtInCalls = 0;
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.startsWith('https://api.openai.com')) {
        // Deliver one real delta, then break the body. Pull-based so the first
        // frame is consumed before the failure, exactly like a provider dropping
        // the connection mid-brief.
        let pulls = 0;
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            pulls += 1;
            if (pulls === 1) {
              controller.enqueue(
                new TextEncoder().encode(
                  `data: ${JSON.stringify({ choices: [{ delta: { content: '## Executive Brief\\nHalf' } }] })}\n\n`,
                ),
              );
              return;
            }
            controller.error(new Error('socket hang up'));
          },
        });
        return new Response(body, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      builtInCalls += 1;
      return new Response(OPENAI_SSE('second lane brief'), { status: 200 });
    });
    // Lane 1 = the user's BYOK chat provider; lane 2 = the keyless built-in lane.
    const headers = new Headers({
      'x-kavora-provider': 'openai',
      'x-kavora-model': 'gpt-4.1-mini',
      'x-kavora-api-key': 'sk-test-key-1234',
      'x-kavora-default-live': 'true',
    });
    const completer = createDeepResearchCompleter(
      headers,
      { env: {}, fetchImpl: fetchImpl as unknown as typeof fetch, logger: () => undefined },
      (value) => meta.push(value),
    );
    // Partial text already reached the client: retrying another lane would splice
    // two briefs together, so the failure must surface instead.
    await expect(
      completer!(MESSAGES, { maxTokens: 3_200, onDelta: (chunk) => deltas.push(chunk) }),
    ).rejects.toBeTruthy();
    expect(deltas.join('')).toContain('Half');
    expect(builtInCalls).toBe(0);
    expect(meta).toHaveLength(1);
    expect(meta[0]?.truncated).toBe(false);
  });

  it('falls back to the next lane when a provider times out before any content', async () => {
    let builtInCalls = 0;
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.startsWith('https://api.openai.com')) {
        // The watchdog aborts the request; the fetch rejects with a TimeoutError.
        throw new DOMException('Live stream went idle.', 'TimeoutError');
      }
      // Built-in lane model discovery on the current Pollinations API; only the
      // completions call counts as "the built-in lane ran".
      if (url === BUILT_IN_LIVE_MODELS_ENDPOINT) return modelCatalogue();
      builtInCalls += 1;
      return new Response(OPENAI_SSE('fallback brief'), { status: 200 });
    });
    const headers = new Headers({
      'x-kavora-provider': 'openai',
      'x-kavora-model': 'gpt-4.1-mini',
      'x-kavora-api-key': 'sk-test-key-1234',
      'x-kavora-default-live': 'true',
    });
    const completer = createDeepResearchCompleter(
      headers,
      { env: {}, fetchImpl: fetchImpl as unknown as typeof fetch, logger: () => undefined },
    );
    const text = await completer!(MESSAGES, { maxTokens: 3_200 });
    expect(text).toContain('fallback brief');
    expect(builtInCalls).toBe(1);
  });
});

describe('resolveSynthesisLanes', () => {
  it('never leaks a key into a lane label', () => {
    const lanes = resolveSynthesisLanes(BYOK_HEADERS, { env: {} });
    expect(lanes.length).toBeGreaterThan(0);
    for (const lane of lanes) {
      expect(lane.label).not.toContain('sk-test-key-1234');
    }
  });
});

describe('synthesis validation and failures', () => {
  const quiet = () => undefined;
  it('rejects invalid configured and chat providers without exposing their value', async () => {
    for (const deps of [
      { env: { KAVORA_DEEP_RESEARCH_PROVIDER: 'bad-secret-provider', OPENAI_API_KEY: 'sk-test-key-1234' } },
      { env: {}, providerConfig: { provider: 'bad-secret-provider' } },
    ]) {
      const logs: string[] = [];
      const fetchImpl = vi.fn<typeof fetch>();
      const complete = createDeepResearchCompleter(new Headers(), { ...deps, fetchImpl, logger: (line) => logs.push(line) });
      await expect(complete!(MESSAGES, { maxTokens: 100 })).rejects.toMatchObject({ kind: 'invalid_provider' });
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(logs.join()).not.toContain('bad-secret-provider');
    }
  });

  it('rejects malformed model rather than substituting a default', async () => {
    for (const deps of [
      { env: { KAVORA_DEEP_RESEARCH_PROVIDER: 'openai', KAVORA_DEEP_RESEARCH_MODEL: 'bad model secret', OPENAI_API_KEY: 'sk-test-key-1234' } },
      { env: {}, providerConfig: { provider: 'openai', upstreamModel: 'bad model secret', apiKey: 'sk-test-key-1234' } },
    ]) {
      const fetchImpl = vi.fn<typeof fetch>();
      const complete = createDeepResearchCompleter(new Headers(), { ...deps, fetchImpl, logger: quiet });
      await expect(complete!(MESSAGES, { maxTokens: 100 })).rejects.toMatchObject({ kind: 'invalid_model' });
      expect(fetchImpl).not.toHaveBeenCalled();
    }
  });

  it.each([400, 404, 422])('classifies HTTP %i as invalid model and keeps provider details without response body', async (status) => {
    const logs: string[] = [];
    const complete = createDeepResearchCompleter(BYOK_HEADERS, {
      env: {}, logger: (line) => logs.push(line),
      fetchImpl: async () => new Response('secret provider body', { status }),
    });
    const error = await complete!(MESSAGES, { maxTokens: 100 }).catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: 'invalid_model', status, provider: 'openai', model: 'gpt-4.1-mini' });
    expect(JSON.stringify(error) + String(error) + logs.join()).not.toContain('secret provider body');
  });

  it('falls back from an invalid configured lane to a valid chat lane', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(OPENAI_SSE('valid fallback'), {
      status: 200, headers: { 'content-type': 'text/event-stream' },
    }));
    const complete = createDeepResearchCompleter(BYOK_HEADERS, {
      env: { KAVORA_DEEP_RESEARCH_PROVIDER: 'not-a-provider' }, fetchImpl, logger: quiet,
    });
    await expect(complete!(MESSAGES, { maxTokens: 100 })).resolves.toContain('valid fallback');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('reports missing key as failure rather than calling the built-in lane accidentally', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const complete = createDeepResearchCompleter(new Headers(), {
      env: { KAVORA_DEEP_RESEARCH_PROVIDER: 'openai' }, fetchImpl, logger: quiet,
    });
    await expect(complete!(MESSAGES, { maxTokens: 100 })).rejects.toMatchObject({ kind: 'missing_api_key', provider: 'openai' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('reports failure when all providers are unavailable', async () => {
    const complete = createDeepResearchCompleter(BYOK_HEADERS, {
      env: { KAVORA_DEEP_RESEARCH_PROVIDER: 'groq', GROQ_API_KEY: 'gsk-test-key-1234' },
      fetchImpl: async () => new Response('outage', { status: 503 }), logger: quiet,
    });
    await expect(complete!(MESSAGES, { maxTokens: 100 })).rejects.toMatchObject({ kind: 'provider_unavailable', provider: 'openai', status: 503 });
  });

  it('does not fall back after cancellation', async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      controller.abort();
      throw new DOMException('aborted', 'AbortError');
    });
    const headers = new Headers(BYOK_HEADERS);
    headers.set('x-kavora-default-live', 'true');
    const complete = createDeepResearchCompleter(headers, { env: {}, fetchImpl, logger: quiet });
    await expect(complete!(MESSAGES, { maxTokens: 100, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('deduplicates identical lanes and keeps the built-in lane last', () => {
    const headers = new Headers(BYOK_HEADERS);
    headers.set('x-kavora-default-live', 'true');
    const lanes = resolveSynthesisLanes(headers, {
      env: { KAVORA_DEEP_RESEARCH_PROVIDER: 'openai', KAVORA_DEEP_RESEARCH_MODEL: 'gpt-4.1-mini', OPENAI_API_KEY: 'sk-test-key-1234' },
      logger: quiet,
    });
    expect(lanes.map((lane) => lane.id)).toEqual(['configured-deep-research', 'built-in-live']);
  });
});

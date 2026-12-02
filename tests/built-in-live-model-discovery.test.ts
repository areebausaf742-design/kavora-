// @vitest-environment node
/**
 * Server-side model discovery + authentication for the built-in live lane.
 *
 * The current Pollinations API (gen.pollinations.ai) requires model IDs to be
 * discovered from `GET /v1/models` — never hardcoded — and authenticates with
 * `Authorization: Bearer <POLLINATIONS_API_KEY>` (server-only). These tests pin
 * the discovery contract, the safe-error behavior for empty/unusable
 * catalogues, the cache, and the exact authentication header construction.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUILT_IN_LIVE_ENDPOINT,
  BUILT_IN_LIVE_MODEL_CACHE_TTL_MS,
  BUILT_IN_LIVE_MODEL_ERROR_TTL_MS,
  BUILT_IN_LIVE_MODELS_ENDPOINT,
  BUILT_IN_LIVE_MODELS_UNAVAILABLE_MESSAGE,
  BUILT_IN_LIVE_MODEL_UNAVAILABLE_MESSAGE,
  builtInLiveApiKey,
  builtInLiveAuthHeaders,
  parseBuiltInLiveModel,
  peekBuiltInLiveModelId,
  resetBuiltInLiveModelCache,
  resolveBuiltInLiveModelId,
  selectBuiltInLiveModel,
  streamBuiltInFreeProvider,
  ReasoningUnavailableError,
} from '@/lib/ai/provider-client';

/** A realistic catalogue entry shaped like the live `GET /v1/models` response. */
const entry = (overrides: Record<string, unknown> = {}) => ({
  id: 'openai/gpt-5.4-nano',
  object: 'model',
  category: 'text',
  output_modalities: ['text'],
  supported_endpoints: ['/v1/chat/completions', '/v1/responses', '/v1/messages'],
  supported_parameters: ['max_tokens', 'stream', 'tools'],
  paid_only: false,
  community: false,
  health: { status: 'healthy', success_rate: 99, requests: 100 },
  ...overrides,
});

const catalogue = (models: unknown[]) => Response.json({ object: 'list', data: models });

const collect = async (stream: AsyncGenerator<string>) => {
  const chunks: string[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
};

beforeEach(() => {
  resetBuiltInLiveModelCache();
  vi.stubEnv('POLLINATIONS_API_KEY', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('built-in live model discovery', () => {
  it('returns a usable model from the live catalogue (no hardcoded model id)', async () => {
    // The catalogue names the model; the discovered id must come from it verbatim.
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(catalogue([entry({ id: 'acme/verified-chat-2' })]));
    await expect(resolveBuiltInLiveModelId({ fetchImpl })).resolves.toBe('acme/verified-chat-2');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe(BUILT_IN_LIVE_MODELS_ENDPOINT);
    expect(init?.method).toBe('GET');
  });

  it('selects the free, healthy, official model and validates chat + streaming support', () => {
    const payload = {
      object: 'list',
      data: [
        entry({ id: 'paid/first', paid_only: true }),
        entry({ id: 'community/free', community: true }),
        entry({ id: 'official/free-healthy' }),
        entry({ id: 'official/free-sick', health: { status: 'degraded' } }),
      ],
    };
    const model = selectBuiltInLiveModel(payload);
    expect(model?.id).toBe('official/free-healthy');
    // Entries that cannot serve the required path are rejected outright.
    expect(
      parseBuiltInLiveModel(
        entry({ id: 'img/flux', category: 'image', output_modalities: ['image'] }),
      ),
    ).toBeNull();
    expect(
      parseBuiltInLiveModel(entry({ id: 'text/no-chat', supported_endpoints: ['/v1/responses'] })),
    ).toBeNull();
    expect(
      parseBuiltInLiveModel(entry({ id: 'text/no-stream', supported_parameters: ['tools'] })),
    ).toBeNull();
    expect(parseBuiltInLiveModel(entry({ id: 'not a model id!' }))).toBeNull();
    expect(parseBuiltInLiveModel({ id: 'mystery/model' })).toBeNull();
    expect(selectBuiltInLiveModel({ object: 'list', data: [] })).toBeNull();
    expect(selectBuiltInLiveModel('<html>not json</html>')).toBeNull();
  });

  it('produces a safe error for an empty catalogue', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(catalogue([]));
    await expect(resolveBuiltInLiveModelId({ fetchImpl })).rejects.toThrow(
      BUILT_IN_LIVE_MODEL_UNAVAILABLE_MESSAGE,
    );
    expect(peekBuiltInLiveModelId()).toBeNull();
  });

  it('produces a safe error for HTTP failures and non-catalogue bodies', async () => {
    const httpError = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('maintenance', { status: 503 }));
    await expect(resolveBuiltInLiveModelId({ fetchImpl: httpError })).rejects.toThrow(
      BUILT_IN_LIVE_MODELS_UNAVAILABLE_MESSAGE,
    );
    resetBuiltInLiveModelCache();
    const htmlPage = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('<html>quota notice</html>'));
    await expect(resolveBuiltInLiveModelId({ fetchImpl: htmlPage })).rejects.toThrow(
      BUILT_IN_LIVE_MODELS_UNAVAILABLE_MESSAGE,
    );
  });

  it('never silently uses an unsupported model', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      catalogue([
        entry({
          id: 'black-forest-labs/flux.1-schnell',
          category: 'image',
          supported_endpoints: ['/v1/images/generations'],
        }),
        entry({ id: 'text/no-chat-endpoint', supported_endpoints: ['/v1/messages'] }),
        entry({ id: 'text/no-streaming', supported_parameters: ['tools', 'temperature'] }),
      ]),
    );
    await expect(resolveBuiltInLiveModelId({ fetchImpl })).rejects.toThrow(
      BUILT_IN_LIVE_MODEL_UNAVAILABLE_MESSAGE,
    );
    // The chat streamer must fail the same safe way and never POST upstream.
    resetBuiltInLiveModelCache();
    const streamFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        catalogue([entry({ id: 'image-only', category: 'image', output_modalities: ['image'] })]),
      );
    await expect(
      collect(
        streamBuiltInFreeProvider([{ role: 'user', content: 'Hi' }], '', undefined, {
          fetchImpl: streamFetch,
        }),
      ),
    ).rejects.toThrow(BUILT_IN_LIVE_MODEL_UNAVAILABLE_MESSAGE);
    expect(streamFetch.mock.calls.some(([url]) => String(url) === BUILT_IN_LIVE_ENDPOINT)).toBe(
      false,
    );
  });

  it('caches discovery instead of fetching the catalogue for every message', async () => {
    let clock = 1_000_000;
    const now = () => clock;
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => catalogue([entry({ id: 'cached/model-1' })]));
    await expect(resolveBuiltInLiveModelId({ fetchImpl, now })).resolves.toBe('cached/model-1');
    await expect(resolveBuiltInLiveModelId({ fetchImpl, now })).resolves.toBe('cached/model-1');
    await expect(resolveBuiltInLiveModelId({ fetchImpl, now })).resolves.toBe('cached/model-1');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    // After the TTL the catalogue is refreshed once more.
    clock += BUILT_IN_LIVE_MODEL_CACHE_TTL_MS + 1;
    await expect(resolveBuiltInLiveModelId({ fetchImpl, now })).resolves.toBe('cached/model-1');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('shares one in-flight catalogue request across concurrent callers', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(catalogue([entry({ id: 'shared/model-1' })]));
    const results = await Promise.all([
      resolveBuiltInLiveModelId({ fetchImpl }),
      resolveBuiltInLiveModelId({ fetchImpl }),
      resolveBuiltInLiveModelId({ fetchImpl }),
    ]);
    expect(results).toEqual(['shared/model-1', 'shared/model-1', 'shared/model-1']);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('remembers a failed discovery briefly, then retries', async () => {
    let clock = 2_000_000;
    const now = () => clock;
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('outage', { status: 500 }))
      .mockResolvedValueOnce(catalogue([entry({ id: 'recovered/model-1' })]));
    await expect(resolveBuiltInLiveModelId({ fetchImpl, now })).rejects.toThrow(
      BUILT_IN_LIVE_MODELS_UNAVAILABLE_MESSAGE,
    );
    await expect(resolveBuiltInLiveModelId({ fetchImpl, now })).rejects.toThrow(
      BUILT_IN_LIVE_MODELS_UNAVAILABLE_MESSAGE,
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1); // negative cache: no immediate hammering
    clock += BUILT_IN_LIVE_MODEL_ERROR_TTL_MS + 1;
    await expect(resolveBuiltInLiveModelId({ fetchImpl, now })).resolves.toBe('recovered/model-1');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('resetBuiltInLiveModelCache drops the cached selection', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => catalogue([entry({ id: 'fresh/model-1' })]));
    await resolveBuiltInLiveModelId({ fetchImpl });
    resetBuiltInLiveModelCache();
    expect(peekBuiltInLiveModelId()).toBeNull();
    await resolveBuiltInLiveModelId({ fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(peekBuiltInLiveModelId()).toBe('fresh/model-1');
  });
  it('selects only a verified reasoning model when Deep Reasoning is required', () => {
    const picked = selectBuiltInLiveModel(
      {
        data: [
          entry({ id: 'ordinary/best-ranked' }),
          entry({
            id: 'verified/reasoning',
            reasoning: true,
            supported_parameters: ['stream', 'reasoning_effort'],
          }),
        ],
      },
      { requireReasoning: true },
    );
    expect(picked?.id).toBe('verified/reasoning');
    expect(
      selectBuiltInLiveModel(
        {
          data: [
            entry({
              id: 'missing-endpoint-metadata',
              supported_endpoints: undefined,
              reasoning: true,
              supported_parameters: ['stream', 'reasoning_effort'],
            }),
          ],
        },
        { requireReasoning: true },
      ),
    ).toBeNull();
    expect(
      selectBuiltInLiveModel(
        {
          data: [
            entry({
              id: 'unhealthy/reasoning',
              reasoning: true,
              supported_parameters: ['stream', 'reasoning_effort'],
              health: { status: 'unhealthy' },
            }),
          ],
        },
        { requireReasoning: true },
      ),
    ).toBeNull();
  });

  it('fails closed without calling an ordinary model if no reasoning model exists', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(catalogue([entry()]));
    await expect(
      resolveBuiltInLiveModelId({ fetchImpl, requireReasoning: true }),
    ).rejects.toBeInstanceOf(ReasoningUnavailableError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls.some(([url]) => String(url) === BUILT_IN_LIVE_ENDPOINT)).toBe(
      false,
    );
  });

  it('isolates normal discovery from reasoning discovery in either cache order', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () =>
      catalogue([
        entry({ id: 'normal/cache-model' }),
        entry({
          id: 'reasoning/cache-model',
          reasoning: true,
          supported_parameters: ['stream', 'reasoning_effort'],
        }),
      ]),
    );
    await expect(resolveBuiltInLiveModelId({ fetchImpl })).resolves.toBe('normal/cache-model');
    await expect(resolveBuiltInLiveModelId({ fetchImpl, requireReasoning: true })).resolves.toBe(
      'reasoning/cache-model',
    );
    await expect(resolveBuiltInLiveModelId({ fetchImpl, requireReasoning: true })).resolves.toBe(
      'reasoning/cache-model',
    );
    await expect(resolveBuiltInLiveModelId({ fetchImpl })).resolves.toBe('normal/cache-model');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('keeps reasoning-first cache entries from changing normal discovery', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () =>
      catalogue([
        entry({ id: 'normal/reverse-order' }),
        entry({
          id: 'reasoning/reverse-order',
          reasoning: true,
          supported_parameters: ['stream', 'reasoning_effort'],
        }),
      ]),
    );
    await expect(resolveBuiltInLiveModelId({ fetchImpl, requireReasoning: true })).resolves.toBe(
      'reasoning/reverse-order',
    );
    await expect(resolveBuiltInLiveModelId({ fetchImpl })).resolves.toBe('normal/reverse-order');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('keeps concurrent normal and reasoning discoveries capability-isolated', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () =>
      catalogue([
        entry({ id: 'normal/concurrent' }),
        entry({
          id: 'reasoning/concurrent',
          reasoning: true,
          supported_parameters: ['stream', 'reasoning_effort'],
        }),
      ]),
    );
    const [normal, reasoning] = await Promise.all([
      resolveBuiltInLiveModelId({ fetchImpl }),
      resolveBuiltInLiveModelId({ fetchImpl, requireReasoning: true }),
    ]);
    expect(normal).toBe('normal/concurrent');
    expect(reasoning).toBe('reasoning/concurrent');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('does not let a cached reasoning discovery failure block normal discovery', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(catalogue([entry({ id: 'ordinary/only' })]))
      .mockResolvedValueOnce(catalogue([entry({ id: 'ordinary/only' })]));
    await expect(
      resolveBuiltInLiveModelId({ fetchImpl, requireReasoning: true }),
    ).rejects.toBeInstanceOf(ReasoningUnavailableError);
    await expect(resolveBuiltInLiveModelId({ fetchImpl })).resolves.toBe('ordinary/only');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('sends reasoning_effort high only for a verified catalogue model', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      if (String(input) === BUILT_IN_LIVE_MODELS_ENDPOINT) {
        return catalogue([
          entry({ id: 'ordinary/first' }),
          entry({
            id: 'verified/reasoning',
            reasoning: true,
            supported_parameters: ['stream', 'reasoning_effort'],
          }),
        ]);
      }
      return Response.json({ choices: [{ message: { content: 'ok' } }] });
    });
    await collect(
      streamBuiltInFreeProvider([{ role: 'user', content: 'Prove this.' }], '', undefined, {
        fetchImpl,
        reasoningEffort: 'high',
      }),
    );
    const chat = fetchImpl.mock.calls.find(([url]) => String(url) === BUILT_IN_LIVE_ENDPOINT)!;
    expect(JSON.parse(String(chat[1]?.body))).toMatchObject({
      model: 'verified/reasoning',
      reasoning_effort: 'high',
    });
  });
});

describe('built-in live authentication', () => {
  it('constructs the Bearer header from the server-only POLLINATIONS_API_KEY', async () => {
    vi.stubEnv('POLLINATIONS_API_KEY', 'sk-pollinations-server-key-4242');
    expect(builtInLiveApiKey()).toBe('sk-pollinations-server-key-4242');
    expect(builtInLiveAuthHeaders()).toEqual({
      Authorization: 'Bearer sk-pollinations-server-key-4242',
    });

    const routingFetch = vi.fn<typeof fetch>(async (input) => {
      if (String(input) === BUILT_IN_LIVE_MODELS_ENDPOINT) {
        return catalogue([entry({ id: 'auth/model-1' })]);
      }
      return new Response('data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    await collect(
      streamBuiltInFreeProvider([{ role: 'user', content: 'Hi' }], 'Be brief.', undefined, {
        fetchImpl: routingFetch,
      }),
    );
    const discoveryCall = routingFetch.mock.calls.find(
      ([url]) => String(url) === BUILT_IN_LIVE_MODELS_ENDPOINT,
    )!;
    const chatCall = routingFetch.mock.calls.find(
      ([url]) => String(url) === BUILT_IN_LIVE_ENDPOINT,
    )!;
    expect(new Headers(discoveryCall[1]?.headers).get('authorization')).toBe(
      'Bearer sk-pollinations-server-key-4242',
    );
    expect(new Headers(chatCall[1]?.headers).get('authorization')).toBe(
      'Bearer sk-pollinations-server-key-4242',
    );
  });

  it('sends no authorization header when the key is missing, without crashing', async () => {
    expect(builtInLiveApiKey()).toBeUndefined();
    expect(builtInLiveAuthHeaders()).toEqual({});
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(catalogue([entry({ id: 'anon/model-1' })]));
    await expect(resolveBuiltInLiveModelId({ fetchImpl })).resolves.toBe('anon/model-1');
    const headers = new Headers(fetchImpl.mock.calls[0]![1]?.headers);
    expect(headers.get('authorization')).toBeNull();
  });

  it('never forwards an inbound credential and never leaks the key upstream or into errors', async () => {
    vi.stubEnv('POLLINATIONS_API_KEY', 'sk-pollinations-server-key-9999');
    const routingFetch = vi.fn<typeof fetch>(async (input) => {
      if (String(input) === BUILT_IN_LIVE_MODELS_ENDPOINT) {
        return catalogue([entry({ id: 'safe/model-1' })]);
      }
      return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    // The stale inbound `Authorization`/`x-kavora-api-key` must be dropped and
    // replaced by exactly the server-side Bearer token.
    const staleHeaders = new Headers({
      authorization: 'Bearer sk-attacker-key',
      'x-kavora-api-key': 'sk-attacker-byok',
    });
    const chunks = await collect(
      streamBuiltInFreeProvider([{ role: 'user', content: 'Hi' }], '', undefined, {
        fetchImpl: routingFetch,
        headers: staleHeaders,
      }),
    );
    expect(chunks.join('')).toBe('ok');
    const chatCall = routingFetch.mock.calls.find(
      ([url]) => String(url) === BUILT_IN_LIVE_ENDPOINT,
    )!;
    const outbound = new Headers(chatCall[1]?.headers);
    expect(outbound.get('authorization')).toBe('Bearer sk-pollinations-server-key-9999');
    expect(String(chatCall[1]?.body ?? '')).not.toContain('sk-pollinations-server-key-9999');
    expect(outbound.get('x-kavora-api-key')).toBeNull();

    // A failed discovery reports a safe message that contains no secret material.
    resetBuiltInLiveModelCache();
    const failing = vi.fn<typeof fetch>().mockResolvedValue(new Response('nope', { status: 500 }));
    const error = await resolveBuiltInLiveModelId({ fetchImpl: failing }).catch((e: unknown) => e);
    expect(String(error)).not.toContain('sk-pollinations-server-key-9999');
    expect(String(error)).not.toContain('sk-attacker-key');
    expect(String(error)).toContain('temporarily unavailable');
  });

  it('prefers verified reasoning-capable models when preferReasoning is true', () => {
    const picked = selectBuiltInLiveModel(
      {
        data: [
          entry({ id: 'fast/no-reasoning', reasoning: false, supported_parameters: ['stream'] }),
          entry({
            id: 'deep/verified-reasoning',
            reasoning: true,
            supported_parameters: ['stream', 'reasoning_effort'],
          }),
        ],
      },
      { preferReasoning: true },
    );
    expect(picked?.id).toBe('deep/verified-reasoning');
    expect(picked?.reasoning).toBe(true);
    expect(picked?.supportsReasoningEffort).toBe(true);
  });
});

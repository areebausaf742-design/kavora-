import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  extractFinishReason,
  extractProviderUsage,
  ProviderHttpError,
  streamProvider,
  providers,
} from '@/lib/ai/provider-client';

const sse = (frames: unknown[]) =>
  new Response(frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join('') + 'data: [DONE]\n\n');
const collect = async (stream: AsyncGenerator<string>) => {
  const out: string[] = [];
  for await (const chunk of stream) out.push(chunk);
  return out;
};
const bodyOf = (mock: ReturnType<typeof vi.fn>, index = 0) =>
  JSON.parse(String(mock.mock.calls[index]?.[1]?.body ?? '{}')) as Record<string, unknown>;

afterEach(() => vi.unstubAllGlobals());

describe('provider usage and stop-reason extraction', () => {
  it('reads OpenAI-compatible usage only when the provider reports it', () => {
    expect(
      extractProviderUsage('openai', {
        usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
      }),
    ).toEqual({ promptTokens: 10, completionTokens: 4, totalTokens: 14 });
    expect(
      extractProviderUsage('openai', { choices: [{ delta: { content: 'x' } }] }),
    ).toBeUndefined();
    expect(extractProviderUsage('openai', { usage: { prompt_tokens: -1 } })).toBeUndefined();
  });

  it('reads Anthropic usage from message_start and message_delta', () => {
    expect(
      extractProviderUsage('anthropic', {
        type: 'message_start',
        message: { usage: { input_tokens: 99 } },
      }),
    ).toEqual({ promptTokens: 99 });
    expect(
      extractProviderUsage('anthropic', { type: 'message_delta', usage: { output_tokens: 21 } }),
    ).toEqual({ completionTokens: 21 });
  });

  it('reads Gemini usageMetadata', () => {
    expect(
      extractProviderUsage('gemini', {
        usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 6, totalTokenCount: 11 },
      }),
    ).toEqual({ promptTokens: 5, completionTokens: 6, totalTokens: 11 });
  });

  it('normalizes stop reasons, flagging output-cap stops as length', () => {
    expect(extractFinishReason('openai', { choices: [{ finish_reason: 'length' }] })).toBe(
      'length',
    );
    expect(extractFinishReason('openai', { choices: [{ finish_reason: 'stop' }] })).toBe('stop');
    expect(
      extractFinishReason('anthropic', {
        type: 'message_delta',
        delta: { stop_reason: 'max_tokens' },
      }),
    ).toBe('length');
    expect(extractFinishReason('gemini', { candidates: [{ finishReason: 'MAX_TOKENS' }] })).toBe(
      'length',
    );
    expect(
      extractFinishReason('openai', { choices: [{ delta: { content: 'x' } }] }),
    ).toBeUndefined();
  });
});

describe('streamProvider request parameters and errors', () => {
  it('sends the profile output cap and temperature to OpenAI-compatible providers', async () => {
    const upstream = vi.fn<typeof fetch>(async () =>
      sse([{ choices: [{ delta: { content: 'ok' } }] }]),
    );
    await collect(
      streamProvider(
        { provider: 'openai', apiKey: 'sk-test-0000000001', model: 'gpt-4.1-mini' },
        [
          { role: 'system', content: 'sys' },
          { role: 'user', content: 'hi' },
        ],
        undefined,
        { maxOutputTokens: 2048, temperature: 0.3, fetchImpl: upstream },
      ),
    );
    expect(bodyOf(upstream)).toMatchObject({ max_tokens: 2048, temperature: 0.3, stream: true });
  });

  it('uses the profile cap for Anthropic and falls back to 4096 when none is given', async () => {
    const upstream = vi.fn<typeof fetch>(async () => sse([{ type: 'message_stop' }]));
    const connection = {
      provider: 'anthropic' as const,
      apiKey: 'sk-ant-test-0001',
      model: 'claude-haiku-4-5',
    };
    await collect(
      streamProvider(connection, [{ role: 'user', content: 'hi' }], undefined, {
        fetchImpl: upstream,
        maxOutputTokens: 8192,
      }),
    );
    await collect(
      streamProvider(connection, [{ role: 'user', content: 'hi' }], undefined, {
        fetchImpl: upstream,
      }),
    );
    expect(bodyOf(upstream, 0).max_tokens).toBe(8192);
    expect(bodyOf(upstream, 1).max_tokens).toBe(4096);
  });

  it('sends generationConfig to Gemini', async () => {
    const upstream = vi.fn<typeof fetch>(async () =>
      sse([{ candidates: [{ content: { parts: [{ text: 'a' }] } }] }]),
    );
    await collect(
      streamProvider(
        { provider: 'gemini', apiKey: 'gemini-test-key-0001', model: 'gemini-3.8-flash' },
        [{ role: 'user', content: 'hi' }],
        undefined,
        { maxOutputTokens: 1024, temperature: 0.2, modelId: 'kavora', fetchImpl: upstream },
      ),
    );
    // A `low` thinking level caps Gemini's output at 2048 (only `high` gets 8192).
    expect(bodyOf(upstream).generationConfig).toEqual({
      maxOutputTokens: 2048,
      thinkingConfig: { thinkingLevel: 'low' },
    });
  });

  it('uses the stable Gemini model IDs for the three Kavora tiers', () => {
    expect(providers.gemini.models).toEqual([
      'gemini-3.8-flash',
      'gemini-3.8-flash-lite',
      'gemini-3.5-flash-lite',
    ]);
  });

  it('retries Gemini once without thinkingConfig after a 400 response', async () => {
    const upstream = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('invalid thinking config', { status: 400 }))
      .mockResolvedValueOnce(
        sse([{ candidates: [{ content: { parts: [{ text: 'fallback' }] } }] }]),
      );
    await collect(
      streamProvider(
        { provider: 'gemini', apiKey: 'gemini-test-key-0002', model: 'gemini-3.8-flash' },
        [{ role: 'user', content: 'hi' }],
        undefined,
        { maxOutputTokens: 2048, temperature: 0.2, modelId: 'kavora-pro', fetchImpl: upstream },
      ),
    );
    expect(upstream).toHaveBeenCalledTimes(2);
    expect(bodyOf(upstream, 0).generationConfig).toEqual({
      maxOutputTokens: 8192,
      thinkingConfig: { thinkingLevel: 'high' },
    });
    expect(bodyOf(upstream, 1).generationConfig).toEqual({ maxOutputTokens: 8192 });
    expect(JSON.stringify(bodyOf(upstream, 0))).not.toMatch(/temperature|topP|topK/i);
  });

  it('raises a typed error carrying only the status, never the upstream body', async () => {
    const upstream = vi.fn<typeof fetch>(
      async () => new Response('secret upstream detail', { status: 413 }),
    );
    let caught: unknown;
    try {
      await collect(
        streamProvider(
          { provider: 'openai', apiKey: 'sk-test-0000000002', model: 'gpt-4.1' },
          [{ role: 'user', content: 'hi' }],
          undefined,
          { fetchImpl: upstream },
        ),
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ProviderHttpError);
    expect((caught as ProviderHttpError).status).toBe(413);
    expect(String((caught as Error).message)).not.toContain('secret upstream detail');
  });

  it('reports provider usage and stop reasons through callbacks while streaming text', async () => {
    const usage: unknown[] = [];
    const finishes: string[] = [];
    const upstream = vi.fn<typeof fetch>(async () =>
      sse([
        { choices: [{ delta: { content: 'Hel' } }] },
        { choices: [{ delta: { content: 'lo' }, finish_reason: 'length' }] },
        { choices: [], usage: { prompt_tokens: 7, completion_tokens: 2 } },
      ]),
    );
    const text = await collect(
      streamProvider(
        { provider: 'openai', apiKey: 'sk-test-0000000003', model: 'gpt-4.1' },
        [{ role: 'user', content: 'hi' }],
        undefined,
        {
          fetchImpl: upstream,
          onUsage: (u) => usage.push(u),
          onFinish: (r) => finishes.push(r),
        },
      ),
    );
    expect(text.join('')).toBe('Hello');
    expect(usage).toEqual([{ promptTokens: 7, completionTokens: 2 }]);
    expect(finishes).toEqual(['length']);
  });
});

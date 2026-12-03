import { describe, expect, it, vi } from 'vitest';
import { resolveRouteConnections, routePrompt, streamWithFailover } from '@/lib/ai/model-router';

const lanes = [
  { provider: 'openai' as const, apiKey: 'openai-test-key', model: 'gpt-4.1-mini' },
  { provider: 'groq' as const, apiKey: 'groq-test-key', model: 'llama-3.3-70b-versatile' },
];

async function collect(stream: AsyncGenerator<string>): Promise<string> {
  let result = '';
  for await (const chunk of stream) result += chunk;
  return result;
}

describe('provider lane failover', () => {
  it('fails over when the first provider yields an empty response without emitting it', async () => {
    const streamImpl = vi.fn(async function* (connection: (typeof lanes)[number]) {
      if (connection.provider === 'openai') {
        yield '';
        return;
      }
      yield 'complete answer';
    });

    const onLane = vi.fn();
    const result = await collect(
      streamWithFailover(lanes, [{ role: 'user', content: 'hello' }], undefined, {
        streamImpl: streamImpl as never,
        onLane,
        ttftBudgetMs: 100,
      }),
    );

    expect(result).toBe('complete answer');
    expect(onLane.mock.calls.map(([event]) => event.reason)).toEqual(['error', 'first-token']);
  });
});

describe('reasoning route capability validation', () => {
  it('routes explicit reasoning only to verified provider/model pairs, including web search', () => {
    const env = {
      OPENAI_API_KEY: 'openai-test-key-1234',
      ANTHROPIC_API_KEY: 'anthropic-test-key-1234',
      GEMINI_API_KEY: 'gemini-test-key-1234',
      GROQ_API_KEY: 'groq-test-key-1234',
      OPENROUTER_API_KEY: 'openrouter-test-key-1234',
    };
    const { decision, lanes } = routePrompt({
      prompt: 'Compare these approaches carefully.',
      settings: { extendedThinking: true, webSearch: true },
      modelId: 'kavora',
      env,
    });
    expect(decision.primary.tier).toBe('reasoning');
    expect(lanes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ provider: 'anthropic', model: 'claude-sonnet-4-6' }),
        expect.objectContaining({ provider: 'gemini', model: 'gemini-3.8-flash' }),
        expect.objectContaining({ provider: 'groq', model: 'openai/gpt-oss-120b' }),
        expect.objectContaining({ provider: 'openrouter', model: 'anthropic/claude-sonnet-4.6' }),
      ]),
    );
    expect(lanes.some(({ provider }) => provider === 'openai')).toBe(false);
  });

  it('does not replace an unsupported explicit BYOK reasoning model with an ordinary fallback', () => {
    const { decision } = routePrompt({
      prompt: 'Think carefully about this.',
      settings: { extendedThinking: true },
      modelId: 'kavora',
      providerConfig: {
        provider: 'openai',
        apiKey: 'openai-test-key-1234',
        upstreamModel: 'gpt-4.1',
      },
    });
    expect(
      resolveRouteConnections(decision, {
        providerConfig: {
          provider: 'openai',
          apiKey: 'openai-test-key-1234',
          upstreamModel: 'gpt-4.1',
        },
      }),
    ).toEqual([]);
  });
});

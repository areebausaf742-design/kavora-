import { describe, expect, it, vi } from 'vitest';
import { streamWithFailover } from '@/lib/ai/model-router';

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

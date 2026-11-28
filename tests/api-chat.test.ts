import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/chat/route';
import { GET } from '@/app/api/health/route';
import { resetRateLimitStore } from '@/lib/ai/rate-limit';

function chatRequest(body: unknown, clientKey = 'test-client'): Request {
  return new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': clientKey,
    },
    body: JSON.stringify(body),
  });
}

async function readEvents(response: Response): Promise<Array<Record<string, unknown>>> {
  const rawBody = await response.text();
  return rawBody
    .split(/\r?\n\r?\n/)
    .filter((frame) => frame.startsWith('data: '))
    .map((frame) => JSON.parse(frame.slice('data: '.length)) as Record<string, unknown>);
}

beforeEach(() => {
  resetRateLimitStore();
  vi.stubEnv('OPENAI_API_KEY', '');
  vi.stubEnv('ANTHROPIC_API_KEY', '');
  vi.stubEnv('GEMINI_API_KEY', '');
});

describe('POST /api/chat', () => {
  it('returns a streamed SSE response with reasoning, deltas, usage, and completion events', async () => {
    const response = await POST(
      chatRequest({
        messages: [{ role: 'user', content: 'Write a TypeScript binary search function.' }],
        modelId: 'kavora',
      }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('X-RateLimit-Limit')).toBe('30');

    const events = await readEvents(response);
    const eventTypes = events.map((event) => event.type);
    expect(eventTypes).toContain('reasoning');
    expect(eventTypes).toContain('delta');
    expect(eventTypes).toContain('artifact');
    expect(eventTypes).toContain('meta');
    expect(eventTypes.at(-1)).toBe('done');

    const meta = events.find((event) => event.type === 'meta');
    expect(meta?.usage).toMatchObject({ mode: 'synthesizer' });
    expect((meta?.usage as Record<string, number>).totalTokens).toBeGreaterThan(0);
  });

  it('returns structured 400 validation errors for an invalid payload', async () => {
    const response = await POST(
      chatRequest({
        messages: [{ role: 'tool', content: '  ' }],
        modelId: 'not-a-model',
        extendedThinking: 'yes',
      }),
    );

    expect(response.status).toBe(400);
    const body = (await response.json()) as {
      error: { code: string; details: Array<{ path: string }> };
    };
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.details.map((issue) => issue.path)).toEqual(
      expect.arrayContaining([
        'messages[0].role',
        'messages[0].content',
        'modelId',
        'extendedThinking',
      ]),
    );
  });

  it('returns 429 with rate-limit headers when the client exceeds its quota', async () => {
    const payload = { messages: [{ role: 'user', content: 'Hello Kavora.' }] };

    for (let index = 0; index < 30; index += 1) {
      const response = await POST(chatRequest(payload, 'rate-limited-client'));
      expect(response.status).toBe(200);
      await response.arrayBuffer();
    }

    const limitedResponse = await POST(chatRequest(payload, 'rate-limited-client'));
    expect(limitedResponse.status).toBe(429);
    expect(limitedResponse.headers.get('X-RateLimit-Limit')).toBe('30');
    expect(limitedResponse.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(Number(limitedResponse.headers.get('X-RateLimit-Reset'))).toBeGreaterThan(0);
    expect(Number(limitedResponse.headers.get('Retry-After'))).toBeGreaterThan(0);
  });
});

describe('GET /api/health', () => {
  it('returns the local engine status and all registered models', async () => {
    const response = GET();
    expect(response.status).toBe(200);

    const body = (await response.json()) as {
      status: string;
      mode: string;
      models: Array<{ id: string; contextWindow: number }>;
    };
    expect(body.status).toBe('ok');
    expect(body.mode).toBe('synthesizer');
    expect(body.models.map((model) => model.id)).toEqual(['kavora', 'kavora-pro', 'kavora-light']);
    expect(body.models.every((model) => model.contextWindow === 128000)).toBe(true);
  });
});

// @vitest-environment node
/**
 * Route-level contract for a fail-closed rate limiter: an infrastructure
 * failure must surface as HTTP 503 `RATE_LIMIT_BACKEND_UNAVAILABLE`, never as
 * a 429 that blames the caller.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  RATE_LIMIT_BACKEND_UNAVAILABLE_CODE,
  createRateLimiter,
  rateLimitResponse,
} from '@/lib/ai/rate-limit';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('route mapping of a fail-closed limiter', () => {
  it('produces a 503 for the chat route when Redis is unreachable', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const limiter = createRateLimiter({
      limit: 30,
      prefix: 'chat',
      failClosed: true,
      env: {
        NODE_ENV: 'production',
        UPSTASH_REDIS_REST_URL: 'https://unreachable.upstash.io',
        UPSTASH_REDIS_REST_TOKEN: 'canary-token',
      },
      fetchImpl: (async () => {
        throw new TypeError('fetch failed');
      }) as unknown as typeof fetch,
    });

    const result = await limiter.checkAsync('198.51.100.4');
    const response = rateLimitResponse(result, 'Too many chat requests.');
    expect(response.status).toBe(503);

    const body = (await response.json()) as {
      error: { code: string; message: string };
    };
    expect(body.error.code).toBe(RATE_LIMIT_BACKEND_UNAVAILABLE_CODE);
    expect(body.error.message).not.toContain('unreachable.upstash.io');
    expect(body.error.message).not.toContain('canary-token');
  });
});

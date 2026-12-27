// @vitest-environment node
/**
 * Rate-limit enforcement policy (fail-open vs fail-closed).
 *
 * These tests pin the documented contract:
 *  - development always keeps the in-memory fallback;
 *  - production with working Redis uses distributed enforcement;
 *  - production with *missing* credentials and failClosed: true refuses traffic
 *    with `backendUnavailable` (never a silent per-process downgrade);
 *  - production with a *failing* Redis and failClosed: true does the same;
 *  - failClosed: false preserves the historical in-memory fallback;
 *  - the 503 response never names the Redis backend.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RATE_LIMIT_BACKEND_UNAVAILABLE_CODE,
  __resetRateLimitWarningsForTests,
  createRateLimiter,
  isDistributedRateLimitConfigured,
  isFailClosedRequested,
  rateLimitResponse,
} from '@/lib/ai/rate-limit';

const PROD = { NODE_ENV: 'production' } as Record<string, string | undefined>;
const DEV = { NODE_ENV: 'development' } as Record<string, string | undefined>;
const CREDS = {
  NODE_ENV: 'production',
  UPSTASH_REDIS_REST_URL: 'https://example-canary.upstash.io',
  UPSTASH_REDIS_REST_TOKEN: 'canary-token-not-real',
} as Record<string, string | undefined>;

/** A fetch stub that answers one Upstash EVAL call with a fixed counter. */
function okFetch(count: number, ttl = 30_000): typeof fetch {
  return (async () =>
    new Response(JSON.stringify({ result: [count, ttl] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch;
}

const failingFetch = (async () => {
  throw new Error('connect ECONNREFUSED https://secret-host.upstash.io');
}) as unknown as typeof fetch;

beforeEach(() => {
  __resetRateLimitWarningsForTests();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('fail-closed policy resolution', () => {
  it('fails closed by default in production and permits only an explicit opt-out', () => {
    expect(isFailClosedRequested({ NODE_ENV: 'production' })).toBe(true);
    expect(
      isFailClosedRequested({ NODE_ENV: 'production', KAVORA_RATE_LIMIT_FAIL_CLOSED: 'off' }),
    ).toBe(false);
    expect(
      isFailClosedRequested({ NODE_ENV: 'production', KAVORA_RATE_LIMIT_FAIL_CLOSED: 'on' }),
    ).toBe(true);
    // Never fail closed outside production: local dev has no Redis by design.
    expect(
      isFailClosedRequested({ NODE_ENV: 'development', KAVORA_RATE_LIMIT_FAIL_CLOSED: 'on' }),
    ).toBe(false);
  });

  it('reports Redis configuration without exposing the values', () => {
    expect(isDistributedRateLimitConfigured({})).toBe(false);
    expect(isDistributedRateLimitConfigured(CREDS)).toBe(true);
    expect(isDistributedRateLimitConfigured({ NODE_ENV: 'production' })).toBe(false);
  });
});

describe('distributed enforcement', () => {
  it('uses Redis when credentials exist (production, failClosed: false)', async () => {
    const limiter = createRateLimiter({
      limit: 2,
      now: () => 1_000,
      fetchImpl: okFetch(3),
      env: CREDS,
    });
    const result = await limiter.checkAsync('203.0.113.5');
    expect(result.allowed).toBe(false);
    expect(result.remaining).toBe(0);
    expect(result.backendUnavailable).toBeUndefined();
  });

  it('uses Redis when credentials exist (production, failClosed: true)', async () => {
    const limiter = createRateLimiter({
      limit: 5,
      now: () => 1_000,
      fetchImpl: okFetch(1),
      env: CREDS,
      failClosed: true,
    });
    const result = await limiter.checkAsync('203.0.113.5');
    expect(result.allowed).toBe(true);
    expect(result.backendUnavailable).toBeUndefined();
  });
});

describe('missing credentials', () => {
  it('keeps the in-memory fallback outside production even with failClosed', async () => {
    const limiter = createRateLimiter({
      limit: 2,
      now: () => 0,
      env: DEV,
      failClosed: true,
      fetchImpl: okFetch(1),
    });
    const first = await limiter.checkAsync('client');
    const second = await limiter.checkAsync('client');
    const third = await limiter.checkAsync('client');
    expect([first.allowed, second.allowed, third.allowed]).toEqual([true, true, false]);
    expect(third.backendUnavailable).toBeUndefined();
  });

  it('keeps the in-memory fallback in production only when explicitly disabled', async () => {
    const limiter = createRateLimiter({
      limit: 1,
      now: () => 0,
      env: PROD,
      failClosed: false,
      fetchImpl: okFetch(1),
    });
    expect((await limiter.checkAsync('client')).allowed).toBe(true);
    const second = await limiter.checkAsync('client');
    expect(second.allowed).toBe(false);
    expect(second.backendUnavailable).toBeUndefined();
  });

  it('refuses to silently downgrade in production when failClosed is true', async () => {
    const limiter = createRateLimiter({
      limit: 30,
      now: () => 5_000,
      env: PROD,
      failClosed: true,
      fetchImpl: okFetch(1),
    });
    const result = await limiter.checkAsync('client');
    expect(result.allowed).toBe(false);
    expect(result.backendUnavailable).toBe(true);
    // Never-per-process accounting: a second call is still unavailable even
    // though the in-memory window would have room.
    expect((await limiter.checkAsync('client')).backendUnavailable).toBe(true);
  });

  it('treats a non-function fetch as missing credentials under failClosed', async () => {
    const limiter = createRateLimiter({
      limit: 30,
      env: CREDS,
      failClosed: true,
      fetchImpl: undefined,
    });
    const original = globalThis.fetch;
    // Simulate an environment without fetch.
    Object.defineProperty(globalThis, 'fetch', { value: undefined, configurable: true });
    try {
      const result = await limiter.checkAsync('client');
      expect(result.backendUnavailable).toBe(true);
      expect(result.allowed).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'fetch', { value: original, configurable: true });
    }
  });
});

describe('Redis request failure', () => {
  it('falls back in memory when failClosed is false', async () => {
    const limiter = createRateLimiter({
      limit: 2,
      now: () => 0,
      env: CREDS,
      fetchImpl: failingFetch,
    });
    const first = await limiter.checkAsync('client');
    expect(first.allowed).toBe(true);
    expect(first.backendUnavailable).toBeUndefined();
  });

  it('returns a safe unavailable result when failClosed is true', async () => {
    const limiter = createRateLimiter({
      limit: 2,
      now: () => 0,
      env: CREDS,
      failClosed: true,
      fetchImpl: failingFetch,
    });
    const result = await limiter.checkAsync('client');
    expect(result.allowed).toBe(false);
    expect(result.backendUnavailable).toBe(true);
    expect(result.retryAfterMs).toBeGreaterThan(0);
  });

  it('treats a malformed Upstash reply as an infrastructure failure', async () => {
    const malformed = (async () =>
      new Response(JSON.stringify({ result: 'not-a-pair' }), {
        status: 200,
      })) as unknown as typeof fetch;
    const limiter = createRateLimiter({
      limit: 2,
      env: CREDS,
      failClosed: true,
      fetchImpl: malformed,
    });
    expect((await limiter.checkAsync('client')).backendUnavailable).toBe(true);
  });

  it('treats a non-2xx Upstash reply as an infrastructure failure', async () => {
    const unauthorized = (async () =>
      new Response('nope', { status: 401 })) as unknown as typeof fetch;
    const limiter = createRateLimiter({
      limit: 2,
      env: CREDS,
      failClosed: true,
      fetchImpl: unauthorized,
    });
    expect((await limiter.checkAsync('client')).backendUnavailable).toBe(true);
  });
});

describe('HTTP mapping', () => {
  it('maps backend unavailability to 503 with a distinct code, not 429', async () => {
    const response = rateLimitResponse({
      allowed: false,
      limit: 30,
      remaining: 0,
      resetAt: Date.now() + 60_000,
      retryAfterMs: 60_000,
      backendUnavailable: true,
    });
    expect(response.status).toBe(503);
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe(RATE_LIMIT_BACKEND_UNAVAILABLE_CODE);
    // No infrastructure detail may leak into the body.
    expect(body.error.message).not.toMatch(/upstash|redis|token|https?:\/\//i);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });

  it('still maps a genuine rejection to 429 with Retry-After', async () => {
    const response = rateLimitResponse({
      allowed: false,
      limit: 30,
      remaining: 0,
      resetAt: Date.now() + 30_000,
      retryAfterMs: 30_000,
    });
    expect(response.status).toBe(429);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe('RATE_LIMITED');
    expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(0);
  });

  it('never writes a Redis credential into a response header', async () => {
    const response = rateLimitResponse({
      allowed: false,
      limit: 5,
      remaining: 0,
      resetAt: 0,
      retryAfterMs: 1_000,
      backendUnavailable: true,
    });
    const headerText = [...response.headers.entries()].flat().join(' ');
    expect(headerText).not.toContain('canary-token-not-real');
    expect(headerText).not.toContain('upstash.io');
  });
});

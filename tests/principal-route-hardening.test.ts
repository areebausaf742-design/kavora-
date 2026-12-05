// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as speculate } from '@/app/api/chat/speculate/route';
import { GET as getThreads } from '@/app/api/threads/route';
import {
  RATE_LIMIT_BACKEND_UNAVAILABLE_CODE,
  resetRateLimitStore,
} from '@/lib/ai/rate-limit';
import { resetDbRateLimiters } from '@/server/db/request-owner';

function jsonRequest(url: string, body: unknown, ip: string): Request {
  return new Request(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-real-ip': ip,
      origin: new URL(url).origin,
    },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  resetRateLimitStore();
  resetDbRateLimiters();
  vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
  vi.stubEnv('KAVORA_OWNER_SECRET', 'principal-route-test-owner-secret');
  vi.stubEnv('KAVORA_ALLOW_NO_ORIGIN', 'true');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetRateLimitStore();
  resetDbRateLimiters();
});

describe('private owner scopes fail closed', () => {
  it('does not downgrade speculative output to an IP scope when production owner signing is absent', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('KAVORA_OWNER_SECRET', '');

    const response = await speculate(
      jsonRequest(
        'https://kavora.test/api/chat/speculate',
        { action: 'commit', prompt: 'private draft' },
        '203.0.113.120',
      ),
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'OWNER_IDENTITY_UNAVAILABLE' },
    });
    expect(response.headers.get('x-kavora-speculation')).not.toBe('hit');
  });
});

describe('rate-limit infrastructure error mapping', () => {
  it('maps a thrown owner-route limiter failure to the safe 503 contract', async () => {
    const { withRequestOwner, dbReadIpRateLimiter } = await import('@/server/db/request-owner');
    const spy = vi.spyOn(dbReadIpRateLimiter, 'checkAsync').mockRejectedValue(
      new Error('private backend detail'),
    );

    const response = await withRequestOwner(
      new Request('https://kavora.test/api/threads', {
        headers: { 'x-real-ip': '203.0.113.121' },
      }),
      async () => Response.json({ shouldNotReach: true }),
      { operation: 'read' },
    );

    expect(spy).toHaveBeenCalledOnce();
    expect(response.status).toBe(503);
    const body = await response.text();
    expect(body).toContain(RATE_LIMIT_BACKEND_UNAVAILABLE_CODE);
    expect(body).not.toContain('private backend detail');
  });

  it('keeps a normal owner-scoped read working after an isolated limiter failure', async () => {
    const response = await getThreads(
      new Request('https://kavora.test/api/threads', {
        headers: { 'x-real-ip': '203.0.113.123' },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});

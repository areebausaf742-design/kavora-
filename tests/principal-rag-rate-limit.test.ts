// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

const rateMocks = vi.hoisted(() => ({ check: vi.fn() }));
vi.mock('@/lib/ai/rate-limit', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/ai/rate-limit')>();
  return { ...original, checkRateLimitAsync: rateMocks.check };
});

import { POST as ragQuery } from '@/app/api/rag/query/route';
import { RATE_LIMIT_BACKEND_UNAVAILABLE_CODE } from '@/lib/ai/rate-limit';

function request(body: string): Request {
  return new Request('https://kavora.test/api/rag/query', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.124' },
    body,
  });
}

afterEach(() => {
  rateMocks.check.mockReset();
  vi.unstubAllEnvs();
});

describe('RAG route failure boundaries', () => {
  it('maps a fail-closed rate backend result to 503 without touching persistence', async () => {
    vi.stubEnv('KAVORA_OWNER_SECRET', 'principal-rag-owner-secret');
    rateMocks.check.mockResolvedValue({
      allowed: false,
      limit: 30,
      remaining: 0,
      resetAt: Date.now() + 30_000,
      retryAfterMs: 30_000,
      backendUnavailable: true,
    });
    const response = await ragQuery(request('{"query":"never read"}'));
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toMatchObject({
      error: { code: RATE_LIMIT_BACKEND_UNAVAILABLE_CODE },
    });
  });

  it('marks malformed JSON errors and owner-configuration errors no-store', async () => {
    rateMocks.check.mockResolvedValue({
      allowed: true,
      limit: 30,
      remaining: 29,
      resetAt: Date.now() + 30_000,
      retryAfterMs: 0,
    });
    vi.stubEnv('KAVORA_OWNER_SECRET', 'principal-rag-owner-secret');
    vi.stubEnv('KAVORA_MEMORY_SERVER_SYNC', 'on');
    const malformed = await ragQuery(request('{malformed'));
    expect(malformed.status).toBe(400);
    expect(malformed.headers.get('cache-control')).toBe('no-store');

    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('KAVORA_OWNER_SECRET', '');
    const unconfigured = await ragQuery(request('{"query":"test"}'));
    expect(unconfigured.status).toBe(503);
    expect(unconfigured.headers.get('cache-control')).toBe('no-store');
    await expect(unconfigured.json()).resolves.toMatchObject({
      error: { code: 'OWNER_IDENTITY_UNAVAILABLE' },
    });
  });
});

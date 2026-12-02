// @vitest-environment node
/**
 * Deployment misconfiguration must be reported honestly.
 *
 * Root cause this pins: in production without `KAVORA_OWNER_SECRET`,
 * `getOwner()` throws by design (fail closed), but `withRequestOwner` wrapped
 * that in the generic `toErrorResponse`, so every owner-scoped route answered
 * `500 INTERNAL_ERROR — The server could not complete the request.` Operators
 * saw an unexplained outage and users saw a dead end, when the real condition
 * is a missing setting that resolves to a 503.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  OWNER_IDENTITY_UNAVAILABLE_CODE,
  ownerIdentityUnavailableResponse,
  withRequestOwner,
} from '@/server/db/request-owner';
import { POST as postThreads } from '@/app/api/threads/route';
import { resetDbRateLimiters } from '@/server/db/request-owner';

afterEach(() => {
  vi.unstubAllEnvs();
  resetDbRateLimiters();
});

describe('owner identity misconfiguration', () => {
  it('answers 503 with a specific code instead of a generic 500', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('KAVORA_OWNER_SECRET', '');
    vi.stubEnv('KAVORA_ALLOW_NO_ORIGIN', 'true');

    const response = await withRequestOwner(
      new Request('https://kavora.example.com/api/threads', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.30', origin: 'https://kavora.example.com' },
        body: JSON.stringify({ title: 'Smoke' }),
      }),
      async () => Response.json({ ok: true }),
      { operation: 'write' },
    );

    expect(response.status).toBe(503);
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe(OWNER_IDENTITY_UNAVAILABLE_CODE);
    // The setting's existence may be named; its value never is.
    expect(body.error.message).not.toMatch(/kavora-dev-owner-secret/i);
  });

  it('does not create any owner data when identity cannot be signed', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('KAVORA_OWNER_SECRET', '');
    vi.stubEnv('KAVORA_ALLOW_NO_ORIGIN', 'true');
    let handlerCalls = 0;
    const response = await withRequestOwner(
      new Request('https://kavora.example.com/api/threads', {
        method: 'POST',
        headers: { 'x-real-ip': '203.0.113.31', origin: 'https://kavora.example.com' },
        body: '{}',
      }),
      async () => {
        handlerCalls += 1;
        return Response.json({ ok: true });
      },
      { operation: 'write' },
    );
    expect(response.status).toBe(503);
    expect(handlerCalls).toBe(0);
  });

  it('exposes the same contract at the route level', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('KAVORA_OWNER_SECRET', '');
    vi.stubEnv('KAVORA_ALLOW_NO_ORIGIN', 'true');
    const response = await postThreads(
      new Request('https://kavora.example.com/api/threads', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.32', origin: 'https://kavora.example.com' },
        body: JSON.stringify({ title: 'Smoke' }),
      }),
    );
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'OWNER_IDENTITY_UNAVAILABLE' },
    });
  });

  it('keeps the response shape stable and uncacheable', async () => {
    const response = ownerIdentityUnavailableResponse();
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});

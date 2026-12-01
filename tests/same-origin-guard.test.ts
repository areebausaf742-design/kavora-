// @vitest-environment node
/**
 * Cross-site request guard.
 *
 * Before this change any page could POST to /api/chat, /api/research,
 * /api/tools or the owner-scoped write routes from the user's browser and spend
 * the deployment's server-side provider quota (or mutate that workspace's
 * threads) without ever seeing a credential. `Origin` is always present on a
 * cross-origin POST, so a mismatch is a definitive signal.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TRUSTED_ORIGINS_ENV_VAR,
  crossOriginRejectionResponse,
  isSameOriginRequest,
} from '@/lib/same-origin';
import { POST as postChat } from '@/app/api/chat/route';
import { POST as postTools, resetToolsGuards } from '@/app/api/tools/route';
import { resetRateLimitStore } from '@/lib/ai/rate-limit';

const SITE = 'https://kavora.example.com';

function request(origin?: string, url = `${SITE}/api/chat`): Request {
  return new Request(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-real-ip': '203.0.113.20',
      ...(origin ? { origin } : {}),
    },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'Hello there' }] }),
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  resetRateLimitStore();
  resetToolsGuards();
});

describe('isSameOriginRequest', () => {
  it('allows a request with no Origin header', () => {
    expect(isSameOriginRequest(request(), { env: {} })).toBe(true);
  });

  it('allows the request’s own origin', () => {
    expect(isSameOriginRequest(request(SITE), { env: {} })).toBe(true);
  });

  it('rejects another site', () => {
    expect(isSameOriginRequest(request('https://evil.example'), { env: {} })).toBe(false);
  });

  it('rejects a look-alike origin', () => {
    expect(isSameOriginRequest(request('https://kavora.example.com.evil.test'), { env: {} })).toBe(
      false,
    );
    expect(isSameOriginRequest(request('http://kavora.example.com'), { env: {} })).toBe(false);
  });

  it('accepts an explicitly trusted extra origin', () => {
    const env = { [TRUSTED_ORIGINS_ENV_VAR]: 'https://custom.example.com/' };
    expect(isSameOriginRequest(request('https://custom.example.com'), { env })).toBe(true);
    expect(isSameOriginRequest(request('https://other.example.com'), { env })).toBe(false);
  });

  it('ignores an empty or malformed trusted-origin list', () => {
    expect(isSameOriginRequest(request('https://evil.example'), { env: { [TRUSTED_ORIGINS_ENV_VAR]: ' , ' } })).toBe(
      false,
    );
  });
});

describe('cross-origin response', () => {
  it('is a 403 that names no infrastructure', async () => {
    const response = crossOriginRejectionResponse();
    expect(response.status).toBe(403);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe('CROSS_ORIGIN_REJECTED');
  });
});

describe('route enforcement', () => {
  it('chat rejects a cross-site POST with 403 before generating anything', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const response = await postChat(request('https://evil.example'));
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'CROSS_ORIGIN_REJECTED' },
    });
    // No upstream provider call was attempted.
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('chat still accepts a same-origin POST', async () => {
    const response = await postChat(request(SITE));
    expect(response.status).toBe(200);
    await response.body?.cancel();
  });

  it('tools rejects a cross-site POST with 403', async () => {
    const response = await postTools(
      new Request(`${SITE}/api/tools`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-real-ip': '203.0.113.20',
          origin: 'https://evil.example',
        },
        body: JSON.stringify({ tool: 'time_now', input: {} }),
      }),
    );
    expect(response.status).toBe(403);
  });
});

// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetRateLimitStore } from '@/lib/ai/rate-limit';

const user = { id: '11111111-1111-4111-8111-111111111111', email: 'settings@example.test' };
vi.mock('@/server/supabase/user', () => ({ getAuthedUser: vi.fn(async () => user) }));
import { PATCH } from '@/app/api/settings/route';

function request(patch: unknown, expectedVersion?: number): Request {
  const headers = new Headers({
    authorization: 'Bearer user-token',
    'content-type': 'application/json',
  });
  if (expectedVersion !== undefined) headers.set('if-match', `"${expectedVersion}"`);
  return new Request('https://settings.test/api/settings', {
    method: 'PATCH', headers, body: JSON.stringify(patch),
  });
}

beforeEach(() => {
  resetRateLimitStore();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://settings.test');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-key');
  vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetRateLimitStore();
});

describe('settings optimistic concurrency', () => {
  it('rejects a stale If-Match version before issuing a write', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json([{
      data: { appearance: { theme: 'dark' } }, version: 5, updated_at: '2026-12-03T00:00:00Z',
    }]));
    vi.stubGlobal('fetch', fetchMock);

    const response = await PATCH(request({ appearance: { theme: 'light' } }, 4));
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'VERSION_CONFLICT', currentVersion: 5 } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('uses a conditional UPDATE and maps a zero-row result to 409', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      if (!init?.method) return Response.json([{ data: {}, version: 4, updated_at: null }]);
      expect(init.method).toBe('PATCH');
      expect(String(input)).toContain('version=eq.4');
      expect(JSON.parse(String(init.body))).toMatchObject({ version: 5 });
      return Response.json([]);
    });
    vi.stubGlobal('fetch', fetchMock);

    const response = await PATCH(request({ chat: { defaultExtendedThinking: false } }));
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'VERSION_CONFLICT' } });
  });

  it('does not upsert over a concurrent first write', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      if (!init?.method) return Response.json([]);
      expect(init?.method).toBe('POST');
      expect(new Headers(init?.headers).get('prefer')).toContain('resolution=ignore-duplicates');
      return Response.json({ code: '23505' }, { status: 409 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const response = await PATCH(request({ chat: { defaultExtendedThinking: false } }));
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'VERSION_CONFLICT' } });
  });
});

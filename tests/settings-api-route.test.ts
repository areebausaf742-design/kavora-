// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetRateLimitStore } from '@/lib/ai/rate-limit';

/**
 * Settings API persistence contract:
 * - every saved row belongs to the verified user through both supported owner keys;
 * - the current and compatibility JSON columns stay in sync;
 * - malformed/unauthenticated/rate-limited requests fail before persistence;
 * - Supabase failures return a safe 503 and emit credential-free diagnostics.
 */
const { getAuthedUserMock } = vi.hoisted(() => ({
  getAuthedUserMock: vi.fn(),
}));
vi.mock('@/server/supabase/user', () => ({ getAuthedUser: getAuthedUserMock }));

import { GET, PATCH } from '@/app/api/settings/route';

const UPDATED_AT = '2026-12-08T12:00:00.000Z';
let userId = '';
let nextUserNumber = 0;

function makeUserId(): string {
  nextUserNumber += 1;
  return `00000000-0000-4000-8000-${String(nextUserNumber).padStart(12, '0')}`;
}

function getRequest(): Request {
  return new Request('https://settings.test/api/settings', {
    headers: { authorization: 'Bearer verified-user-token' },
  });
}

function patchRequest(body: string, headers: Record<string, string> = {}): Request {
  return new Request('https://settings.test/api/settings', {
    method: 'PATCH',
    headers: {
      authorization: 'Bearer verified-user-token',
      'content-type': 'application/json',
      ...headers,
    },
    body,
  });
}

beforeEach(() => {
  userId = makeUserId();
  getAuthedUserMock.mockReset();
  getAuthedUserMock.mockResolvedValue({ id: userId, email: null, userMetadata: {} });
  resetRateLimitStore();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://settings.test');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-key-for-tests');
  vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('/api/settings persistence', () => {
  it('inserts settings with both authenticated owner keys and synchronized JSON columns', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) =>
      init?.method === 'POST' ? Response.json([{ updated_at: UPDATED_AT }]) : Response.json([]),
    );
    vi.stubGlobal('fetch', fetchMock);

    const response = await PATCH(patchRequest(JSON.stringify({ appearance: { theme: 'dark' } })));

    expect(response.status).toBe(200);
    const insert = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(insert).toBeDefined();
    const rows = JSON.parse(String(insert?.[1]?.body)) as Array<Record<string, unknown>>;
    expect(rows[0]).toMatchObject({
      user_id: userId,
      owner_id: userId,
      data: { appearance: { theme: 'dark' } },
      settings: { appearance: { theme: 'dark' } },
      version: 2,
    });
  });

  it('updates only the authenticated user row and keeps the owner and settings aliases current', async () => {
    const existingSettings = {
      appearance: { theme: 'light', textSize: 'default' },
      chat: {
        responseStyle: 'balanced',
        defaultExtendedThinking: false,
        webSearchDefault: false,
        deepResearchDefault: false,
        systemInstructions: 'Keep my existing settings.',
      },
    };
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      if (!init?.method) {
        expect(String(input)).toContain(`user_id=eq.${userId}`);
        // A legacy owner-keyed row may have the useful value in `settings`
        // while `data` still holds its original empty default.
        return Response.json([
          { data: {}, settings: existingSettings, version: 7, updated_at: UPDATED_AT },
        ]);
      }
      expect(init.method).toBe('PATCH');
      return Response.json([{ updated_at: UPDATED_AT }]);
    });
    vi.stubGlobal('fetch', fetchMock);

    const response = await PATCH(
      patchRequest(JSON.stringify({ appearance: { theme: 'dark' } }), { 'if-match': '"7"' }),
    );

    expect(response.status).toBe(200);
    const read = fetchMock.mock.calls.find(([, init]) => !init?.method);
    expect(new Headers(read?.[1]?.headers).get('authorization')).toBe('Bearer verified-user-token');
    const update = fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH');
    expect(String(update?.[0])).toContain(`user_id=eq.${userId}`);
    expect(String(update?.[0])).toContain('version=eq.7');
    expect(JSON.parse(String(update?.[1]?.body))).toMatchObject({
      owner_id: userId,
      data: {
        appearance: { theme: 'dark' },
        chat: { systemInstructions: 'Keep my existing settings.' },
      },
      settings: {
        appearance: { theme: 'dark' },
        chat: { systemInstructions: 'Keep my existing settings.' },
      },
      version: 8,
    });
  });

  it('rejects malformed JSON without calling Supabase', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);

    const response = await PATCH(patchRequest('{'));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects requests without a verified user before calling Supabase', async () => {
    getAuthedUserMock.mockResolvedValue(null);
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);

    const response = await PATCH(patchRequest(JSON.stringify({ appearance: { theme: 'dark' } })));

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: 'UNAUTHORIZED' } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rate limits an authenticated account after 30 reads in a minute', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json([]));
    vi.stubGlobal('fetch', fetchMock);

    let response: Response | undefined;
    for (let index = 0; index < 31; index += 1) {
      response = await GET(getRequest());
    }

    expect(response?.status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(30);
  });

  it('returns a safe failure and logs sanitized Supabase diagnostics when a write is rejected', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      if (!init?.method) return Response.json([]);
      return Response.json(
        {
          code: '42501',
          message: 'new row violates row-level security policy for table "user_settings"',
          details: 'must not be logged',
        },
        { status: 403 },
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const response = await PATCH(patchRequest(JSON.stringify({ appearance: { theme: 'dark' } })));

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: 'STORAGE_UNAVAILABLE' } });
    expect(consoleError).toHaveBeenCalledWith('[settings] Supabase settings request rejected', {
      operation: 'insert',
      status: 403,
      code: '42501',
      reason: 'row_level_security',
    });
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain('must not be logged');
  });
});

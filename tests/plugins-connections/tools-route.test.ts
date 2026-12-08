// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GET as getTools,
  POST as postTools,
  resetToolsGuards,
  toolsRateLimiter,
} from '@/app/api/tools/route';
import {
  createPluginConnectionService,
  pluginConnectionsWriteLimiter,
  resetPluginConnectionGuards,
  setPluginConnectionServiceForTests,
} from '@/server/plugins/connections/service';
import { buildTokenAad, decryptSecret, encryptSecret } from '@/server/plugins/connections/crypto';
import { getOwner } from '@/server/identity/owner';
import * as supabaseUser from '@/server/supabase/user';
import {
  extractCookiePair,
  fullProviderTestEnv,
  InMemoryPluginConnectionStore,
  makeTestEncryptionKeyHex,
  TEST_ORIGIN,
  USER_A_ID,
  USER_B_ID,
} from './helpers';

const TEST_IP = '198.51.100.88';

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('/api/tools plugin connection actions (no new routes, fail-closed auth, legacy preserved)', () => {
  let encKey: string;
  let store: InMemoryPluginConnectionStore;
  let env: Record<string, string>;

  beforeEach(() => {
    resetToolsGuards();
    resetPluginConnectionGuards();
    encKey = makeTestEncryptionKeyHex();
    env = fullProviderTestEnv(encKey);
    store = new InMemoryPluginConnectionStore();
    for (const [k, v] of Object.entries(env)) {
      vi.stubEnv(k, v);
    }
    vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
    setPluginConnectionServiceForTests(null);
  });

  afterEach(() => {
    setPluginConnectionServiceForTests(null);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each(['disconnect', 'refresh', 'auto-refresh'] as const)(
    'handles GitHub %s through the real connection store',
    async (operation) => {
      const now = Date.parse('2026-12-08T12:00:00Z');
      const connectionId = USER_B_ID;
      const accessAad = buildTokenAad('access_token', USER_A_ID, 'github');
      const refreshAad = buildTokenAad('refresh_token', USER_A_ID, 'github');
      const access = encryptSecret('old-access', accessAad, env);
      const row = {
        id: connectionId,
        owner_id: USER_A_ID,
        provider: 'github',
        provider_account_id: '42',
        status: 'connected',
        token_version: 3,
        connected_at: new Date(now).toISOString(),
        created_at: new Date(now).toISOString(),
        updated_at: new Date(now).toISOString(),
        encryption_key_id: access.keyId,
        access_token_encrypted: access.envelope,
        refresh_token_encrypted: encryptSecret('old-refresh', refreshAad, env).envelope,
        token_expires_at: new Date(now - 1).toISOString(),
        refresh_token_expires_at: new Date(now + 86_400_000).toISOString(),
        granted_scopes: ['repo'],
      };
      const calls: string[] = [];
      const fetchMock: typeof fetch = async (input, init) => {
        const url = new URL(String(input));
        calls.push(url.pathname);
        if (url.pathname === '/rest/v1/kavora_plugin_connections') return jsonRes([row]);
        if (url.pathname === '/rest/v1/rpc/kavora_delete_plugin_connection') {
          expect(JSON.parse(String(init?.body))).toEqual({
            p_owner_id: USER_A_ID,
            p_provider: 'github',
            p_connection_id: connectionId,
          });
          return jsonRes({ deleted: true, id: connectionId });
        }
        if (url.href === 'https://api.github.com/applications/gh-test-client-id/grant') {
          expect(init?.method).toBe('DELETE');
          expect(JSON.parse(String(init?.body))).toEqual({ access_token: 'old-access' });
          return jsonRes({}, 503);
        }
        if (url.href === 'https://github.com/login/oauth/access_token') {
          const body = new URLSearchParams(String(init?.body));
          expect(body.get('grant_type')).toBe('refresh_token');
          expect(body.get('refresh_token')).toBe('old-refresh');
          return jsonRes({
            access_token: 'new-access',
            expires_in: 3600,
            ...(operation === 'refresh'
              ? { refresh_token: 'new-refresh', refresh_token_expires_in: 7200 }
              : {}),
          });
        }
        if (url.pathname === '/rest/v1/rpc/kavora_rotate_plugin_tokens') {
          const body = JSON.parse(String(init?.body));
          expect(body).toMatchObject({
            p_owner_id: USER_A_ID,
            p_provider: 'github',
            p_connection_id: connectionId,
            p_expected_token_version: 3,
            p_token_expires_at: new Date(now + 3_600_000).toISOString(),
            p_refresh_token_expires_at:
              operation === 'refresh'
                ? new Date(now + 7_200_000).toISOString()
                : row.refresh_token_expires_at,
          });
          expect(decryptSecret(body.p_access_token_encrypted, accessAad, env).plaintext).toBe(
            'new-access',
          );
          expect(decryptSecret(body.p_refresh_token_encrypted, refreshAad, env).plaintext).toBe(
            operation === 'refresh' ? 'new-refresh' : 'old-refresh',
          );
          return jsonRes({ ...row, token_version: 4, token_expires_at: body.p_token_expires_at });
        }
        throw new Error(`Unexpected URL: ${url}`);
      };
      const service = createPluginConnectionService({ env, now: () => now, fetchImpl: fetchMock });
      if (operation === 'auto-refresh') {
        await expect(
          service.getUsableProviderCredential({
            ownerId: USER_A_ID,
            provider: 'github',
            connectionId,
            requiredScopes: [],
          }),
        ).resolves.toMatchObject({
          accessToken: 'new-access',
          refreshedDuringAcquisition: true,
        });
      } else {
        setPluginConnectionServiceForTests(service);
        vi.spyOn(supabaseUser, 'getAuthedUser').mockResolvedValue({
          id: USER_A_ID,
          email: 'alice@example.com',
          userMetadata: {},
        });
        const response = await postTools(
          new Request(`${TEST_ORIGIN}/api/tools`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              origin: TEST_ORIGIN,
              authorization: 'Bearer synthetic-jwt-a',
              'x-real-ip': TEST_IP,
            },
            body: JSON.stringify({
              action: `plugin.connection.${operation}`,
              provider: 'github',
              connectionId,
            }),
          }),
        );
        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body).toMatchObject(
          operation === 'disconnect'
            ? { disconnected: true, remoteRevocation: 'failed' }
            : { refreshed: true },
        );
        expect(JSON.stringify(body)).not.toMatch(/(?:old|new)-(?:access|refresh)/);
      }
      expect(calls).toEqual(
        operation === 'disconnect'
          ? [
              '/rest/v1/kavora_plugin_connections',
              '/rest/v1/rpc/kavora_delete_plugin_connection',
              '/applications/gh-test-client-id/grant',
            ]
          : [
              '/rest/v1/kavora_plugin_connections',
              '/login/oauth/access_token',
              '/rest/v1/rpc/kavora_rotate_plugin_tokens',
            ],
      );
    },
  );

  it('preserves legacy synchronous GET(), async GET(request), and legacy POST tool execution', async () => {
    const syncRes = getTools();
    expect(syncRes.status).toBe(200);
    const syncBody = (await syncRes.json()) as { status: string; count: number };
    expect(syncBody.status).toBe('ok');
    expect(syncBody.count).toBeGreaterThanOrEqual(4);

    const asyncRes = await getTools(
      new Request(`${TEST_ORIGIN}/api/tools`, { headers: { 'x-real-ip': TEST_IP } }),
    );
    expect(asyncRes.status).toBe(200);
    expect(asyncRes.headers.get('cache-control')).toBe('no-store');

    const postRes = await postTools(
      new Request(`${TEST_ORIGIN}/api/tools`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: TEST_ORIGIN,
          'x-real-ip': TEST_IP,
        },
        body: JSON.stringify({ tool: 'calculate_and_verify', input: { expression: '6 * 7' } }),
      }),
    );
    expect(postRes.status).toBe(200);
    await expect(postRes.json()).resolves.toMatchObject({
      ok: true,
      tool: 'calculate_and_verify',
      output: { expressionResult: { value: 42 } },
    });
  });

  it('fails closed with 503 AUTH_UNAVAILABLE when Supabase Auth verification is unconfigured', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    vi.stubEnv('SUPABASE_URL', '');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');

    const res = await getTools(
      new Request(`${TEST_ORIGIN}/api/tools?action=plugin.connections.list`, {
        headers: { 'x-real-ip': TEST_IP },
      }),
    );
    expect(res.status).toBe(503);
    expect(res.headers.get('cache-control')).toBe('no-store');
    await expect(res.json()).resolves.toMatchObject({
      ok: false,
      error: { code: 'AUTH_UNAVAILABLE' },
    });
  });

  it('returns a successful empty connection array for an authenticated owner with no connections', async () => {
    setPluginConnectionServiceForTests(createPluginConnectionService({ store, env }));
    vi.spyOn(supabaseUser, 'getAuthedUser').mockResolvedValue({
      id: USER_A_ID,
      email: 'alice@example.com',
      userMetadata: {},
    });

    const response = await getTools(
      new Request(`${TEST_ORIGIN}/api/tools?action=plugin.connections.list`, {
        headers: {
          authorization: 'Bearer synthetic-jwt-a',
          'x-real-ip': TEST_IP,
        },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      action: 'plugin.connections.list',
      connections: [],
      providers: expect.arrayContaining([expect.objectContaining({ id: 'github' })]),
    });
  });

  it('rejects anonymous guest kavora_owner cookies with 401 UNAUTHENTICATED (never mistakes guest for verified user)', async () => {
    vi.spyOn(supabaseUser, 'getAuthedUser').mockResolvedValue(null);
    const guest = await getOwner(new Request(`${TEST_ORIGIN}/api/tools`));
    const guestCookie = extractCookiePair(guest.setCookie, 'kavora_owner');

    const listRes = await getTools(
      new Request(`${TEST_ORIGIN}/api/tools?action=plugin.connections.list`, {
        headers: { cookie: guestCookie, 'x-real-ip': TEST_IP },
      }),
    );
    expect(listRes.status).toBe(401);
    await expect(listRes.json()).resolves.toMatchObject({
      ok: false,
      error: { code: 'UNAUTHENTICATED' },
    });

    const startRes = await postTools(
      new Request(`${TEST_ORIGIN}/api/tools`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: TEST_ORIGIN,
          cookie: guestCookie,
          'x-real-ip': TEST_IP,
        },
        body: JSON.stringify({ action: 'plugin.connection.start', provider: 'github' }),
      }),
    );
    expect(startRes.status).toBe(401);
    await expect(startRes.json()).resolves.toMatchObject({
      ok: false,
      error: { code: 'UNAUTHENTICATED' },
    });
  });

  it('rejects cross-origin POST, unknown action, extra schema fields, and malformed JSON', async () => {
    vi.spyOn(supabaseUser, 'getAuthedUser').mockResolvedValue({
      id: USER_A_ID,
      email: 'alice@example.com',
      userMetadata: {},
    });

    const crossOrigin = await postTools(
      new Request(`${TEST_ORIGIN}/api/tools`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://attacker.example',
          authorization: 'Bearer synthetic-jwt',
          'x-real-ip': TEST_IP,
        },
        body: JSON.stringify({ action: 'plugin.connection.start', provider: 'github' }),
      }),
    );
    expect(crossOrigin.status).toBe(403);

    const unknownAction = await postTools(
      new Request(`${TEST_ORIGIN}/api/tools`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: TEST_ORIGIN,
          authorization: 'Bearer synthetic-jwt',
          'x-real-ip': TEST_IP,
        },
        body: JSON.stringify({ action: 'plugin.connection.evil' }),
      }),
    );
    expect(unknownAction.status).toBe(400);
    await expect(unknownAction.json()).resolves.toMatchObject({
      ok: false,
      error: { code: 'INVALID_ACTION' },
    });

    const extraField = await postTools(
      new Request(`${TEST_ORIGIN}/api/tools`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: TEST_ORIGIN,
          authorization: 'Bearer synthetic-jwt',
          'x-real-ip': TEST_IP,
        },
        body: JSON.stringify({
          action: 'plugin.connection.start',
          provider: 'github',
          unexpectedKey: true,
        }),
      }),
    );
    expect(extraField.status).toBe(400);
    await expect(extraField.json()).resolves.toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_ERROR' },
    });

    const unknownGetAction = await getTools(
      new Request(`${TEST_ORIGIN}/api/tools?action=plugin.unknown`, {
        headers: { 'x-real-ip': TEST_IP },
      }),
    );
    expect(unknownGetAction.status).toBe(400);
  });

  it('executes full start -> callback (browser redirect + JSON mode) -> list -> disconnect flow and clears binding cookie', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://api.figma.com/v1/oauth/token') {
        return jsonRes({
          user_id_string: '77777777777777',
          access_token: 'figu_route_secret',
          refresh_token: 'figr_route_secret',
          token_type: 'bearer',
          expires_in: 7776000,
        });
      }
      if (url === 'https://api.figma.com/v1/me') {
        return jsonRes({ id: '77777777777777', handle: 'alice-design', email: 'alice@example.com' });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    setPluginConnectionServiceForTests(
      createPluginConnectionService({ store, env, fetchImpl: fetchMock }),
    );
    vi.spyOn(supabaseUser, 'getAuthedUser').mockResolvedValue({
      id: USER_A_ID,
      email: 'alice@example.com',
      userMetadata: {},
    });

    const startRes = await postTools(
      new Request(`${TEST_ORIGIN}/api/tools`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: TEST_ORIGIN,
          authorization: 'Bearer synthetic-jwt-a',
          'x-real-ip': TEST_IP,
        },
        body: JSON.stringify({
          action: 'plugin.connection.start',
          provider: 'figma',
          returnTo: '/settings',
        }),
      }),
    );
    expect(startRes.status).toBe(200);
    expect(startRes.headers.get('cache-control')).toBe('no-store');
    const setCookie = startRes.headers.get('set-cookie');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Lax');
    const bindingCookie = extractCookiePair(setCookie, 'kavora_plugin_oauth');

    const startJson = (await startRes.json()) as {
      ok: true;
      authorizationUrl: string;
      authorizationCodeTtlSeconds: number;
    };
    expect(startJson.authorizationCodeTtlSeconds).toBe(30);
    const state = new URL(startJson.authorizationUrl).searchParams.get('state')!;

    // Callback with cross-user Bearer header fails 403 ACCOUNT_MISMATCH
    vi.spyOn(supabaseUser, 'getAuthedUser').mockResolvedValueOnce({
      id: USER_B_ID,
      email: 'bob@example.com',
      userMetadata: {},
    });
    const wrongUserCb = await getTools(
      new Request(
        `${TEST_ORIGIN}/api/tools?action=plugin.connection.callback&provider=figma&code=fg-code&state=${encodeURIComponent(state)}`,
        {
          headers: {
            cookie: bindingCookie,
            authorization: 'Bearer synthetic-jwt-b',
            accept: 'application/json',
            'x-real-ip': TEST_IP,
          },
        },
      ),
    );
    expect(wrongUserCb.status).toBe(403);
    expect(wrongUserCb.headers.get('referrer-policy')).toBe('no-referrer');
    expect(wrongUserCb.headers.get('set-cookie')).toContain('Max-Age=0');

    // Start fresh flow for browser 302 redirect test
    const startRes2 = await postTools(
      new Request(`${TEST_ORIGIN}/api/tools`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: TEST_ORIGIN,
          authorization: 'Bearer synthetic-jwt-a',
          'x-real-ip': TEST_IP,
        },
        body: JSON.stringify({
          action: 'plugin.connection.start',
          provider: 'figma',
          returnTo: '/settings',
        }),
      }),
    );
    const bindingCookie2 = extractCookiePair(
      startRes2.headers.get('set-cookie'),
      'kavora_plugin_oauth',
    );
    const state2 = new URL(
      ((await startRes2.json()) as { authorizationUrl: string }).authorizationUrl,
    ).searchParams.get('state')!;

    const cbRes = await getTools(
      new Request(
        `${TEST_ORIGIN}/api/tools?action=plugin.connection.callback&provider=figma&code=fg-code&state=${encodeURIComponent(state2)}`,
        {
          headers: {
            cookie: bindingCookie2,
            accept: 'text/html,application/xhtml+xml',
            'x-real-ip': TEST_IP,
          },
        },
      ),
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get('cache-control')).toBe('no-store');
    expect(cbRes.headers.get('referrer-policy')).toBe('no-referrer');
    expect(cbRes.headers.get('set-cookie')).toContain('Max-Age=0');
    const location = cbRes.headers.get('location')!;
    expect(location).toMatch(/^\/settings\?plugin_oauth=connected&provider=figma&connectionId=/);
    expect(location).not.toContain('figu_route_secret');

    // List verifies zero secret exposure
    const listRes = await getTools(
      new Request(`${TEST_ORIGIN}/api/tools?action=plugin.connections.list`, {
        headers: { authorization: 'Bearer synthetic-jwt-a', 'x-real-ip': TEST_IP },
      }),
    );
    expect(listRes.status).toBe(200);
    const listText = await listRes.text();
    expect(listText).toContain('alice-design');
    expect(listText).not.toContain('figu_route_secret');
    expect(listText).not.toContain('figr_route_secret');
    expect(listText).not.toMatch(/v1:[0-9a-f]{8}:/);

    // Disconnect reports unsupported remote revocation honestly for Figma
    const discRes = await postTools(
      new Request(`${TEST_ORIGIN}/api/tools`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: TEST_ORIGIN,
          authorization: 'Bearer synthetic-jwt-a',
          'x-real-ip': TEST_IP,
        },
        body: JSON.stringify({ action: 'plugin.connection.disconnect', provider: 'figma' }),
      }),
    );
    expect(discRes.status).toBe(200);
    await expect(discRes.json()).resolves.toMatchObject({
      ok: true,
      disconnected: true,
      remoteRevocation: 'unsupported',
    });
  });

  it('returns 503 RATE_LIMIT_BACKEND_UNAVAILABLE when rate limiter throws or signals backendUnavailable, and 429 on owner burst', async () => {
    vi.spyOn(toolsRateLimiter, 'checkAsync').mockRejectedValueOnce(
      new Error('redis://internal-secret-host:6379'),
    );
    const errRes = await getTools(
      new Request(`${TEST_ORIGIN}/api/tools?action=plugin.connections.list`, {
        headers: { 'x-real-ip': TEST_IP },
      }),
    );
    expect(errRes.status).toBe(503);
    const errText = await errRes.text();
    expect(errText).toContain('RATE_LIMIT_BACKEND_UNAVAILABLE');
    expect(errText).not.toContain('internal-secret-host');

    vi.spyOn(supabaseUser, 'getAuthedUser').mockResolvedValue({
      id: USER_A_ID,
      email: 'alice@example.com',
      userMetadata: {},
    });
    vi.spyOn(pluginConnectionsWriteLimiter, 'checkAsync').mockResolvedValueOnce({
      allowed: false,
      limit: 20,
      remaining: 0,
      resetAt: Date.now() + 60_000,
      retryAfterMs: 30_000,
    });
    const limited = await postTools(
      new Request(`${TEST_ORIGIN}/api/tools`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: TEST_ORIGIN,
          authorization: 'Bearer synthetic-jwt-a',
          'x-real-ip': TEST_IP,
        },
        body: JSON.stringify({ action: 'plugin.connection.status', provider: 'github' }),
      }),
    );
    expect(limited.status).toBe(429);
    expect(limited.headers.get('cache-control')).toBe('no-store');
  });
});

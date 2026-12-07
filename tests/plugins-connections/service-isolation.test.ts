// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createPluginConnectionService } from '@/server/plugins/connections/service';
import {
  fullProviderTestEnv,
  InMemoryPluginConnectionStore,
  makeTestEncryptionKeyHex,
  TEST_ORIGIN,
  USER_A_ID,
  USER_B_ID,
} from './helpers';

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeStartRequest(url = `${TEST_ORIGIN}/api/tools`): Request {
  return new Request(url, {
    method: 'POST',
    headers: { origin: TEST_ORIGIN, 'content-type': 'application/json' },
  });
}

function assertNoSecretLeakage(value: unknown, secrets: string[]): void {
  const serialized = JSON.stringify(value);
  expect(serialized).not.toMatch(/v1:[0-9a-f]{8}:/);
  expect(serialized).not.toContain('accessTokenEncrypted');
  expect(serialized).not.toContain('refreshTokenEncrypted');
  expect(serialized).not.toContain('codeVerifier');
  expect(serialized).not.toContain('browserBinding');
  for (const s of secrets) {
    expect(serialized).not.toContain(s);
  }
}

describe('PluginConnectionService security, OAuth state integrity, token lifecycle, and cross-user isolation', () => {
  it('completes a valid OAuth PKCE flow, encrypts tokens at rest, and never returns plaintext or ciphertext to clients', async () => {
    const encKey = makeTestEncryptionKeyHex();
    const env = fullProviderTestEnv(encKey);
    const store = new InMemoryPluginConnectionStore();
    const tokenCanary = 'ghu_user_a_secret_access_token_xyz';
    const refreshCanary = 'ghr_user_a_secret_refresh_token_xyz';

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://github.com/login/oauth/access_token') {
        return jsonRes({
          access_token: tokenCanary,
          refresh_token: refreshCanary,
          token_type: 'bearer',
          expires_in: 28800,
          scope: 'offline_access',
        });
      }
      if (url === 'https://api.github.com/user') {
        return jsonRes({ id: 1001, login: 'alice', email: 'alice@example.com' });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const service = createPluginConnectionService({ store, env, fetchImpl: fetchMock });

    const started = await service.startConnection(
      USER_A_ID,
      { action: 'plugin.connection.start', provider: 'github', returnTo: '/settings' },
      makeStartRequest(),
    );
    assertNoSecretLeakage(started.payload, [encKey, env.KAVORA_PLUGIN_GITHUB_CLIENT_SECRET!]);

    const authUrl = new URL(started.payload.authorizationUrl);
    const state = authUrl.searchParams.get('state')!;
    expect(state).toBeTruthy();

    // Ensure DB holds only hashed state and encrypted verifier (never raw state)
    expect(store.oauthStates.has(state)).toBe(false);
    const storedState = [...store.oauthStates.values()][0]!;
    expect(storedState.codeVerifierEncrypted).toMatch(/^v1:[0-9a-f]{8}:/);

    const callbackReq = new Request(
      `${TEST_ORIGIN}/api/tools?action=plugin.connection.callback&provider=github&code=valid-code&state=${encodeURIComponent(state)}`,
      { headers: { cookie: `kavora_plugin_oauth=${started.browserBindingToken}` } },
    );
    const callbackResult = await service.handleCallback(callbackReq, { authenticatedUserId: USER_A_ID });
    expect(callbackResult.provider).toBe('github');
    expect(callbackResult.returnTo).toBe('/settings');
    expect(callbackResult.connection.status).toBe('connected');
    expect(callbackResult.connection.account.label).toBe('alice');

    // Stored DB row is encrypted at rest and never holds plaintext token
    const storedRow = await store.getConnection(USER_A_ID, 'github');
    expect(storedRow?.accessTokenEncrypted).toMatch(/^v1:[0-9a-f]{8}:/);
    expect(storedRow?.accessTokenEncrypted).not.toContain(tokenCanary);
    expect(storedRow?.refreshTokenEncrypted).toMatch(/^v1:[0-9a-f]{8}:/);
    expect(storedRow?.refreshTokenEncrypted).not.toContain(refreshCanary);

    // Public list & callback output contain ZERO encrypted or plaintext tokens
    const listed = await service.listConnections(USER_A_ID);
    assertNoSecretLeakage(callbackResult.connection, [tokenCanary, refreshCanary, encKey]);
    assertNoSecretLeakage(listed, [tokenCanary, refreshCanary, encKey]);
  });

  it('builds the registered GitHub callback from KAVORA_PLUGIN_OAUTH_BASE_URL and accepts server-only GitHub env aliases', async () => {
    const env = {
      ...fullProviderTestEnv(makeTestEncryptionKeyHex()),
      KAVORA_PLUGIN_OAUTH_BASE_URL: 'https://kavora-lyart.vercel.app',
      KAVORA_PLUGIN_GITHUB_CLIENT_ID: '',
      KAVORA_PLUGIN_GITHUB_CLIENT_SECRET: '',
      GITHUB_CLIENT_ID: 'github-alias-client-id',
      GITHUB_CLIENT_SECRET: 'github-alias-client-secret',
    };
    const service = createPluginConnectionService({
      store: new InMemoryPluginConnectionStore(),
      env,
    });

    const started = await service.startConnection(
      USER_A_ID,
      { action: 'plugin.connection.start', provider: 'github' },
      makeStartRequest(),
    );
    const authorizationUrl = new URL(started.payload.authorizationUrl);

    expect(authorizationUrl.origin + authorizationUrl.pathname).toBe(
      'https://github.com/login/oauth/authorize',
    );
    expect(authorizationUrl.searchParams.get('client_id')).toBe('github-alias-client-id');
    expect(authorizationUrl.searchParams.get('redirect_uri')).toBe(
      'https://kavora-lyart.vercel.app/api/tools?action=plugin.connection.callback&provider=github',
    );
    expect(started.payload.authorizationUrl).not.toContain('github-alias-client-secret');
  });

  it('rejects invalid state, missing/wrong browser binding cookie, expired state, and replayed/concurrent callbacks', async () => {
    let nowMs = Date.parse('2026-12-06T12:00:00.000Z');
    const encKey = makeTestEncryptionKeyHex();
    const env = fullProviderTestEnv(encKey);
    const store = new InMemoryPluginConnectionStore({ now: () => nowMs });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://api.linear.app/oauth/token') {
        return jsonRes({
          access_token: 'lin_tok_1',
          refresh_token: 'lin_ref_1',
          token_type: 'Bearer',
          expires_in: 86399,
          scope: 'read',
        });
      }
      if (url === 'https://api.linear.app/graphql') {
        return jsonRes({ data: { viewer: { id: 'u1', displayName: 'Alice' } } });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const service = createPluginConnectionService({
      store,
      env,
      fetchImpl: fetchMock,
      now: () => nowMs,
    });

    const started = await service.startConnection(
      USER_A_ID,
      { action: 'plugin.connection.start', provider: 'linear' },
      makeStartRequest(),
    );
    const state = new URL(started.payload.authorizationUrl).searchParams.get('state')!;
    const callbackUrl = `${TEST_ORIGIN}/api/tools?action=plugin.connection.callback&provider=linear&code=abc&state=${encodeURIComponent(state)}`;

    // 1. Unknown state
    await expect(
      service.handleCallback(
        new Request(
          `${TEST_ORIGIN}/api/tools?action=plugin.connection.callback&provider=linear&code=abc&state=nonexistent-state-value-123456789012345`,
          { headers: { cookie: `kavora_plugin_oauth=${started.browserBindingToken}` } },
        ),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_OAUTH_STATE', status: 400 });

    // 2. Wrong browser cookie (CSRF / Login fixation) must NOT consume legitimate user's state
    await expect(
      service.handleCallback(
        new Request(callbackUrl, {
          headers: { cookie: 'kavora_plugin_oauth=attacker-wrong-cookie-token' },
        }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_OAUTH_STATE', status: 400 });

    // 3. Concurrent callback replay: strictly ONE succeeds, ONE fails with 409 OAUTH_STATE_REPLAYED
    const [first, second] = await Promise.allSettled([
      service.handleCallback(
        new Request(callbackUrl, {
          headers: { cookie: `kavora_plugin_oauth=${started.browserBindingToken}` },
        }),
      ),
      service.handleCallback(
        new Request(callbackUrl, {
          headers: { cookie: `kavora_plugin_oauth=${started.browserBindingToken}` },
        }),
      ),
    ]);
    const fulfilled = [first, second].filter((r) => r.status === 'fulfilled');
    const rejected = [first, second].filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toMatchObject({ code: 'OAUTH_STATE_REPLAYED', status: 409 });

    // 4. Subsequent replay also returns 409 OAUTH_STATE_REPLAYED
    await expect(
      service.handleCallback(
        new Request(callbackUrl, {
          headers: { cookie: `kavora_plugin_oauth=${started.browserBindingToken}` },
        }),
      ),
    ).rejects.toMatchObject({ code: 'OAUTH_STATE_REPLAYED', status: 409 });

    // 5. Expired state rejected with OAUTH_STATE_EXPIRED
    const started2 = await service.startConnection(
      USER_A_ID,
      { action: 'plugin.connection.start', provider: 'linear' },
      makeStartRequest(),
    );
    const state2 = new URL(started2.payload.authorizationUrl).searchParams.get('state')!;
    nowMs += 11 * 60 * 1000; // past 10-minute TTL
    await expect(
      service.handleCallback(
        new Request(
          `${TEST_ORIGIN}/api/tools?action=plugin.connection.callback&provider=linear&code=abc&state=${encodeURIComponent(state2)}`,
          { headers: { cookie: `kavora_plugin_oauth=${started2.browserBindingToken}` } },
        ),
      ),
    ).rejects.toMatchObject({ code: 'OAUTH_STATE_EXPIRED', status: 400 });
  });

  it('rejects mismatched redirectUri, provider mix-up, RFC 9207 issuer mismatch, and open-redirect returnTo values', async () => {
    const env = fullProviderTestEnv(makeTestEncryptionKeyHex());
    const store = new InMemoryPluginConnectionStore();
    const service = createPluginConnectionService({ store, env });

    await expect(
      service.startConnection(
        USER_A_ID,
        {
          action: 'plugin.connection.start',
          provider: 'vercel',
          redirectUri: 'https://evil.example/steal',
        },
        makeStartRequest(),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_REDIRECT_URI', status: 400 });

    for (const badReturnTo of [
      'https://evil.example/phish',
      '//evil.example/phish',
      '/\\evil.example',
      'javascript:alert(1)',
      '/%0d%0aSet-Cookie:x=1',
    ]) {
      await expect(
        service.startConnection(
          USER_A_ID,
          { action: 'plugin.connection.start', provider: 'vercel', returnTo: badReturnTo },
          makeStartRequest(),
        ),
        `returnTo=${badReturnTo}`,
      ).rejects.toMatchObject({ code: 'INVALID_REDIRECT_URI', status: 400 });
    }

    // Provider mix-up on callback
    const started = await service.startConnection(
      USER_A_ID,
      { action: 'plugin.connection.start', provider: 'vercel' },
      makeStartRequest(),
    );
    const state = new URL(started.payload.authorizationUrl).searchParams.get('state')!;
    await expect(
      service.handleCallback(
        new Request(
          `${TEST_ORIGIN}/api/tools?action=plugin.connection.callback&provider=github&code=x&state=${encodeURIComponent(state)}`,
          { headers: { cookie: `kavora_plugin_oauth=${started.browserBindingToken}` } },
        ),
      ),
    ).rejects.toMatchObject({ code: 'PROVIDER_MISMATCH', status: 400 });

    // RFC 9207 issuer mismatch
    const started2 = await service.startConnection(
      USER_A_ID,
      { action: 'plugin.connection.start', provider: 'vercel' },
      makeStartRequest(),
    );
    const state2 = new URL(started2.payload.authorizationUrl).searchParams.get('state')!;
    await expect(
      service.handleCallback(
        new Request(
          `${TEST_ORIGIN}/api/tools?action=plugin.connection.callback&provider=vercel&iss=https://evil-idp.example&code=x&state=${encodeURIComponent(state2)}`,
          { headers: { cookie: `kavora_plugin_oauth=${started2.browserBindingToken}` } },
        ),
      ),
    ).rejects.toMatchObject({ code: 'PROVIDER_MISMATCH', status: 400 });
  });

  it('strictly isolates User A from reading, refreshing, disconnecting, or executing tools with User B connections', async () => {
    const env = fullProviderTestEnv(makeTestEncryptionKeyHex());
    const store = new InMemoryPluginConnectionStore();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://github.com/login/oauth/access_token') {
        return jsonRes({
          access_token: 'ghu_user_b_private_token',
          refresh_token: 'ghr_user_b_private_refresh',
          token_type: 'bearer',
          expires_in: 28800,
          scope: 'offline_access',
        });
      }
      if (url === 'https://api.github.com/user') {
        return jsonRes({ id: 2002, login: 'bob' });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const service = createPluginConnectionService({ store, env, fetchImpl: fetchMock });

    const startedB = await service.startConnection(
      USER_B_ID,
      { action: 'plugin.connection.start', provider: 'github' },
      makeStartRequest(),
    );
    const stateB = new URL(startedB.payload.authorizationUrl).searchParams.get('state')!;
    const connB = await service.handleCallback(
      new Request(
        `${TEST_ORIGIN}/api/tools?action=plugin.connection.callback&provider=github&code=bob-code&state=${encodeURIComponent(stateB)}`,
        { headers: { cookie: `kavora_plugin_oauth=${startedB.browserBindingToken}` } },
      ),
      { authenticatedUserId: USER_B_ID },
    );

    // User A cannot see User B's connection in list
    const listA = await service.listConnections(USER_A_ID);
    expect(listA.connections).toEqual([]);

    // User A cannot query status of User B's connectionId
    const statusA = await service.getConnectionStatus(USER_A_ID, {
      action: 'plugin.connection.status',
      provider: 'github',
      connectionId: connB.connection.id,
    });
    expect(statusA.connected).toBe(false);
    expect(statusA.connection).toBeNull();

    // User A cannot refresh User B's connectionId
    await expect(
      service.refreshConnection(USER_A_ID, {
        action: 'plugin.connection.refresh',
        provider: 'github',
        connectionId: connB.connection.id,
      }),
    ).rejects.toMatchObject({ code: 'CONNECTION_NOT_FOUND', status: 404 });

    // User A cannot disconnect User B's connectionId
    await expect(
      service.disconnectConnection(USER_A_ID, {
        action: 'plugin.connection.disconnect',
        provider: 'github',
        connectionId: connB.connection.id,
      }),
    ).rejects.toMatchObject({ code: 'CONNECTION_NOT_FOUND', status: 404 });

    // User A cannot execute tools using User B's connection or provider credentials
    await expect(
      service.getUsableProviderCredential({
        ownerId: USER_A_ID,
        provider: 'github',
        connectionId: connB.connection.id,
      }),
    ).rejects.toMatchObject({ code: 'CONNECTION_NOT_FOUND', status: 404 });
    await expect(
      service.getUsableProviderCredential({
        ownerId: USER_A_ID,
        provider: 'github',
      }),
    ).rejects.toMatchObject({ code: 'CONNECTION_NOT_FOUND', status: 404 });

    // User B's own credential still works
    const credB = await service.getUsableProviderCredential({
      ownerId: USER_B_ID,
      provider: 'github',
      connectionId: connB.connection.id,
    });
    expect(credB.accessToken).toBe('ghu_user_b_private_token');
    expect(credB.ownerId).toBe(USER_B_ID);
  });

  it('auto-refreshes expired tokens, detects revoked grants, wipes stale credentials, and reports reconnection status', async () => {
    let nowMs = Date.parse('2026-12-06T12:00:00.000Z');
    const env = fullProviderTestEnv(makeTestEncryptionKeyHex());
    const store = new InMemoryPluginConnectionStore({ now: () => nowMs });
    let refreshMode: 'ok' | 'revoked' = 'ok';

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://api.vercel.com/login/oauth/token') {
        const body = String(init?.body);
        if (body.includes('grant_type=refresh_token')) {
          if (refreshMode === 'revoked') {
            return jsonRes({ error: 'invalid_grant' }, 400);
          }
          return jsonRes({
            access_token: 'vca_refreshed_2',
            refresh_token: 'vcr_rotated_2',
            token_type: 'Bearer',
            expires_in: 3600,
            scope: 'openid profile email offline_access',
          });
        }
        return jsonRes({
          access_token: 'vca_initial_1',
          refresh_token: 'vcr_initial_1',
          token_type: 'Bearer',
          expires_in: 3600,
          scope: 'openid profile email offline_access',
        });
      }
      if (url === 'https://api.vercel.com/login/oauth/userinfo') {
        return jsonRes({ sub: 'vc-u1', preferred_username: 'alice' });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const service = createPluginConnectionService({
      store,
      env,
      fetchImpl: fetchMock,
      now: () => nowMs,
    });

    const started = await service.startConnection(
      USER_A_ID,
      { action: 'plugin.connection.start', provider: 'vercel' },
      makeStartRequest(),
    );
    const state = new URL(started.payload.authorizationUrl).searchParams.get('state')!;
    await service.handleCallback(
      new Request(
        `${TEST_ORIGIN}/api/tools?action=plugin.connection.callback&provider=vercel&code=c1&state=${encodeURIComponent(state)}`,
        { headers: { cookie: `kavora_plugin_oauth=${started.browserBindingToken}` } },
      ),
    );

    // Advance past 1h token expiry
    nowMs += 3700 * 1000;

    // Status reflects expired + recommendedAction: 'refresh'
    const expiredStatus = await service.getConnectionStatus(USER_A_ID, {
      action: 'plugin.connection.status',
      provider: 'vercel',
    });
    expect(expiredStatus.status).toBe('expired');
    expect(expiredStatus.reconnection.recommendedAction).toBe('refresh');

    // Tool credential acquisition transparently refreshes & rotates token
    const cred = await service.getUsableProviderCredential({
      ownerId: USER_A_ID,
      provider: 'vercel',
    });
    expect(cred.accessToken).toBe('vca_refreshed_2');

    // Now expire again and simulate revoked refresh token
    nowMs += 3700 * 1000;
    refreshMode = 'revoked';
    await expect(
      service.getUsableProviderCredential({ ownerId: USER_A_ID, provider: 'vercel' }),
    ).rejects.toMatchObject({ code: 'RECONNECTION_REQUIRED', status: 401, requiresReauth: true });

    // Stale encrypted tokens MUST be wiped and status MUST be needs_reauth
    const row = await store.getConnection(USER_A_ID, 'vercel');
    expect(row?.status).toBe('needs_reauth');
    expect(row?.accessTokenEncrypted).toBeNull();
    expect(row?.refreshTokenEncrypted).toBeNull();

    const afterRevoke = await service.getConnectionStatus(USER_A_ID, {
      action: 'plugin.connection.status',
      provider: 'vercel',
    });
    expect(afterRevoke.connected).toBe(false);
    expect(afterRevoke.reconnection.required).toBe(true);
    expect(afterRevoke.reconnection.recommendedAction).toBe('reconnect');
  });

  it('fails closed when provider credentials or encryption key are missing', async () => {
    const store = new InMemoryPluginConnectionStore();
    const serviceNoEnc = createPluginConnectionService({
      store,
      env: {
        ...fullProviderTestEnv(makeTestEncryptionKeyHex()),
        KAVORA_PLUGIN_ENCRYPTION_KEY: '',
      },
    });
    await expect(
      serviceNoEnc.startConnection(
        USER_A_ID,
        { action: 'plugin.connection.start', provider: 'github' },
        makeStartRequest(),
      ),
    ).rejects.toMatchObject({ code: 'ENCRYPTION_UNAVAILABLE', status: 503 });

    const serviceNoCreds = createPluginConnectionService({
      store,
      env: {
        ...fullProviderTestEnv(makeTestEncryptionKeyHex()),
        KAVORA_PLUGIN_GITHUB_CLIENT_SECRET: '',
      },
    });
    await expect(
      serviceNoCreds.startConnection(
        USER_A_ID,
        { action: 'plugin.connection.start', provider: 'github' },
        makeStartRequest(),
      ),
    ).rejects.toMatchObject({ code: 'PROVIDER_NOT_CONFIGURED', status: 503 });
  });
});

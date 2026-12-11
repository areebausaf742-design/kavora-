// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { PostgrestPluginConnectionStore } from '@/server/plugins/connections/store';
import { createPluginConnectionService } from '@/server/plugins/connections/service';
import { buildTokenAad, encryptSecret } from '@/server/plugins/connections/crypto';
import { PluginConnectionError } from '@/server/plugins/connections/errors';
import {
  fullProviderTestEnv,
  InMemoryPluginConnectionStore,
  makeTestEncryptionKeyHex,
  TEST_ORIGIN,
  USER_A_ID,
  USER_B_ID,
} from './helpers';

const BASE_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: 'https://proj.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-role-key',
};

function sampleDbRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const now = '2026-12-06T12:00:00.000Z';
  return {
    id: '11111111-1111-4111-8111-111111111111',
    owner_id: USER_A_ID,
    provider: 'github',
    provider_account_id: 'gh-42',
    provider_account_label: 'octocat',
    provider_account_email: 'octocat@example.test',
    account_metadata: { login: 'octocat' },
    has_refresh_token: true,
    encryption_key_id: 'deadbeef',
    granted_scopes: ['offline_access'],
    token_expires_at: '2026-12-06T20:00:00.000Z',
    refresh_token_expires_at: '2027-06-06T12:00:00.000Z',
    status: 'connected',
    last_error_code: null,
    token_version: 1,
    connected_at: now,
    last_refreshed_at: null,
    last_verified_at: now,
    disconnected_at: null,
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

describe('PostgrestPluginConnectionStore hardening', () => {
  it('fails closed with 503 PERSISTENCE_UNAVAILABLE when Supabase service-role env is missing', async () => {
    const store = new PostgrestPluginConnectionStore({ env: {} });
    await expect(store.listConnectionsByOwner(USER_A_ID)).rejects.toMatchObject({
      code: 'PERSISTENCE_UNAVAILABLE',
      status: 503,
    });
  });

  it('never requests encrypted token columns on listConnectionsByOwner and maps has_refresh_token', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const select = url.searchParams.get('select') ?? '';
      expect(select).not.toContain('access_token_encrypted');
      expect(select).not.toContain('refresh_token_encrypted');
      expect(select).toContain('has_refresh_token');
      expect(url.searchParams.get('owner_id')).toBe(`eq.${USER_A_ID}`);
      return new Response(JSON.stringify([sampleDbRow()]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const store = new PostgrestPluginConnectionStore({ env: BASE_ENV, fetchImpl: fetchMock });
    const rows = await store.listConnectionsByOwner(USER_A_ID);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.accessTokenEncrypted).toBeNull();
    expect(rows[0]!.refreshTokenEncrypted).toBeNull();
    expect(rows[0]!.hasRefreshTokenHint).toBe(true);
  });

  it('returns an empty list when the verified owner has no stored connections', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      expect(url.pathname).toBe('/rest/v1/kavora_plugin_connections');
      expect(url.searchParams.get('owner_id')).toBe(`eq.${USER_A_ID}`);
      return new Response('[]', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    const store = new PostgrestPluginConnectionStore({ env: BASE_ENV, fetchImpl: fetchMock });

    await expect(store.listConnectionsByOwner(USER_A_ID)).resolves.toEqual([]);
  });

  it('logs missing plugin schema without leaking raw PostgREST details and returns an actionable safe error', async () => {
    const rawDatabaseMessage = 'INTERNAL_DATABASE_DETAILS_SHOULD_NOT_LEAK';
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ code: 'PGRST205', message: rawDatabaseMessage }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        }),
    );
    const store = new PostgrestPluginConnectionStore({ env: BASE_ENV, fetchImpl: fetchMock });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      await expect(store.listConnectionsByOwner(USER_A_ID)).rejects.toMatchObject({
        code: 'PERSISTENCE_UNAVAILABLE',
        status: 503,
        message: expect.stringContaining('20261206120000_plugin_connections.sql'),
      });
      expect(log).toHaveBeenCalledWith('[plugins.persistence] postgrest_request_failed', {
        operation: 'list_connections',
        httpStatus: 404,
        databaseCode: 'PGRST205',
      });
      expect(JSON.stringify(log.mock.calls)).not.toContain(rawDatabaseMessage);
    } finally {
      log.mockRestore();
    }
  });

  it('rejects any returned row whose owner_id does not match the requested verified owner', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify([sampleDbRow({ owner_id: USER_B_ID })]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );

    const store = new PostgrestPluginConnectionStore({ env: BASE_ENV, fetchImpl: fetchMock });
    await expect(store.listConnectionsByOwner(USER_A_ID)).rejects.toMatchObject({
      code: 'PERSISTENCE_UNAVAILABLE',
      status: 503,
    });
  });

  it.each([200, 503])(
    'purges old OAuth states after creation (cleanup HTTP %s)',
    async (status) => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json(USER_A_ID))
        .mockResolvedValueOnce(Response.json(status === 200 ? 2 : { code: '57014' }, { status }));
      const store = new PostgrestPluginConnectionStore({ env: BASE_ENV, fetchImpl: fetchMock });
      await expect(
        store.createOAuthState({
          stateHash: 'a'.repeat(64),
          ownerId: USER_A_ID,
          provider: 'github',
          browserBindingHash: 'b'.repeat(64),
          codeVerifierEncrypted: 'v1:deadbeef:iv:tag:ct',
          redirectUri: `${TEST_ORIGIN}/api/tools`,
          requestedScopes: [],
          returnTo: '/settings',
          metadata: {},
          expiresAt: '2026-12-08T12:10:00.000Z',
        }),
      ).resolves.toEqual({ id: USER_A_ID });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        `${BASE_ENV.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/kavora_purge_expired_plugin_oauth_states`,
        expect.objectContaining({ method: 'POST', body: '{}' }),
      );
    },
  );

  it('maps SQLSTATE 54000 to 429 OAUTH_STATE_QUOTA_EXCEEDED without leaking raw Postgres errors', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            code: '54000',
            message: 'SENSITIVE_PG_DETAIL_SHOULD_NOT_LEAK relation kavora_plugin_oauth_states',
          }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        ),
    );

    const store = new PostgrestPluginConnectionStore({ env: BASE_ENV, fetchImpl: fetchMock });
    try {
      await store.createOAuthState({
        stateHash: 'a'.repeat(64),
        ownerId: USER_A_ID,
        provider: 'vercel',
        browserBindingHash: 'b'.repeat(64),
        codeVerifierEncrypted: 'v1:deadbeef:iv:tag:ct',
        redirectUri: `${TEST_ORIGIN}/api/tools?action=plugin.connection.callback&provider=vercel`,
        requestedScopes: ['openid', 'offline_access'],
        returnTo: '/settings',
        metadata: {},
        expiresAt: '2026-12-06T12:10:00.000Z',
      });
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(PluginConnectionError);
      const err = error as PluginConnectionError;
      expect(err.code).toBe('OAUTH_STATE_QUOTA_EXCEEDED');
      expect(err.status).toBe(429);
      expect(err.message).not.toContain('SENSITIVE_PG_DETAIL_SHOULD_NOT_LEAK');
    }
  });

  it('maps SQLSTATE 40001 on rotateTokens to optimistic concurrency conflict', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ code: '40001', message: 'token_version_conflict' }), {
          status: 409,
          headers: { 'content-type': 'application/json' },
        }),
    );

    const store = new PostgrestPluginConnectionStore({ env: BASE_ENV, fetchImpl: fetchMock });
    const result = await store.rotateTokens({
      connectionId: '11111111-1111-4111-8111-111111111111',
      ownerId: USER_A_ID,
      provider: 'linear',
      expectedTokenVersion: 1,
      accessTokenEncrypted: 'v1:deadbeef:iv:tag:ct',
      refreshTokenEncrypted: 'v1:deadbeef:iv:tag:ct2',
      encryptionKeyId: 'deadbeef',
      grantedScopes: ['read'],
      tokenExpiresAt: '2026-12-07T12:00:00.000Z',
      refreshTokenExpiresAt: '2027-01-05T12:00:00.000Z',
    });
    expect(result).toEqual({ status: 'conflict' });
  });

  it('handles reportProviderUnauthorized recovery via refresh and revocation wipe on failure', async () => {
    const env = fullProviderTestEnv(makeTestEncryptionKeyHex());
    const store = new InMemoryPluginConnectionStore();
    const encAccess = encryptSecret(
      'stale-access-token',
      buildTokenAad('access_token', USER_A_ID, 'linear'),
      env,
    );
    const encRefresh = encryptSecret(
      'live-refresh-token',
      buildTokenAad('refresh_token', USER_A_ID, 'linear'),
      env,
    );

    await store.upsertConnection({
      ownerId: USER_A_ID,
      provider: 'linear',
      providerAccountId: 'lin-user-1',
      providerAccountLabel: 'Linear User',
      providerAccountEmail: 'user@example.test',
      accountMetadata: {},
      accessTokenEncrypted: encAccess.envelope,
      refreshTokenEncrypted: encRefresh.envelope,
      encryptionKeyId: encAccess.keyId,
      grantedScopes: ['read'],
      tokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });

    let call = 0;
    const fetchMock = vi.fn(async () => {
      call += 1;
      if (call === 1) {
        return new Response(
          JSON.stringify({
            access_token: 'rotated-access-token-2',
            refresh_token: 'rotated-refresh-token-2',
            token_type: 'Bearer',
            expires_in: 86399,
            scope: 'read',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ error: 'invalid_grant', error_description: 'revoked' }),
        { status: 400, headers: { 'content-type': 'application/json' } },
      );
    });

    const service = createPluginConnectionService({ store, env, fetchImpl: fetchMock });

    // First 401 recovers cleanly with rotated token.
    const recovered = await service.reportProviderUnauthorized({
      ownerId: USER_A_ID,
      provider: 'linear',
    });
    expect(recovered.recovered).toBe(true);
    expect(recovered.credential?.accessToken).toBe('rotated-access-token-2');

    // Second 401 hits invalid_grant -> marks needs_reauth and wipes stored ciphertext.
    const failed = await service.reportProviderUnauthorized({
      ownerId: USER_A_ID,
      provider: 'linear',
    });
    expect(failed.recovered).toBe(false);
    const storedAfter = await store.getConnection(USER_A_ID, 'linear');
    expect(storedAfter?.status).toBe('needs_reauth');
    expect(storedAfter?.accessTokenEncrypted).toBeNull();
    expect(storedAfter?.refreshTokenEncrypted).toBeNull();
  });

  it('rejects RFC 9207 issuer mix-up (iss mismatch) on Vercel callback', async () => {
    const env = fullProviderTestEnv(makeTestEncryptionKeyHex());
    const store = new InMemoryPluginConnectionStore();
    const service = createPluginConnectionService({ store, env });

    const startReq = new Request(`${TEST_ORIGIN}/api/tools`, {
      method: 'POST',
      headers: { origin: TEST_ORIGIN },
    });
    const started = await service.startConnection(
      USER_A_ID,
      { action: 'plugin.connection.start', provider: 'vercel' },
      startReq,
    );
    const authUrl = new URL(started.payload.authorizationUrl);
    const state = authUrl.searchParams.get('state')!;

    const cbUrl = new URL(started.payload.redirectUri);
    cbUrl.searchParams.set('code', 'vc-auth-code');
    cbUrl.searchParams.set('state', state);
    cbUrl.searchParams.set('iss', 'https://evil-idp.example');

    const cbReq = new Request(cbUrl.toString(), {
      method: 'GET',
      headers: { cookie: `kavora_plugin_oauth=${started.browserBindingToken}` },
    });

    await expect(service.handleCallback(cbReq)).rejects.toMatchObject({
      code: 'PROVIDER_MISMATCH',
      status: 400,
    });
  });
});

describe('persistence diagnostics are fixed-shape', () => {
  it.each(['transport', 'json', 'database-code'] as const)(
    'never logs credential-bearing %s fields',
    async (failure) => {
      const secret = 'synthetic-private-diagnostic-value';
      const error = new Error(secret);
      error.name = secret;
      const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
      const store = new PostgrestPluginConnectionStore({
        env: {
          ...BASE_ENV,
          NEXT_PUBLIC_SUPABASE_URL: `https://proj.supabase.co/${secret}`,
          SUPABASE_URL: undefined,
        },
        fetchImpl: async () => {
          if (failure === 'transport') throw error;
          if (failure === 'database-code')
            return Response.json({ code: secret, message: secret }, { status: 503 });
          const response = Response.json([]);
          response.json = async () => {
            throw error;
          };
          return response;
        },
      });
      try {
        await expect(store.listConnectionsByOwner(USER_A_ID)).rejects.toMatchObject({
          code: 'PERSISTENCE_UNAVAILABLE',
        });
        expect(logs).toHaveBeenCalled();
        expect(JSON.stringify(logs.mock.calls)).not.toContain(secret);
      } finally {
        logs.mockRestore();
      }
    },
  );
});

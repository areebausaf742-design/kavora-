// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createPluginConnectionService,
  setPluginConnectionServiceForTests,
} from '@/server/plugins/connections/service';
import { buildTokenAad, decryptSecret } from '@/server/plugins/connections/crypto';
import { POST as postTools, resetToolsGuards } from '@/app/api/tools/route';
import * as supabaseUser from '@/server/supabase/user';
import {
  fullProviderTestEnv,
  InMemoryPluginConnectionStore,
  makeTestEncryptionKeyHex,
  TEST_ORIGIN,
  USER_A_ID,
} from './helpers';

/**
 * Supabase Personal Access Token connections.
 *
 * Supabase does not fit a browser OAuth redirect flow, so the marketplace asks
 * for a PAT and posts it to the existing `/api/tools` endpoint. The token must
 * be verified against the Management API before storage, encrypted with exactly
 * the same envelope/AAD as GitHub OAuth tokens, and never echoed back.
 */

/** Obviously synthetic: never a real credential, and not a scannable pattern. */
const SUPABASE_PAT = 'synthetic-supabase-pat-for-tests-only';

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makePatRequest(body: Record<string, unknown>): Request {
  return new Request(`${TEST_ORIGIN}/api/tools`, {
    method: 'POST',
    headers: {
      origin: TEST_ORIGIN,
      'content-type': 'application/json',
      authorization: 'Bearer synthetic-jwt-a',
      'x-real-ip': '198.51.100.91',
    },
    body: JSON.stringify(body),
  });
}

describe('Supabase personal access token connections', () => {
  let env: Record<string, string>;
  let store: InMemoryPluginConnectionStore;

  beforeEach(() => {
    resetToolsGuards();
    env = { ...fullProviderTestEnv(makeTestEncryptionKeyHex()) };
    // The PAT path must not depend on OAuth client credentials at all.
    env.KAVORA_PLUGIN_SUPABASE_CLIENT_ID = '';
    env.KAVORA_PLUGIN_SUPABASE_CLIENT_SECRET = '';
    store = new InMemoryPluginConnectionStore();
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
    vi.spyOn(supabaseUser, 'getAuthedUser').mockResolvedValue({
      id: USER_A_ID,
      email: 'alice@example.com',
      userMetadata: {},
    });
  });

  afterEach(() => {
    setPluginConnectionServiceForTests(null);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('verifies, encrypts, and stores a Supabase access token without echoing it', async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push(`${url.origin}${url.pathname}`);
      expect(init?.headers).toMatchObject({ Authorization: `Bearer ${SUPABASE_PAT}` });
      if (url.href === 'https://api.supabase.com/v1/organizations') {
        return jsonRes([{ id: 'org-1', slug: 'acme', name: 'Acme Inc' }]);
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);

    const service = createPluginConnectionService({ store, env, fetchImpl: fetchMock });
    const result = await service.connectWithAccessToken(USER_A_ID, {
      provider: 'supabase',
      accessToken: SUPABASE_PAT,
    });

    expect(calls).toEqual(['https://api.supabase.com/v1/organizations']);
    expect(result.connection.provider).toBe('supabase');
    expect(result.connection.status).toBe('connected');
    expect(result.connection.account.label).toBe('Acme Inc');
    expect(JSON.stringify(result)).not.toContain(SUPABASE_PAT);
    expect(JSON.stringify(result)).not.toMatch(/v1:[0-9a-f]{8}:/);

    const stored = store.connections.get(`${USER_A_ID}:supabase`);
    expect(stored?.accessTokenEncrypted).toMatch(/^v1:[0-9a-f]{8}:/);
    expect(stored?.accessTokenEncrypted).not.toContain(SUPABASE_PAT);
    expect(stored?.refreshTokenEncrypted).toBeNull();
    expect(stored?.accountMetadata).toMatchObject({ authMethod: 'personal_access_token' });

    // Same key + AAD as the GitHub OAuth path: decrypting round-trips the PAT.
    const decrypted = decryptSecret(
      stored!.accessTokenEncrypted!,
      buildTokenAad('access_token', USER_A_ID, 'supabase'),
      env,
    ).plaintext;
    expect(decrypted).toBe(SUPABASE_PAT);
  });

  it('rejects a token the provider refuses and stores nothing', async () => {
    const fetchMock = vi.fn(async () =>
      jsonRes({ message: 'Unauthorized' }, 401),
    ) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);
    const service = createPluginConnectionService({ store, env, fetchImpl: fetchMock });

    await expect(
      service.connectWithAccessToken(USER_A_ID, {
        provider: 'supabase',
        accessToken: SUPABASE_PAT,
      }),
    ).rejects.toMatchObject({ code: 'CONNECTION_REVOKED', status: 401 });
    expect(store.connections.size).toBe(0);
  });

  it('fails closed when credential encryption is not configured', async () => {
    const brokenEnv = { ...env, KAVORA_PLUGIN_ENCRYPTION_KEY: '' };
    const service = createPluginConnectionService({ store, env: brokenEnv });

    await expect(
      service.connectWithAccessToken(USER_A_ID, {
        provider: 'supabase',
        accessToken: SUPABASE_PAT,
      }),
    ).rejects.toMatchObject({ code: 'ENCRYPTION_UNAVAILABLE', status: 503 });
    expect(store.connections.size).toBe(0);
  });

  it('refuses providers without a token-based flow', async () => {
    const service = createPluginConnectionService({ store, env });
    for (const provider of ['github', 'vercel', 'linear', 'figma'] as const) {
      await expect(
        service.connectWithAccessToken(USER_A_ID, { provider, accessToken: SUPABASE_PAT }),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', status: 400 });
    }
    expect(store.connections.size).toBe(0);
  });

  it('handles the PAT action end to end through /api/tools and lists the connection', async () => {
    const fetchMock = vi.fn(async () =>
      jsonRes([{ id: 'org-1', slug: 'acme', name: 'Acme Inc' }]),
    ) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);
    setPluginConnectionServiceForTests(
      createPluginConnectionService({ store, env, fetchImpl: fetchMock }),
    );

    const response = await postTools(
      makePatRequest({
        action: 'plugin.connection.pat',
        provider: 'supabase',
        accessToken: SUPABASE_PAT,
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const payload = await response.json();
    expect(payload).toMatchObject({
      ok: true,
      action: 'plugin.connection.pat',
      provider: 'supabase',
      connection: { provider: 'supabase', status: 'connected' },
    });
    expect(JSON.stringify(payload)).not.toContain(SUPABASE_PAT);
    expect(JSON.stringify(payload)).not.toMatch(/v1:[0-9a-f]{8}:/);
  });

  it('rejects malformed PAT payloads before reaching the provider', async () => {
    const fetchMock = vi.fn() as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);
    setPluginConnectionServiceForTests(
      createPluginConnectionService({ store, env, fetchImpl: fetchMock }),
    );

    for (const body of [
      { action: 'plugin.connection.pat', provider: 'supabase' },
      { action: 'plugin.connection.pat', provider: 'supabase', accessToken: 'short' },
      {
        action: 'plugin.connection.pat',
        provider: 'supabase',
        accessToken: SUPABASE_PAT,
        extra: true,
      },
      { action: 'plugin.connection.pat', provider: 'nope', accessToken: SUPABASE_PAT },
    ]) {
      const response = await postTools(makePatRequest(body));
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_ERROR' },
      });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses to start a Supabase OAuth redirect', async () => {
    const service = createPluginConnectionService({ store, env });
    await expect(
      service.startConnection(
        USER_A_ID,
        { action: 'plugin.connection.start', provider: 'supabase' },
        new Request(`${TEST_ORIGIN}/api/tools`, {
          method: 'POST',
          headers: { origin: TEST_ORIGIN, 'content-type': 'application/json' },
        }),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', status: 400 });
  });

  it('reports no refresh capability for a PAT connection', async () => {
    const fetchMock = vi.fn(async () =>
      jsonRes([{ id: 'org-1', slug: 'acme', name: 'Acme Inc' }]),
    ) as unknown as typeof fetch;
    const service = createPluginConnectionService({ store, env, fetchImpl: fetchMock });
    const { connection } = await service.connectWithAccessToken(USER_A_ID, {
      provider: 'supabase',
      accessToken: SUPABASE_PAT,
    });

    expect(connection.canRefresh).toBe(false);
    const listed = await service.listConnections(USER_A_ID);
    expect(listed.connections[0]).toMatchObject({ provider: 'supabase', canRefresh: false });

    await expect(
      service.refreshConnection(USER_A_ID, {
        action: 'plugin.connection.refresh',
        provider: 'supabase',
        connectionId: connection.id,
      }),
    ).rejects.toMatchObject({ code: 'REFRESH_UNSUPPORTED' });
  });
});

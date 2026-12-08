import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  beginPluginConnection,
  connectPluginWithToken,
  disconnectPluginConnection,
  loadPluginConnections,
  refreshPluginConnection,
} from '@/features/plugins/ui/api';

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const connection = {
  id: 'connection-1',
  provider: 'github',
  status: 'connected',
  account: { id: 'gh-1', label: 'octo-dev', email: null, metadata: {} },
  scopes: ['repo'],
  expiresAt: null,
  canRefresh: true,
  requiresReauth: false,
  lastErrorCode: null,
  connectedAt: '2026-12-06T00:00:00.000Z',
  updatedAt: '2026-12-06T00:00:00.000Z',
} as const;

describe('plugin UI API gateway', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(
      'sb-test-auth-token',
      JSON.stringify({
        access_token: 'synthetic-user-jwt',
        user: { id: 'user-1' },
      }),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('loads private connection state with the verified Supabase bearer token', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      response({
        ok: true,
        action: 'plugin.connections.list',
        readiness: {
          authConfigured: true,
          persistenceConfigured: true,
          encryptionConfigured: true,
          serverProvidersEnabled: true,
        },
        providers: [],
        connections: [connection],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await loadPluginConnections();

    expect(result.connections).toEqual([connection]);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/tools?action=plugin.connections.list',
      expect.objectContaining({
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: expect.objectContaining({ Authorization: 'Bearer synthetic-user-jwt' }),
      }),
    );
  });

  it('surfaces safe API error messages instead of silently pretending status is empty', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        response(
          {
            ok: false,
            error: { code: 'UNAUTHENTICATED', message: 'Sign in to a verified account.' },
          },
          401,
        ),
      ),
    );

    await expect(loadPluginConnections()).rejects.toThrow('Sign in to a verified account.');
  });

  it('starts provider OAuth using the returned HTTPS authorization URL', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      response({
        ok: true,
        action: 'plugin.connection.start',
        provider: 'github',
        authorizationUrl: 'https://github.com/login/oauth/authorize?state=test',
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const navigate = vi.fn();

    await beginPluginConnection('github', navigate);

    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      action: 'plugin.connection.start',
      provider: 'github',
      returnTo: '/plugins',
    });
    expect(navigate).toHaveBeenCalledWith('https://github.com/login/oauth/authorize?state=test');
  });

  it('reports missing OAuth credentials instead of redirecting the browser', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () =>
        response({
          ok: true,
          provider: 'vercel',
          credentialsConfigured: false,
          authorizationUrl: 'https://vercel.com/oauth/authorize?state=test',
        }),
      ),
    );

    const navigate = vi.fn();
    await expect(beginPluginConnection('vercel', navigate)).rejects.toThrow(
      'OAuth credentials for vercel are not configured on this deployment.',
    );
    expect(navigate).not.toHaveBeenCalled();
  });

  it('sends the Supabase access token in the POST body only', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      response({
        ok: true,
        action: 'plugin.connection.pat',
        provider: 'supabase',
        connection,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await connectPluginWithToken('supabase', 'sbp_synthetic_token_value_1234567890');

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/tools');
    expect(url).not.toContain('sbp_');
    expect(JSON.parse(String(init.body))).toEqual({
      action: 'plugin.connection.pat',
      provider: 'supabase',
      accessToken: 'sbp_synthetic_token_value_1234567890',
    });
  });

  it('refuses unexpected provider authorization endpoints', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        response({
          ok: true,
          provider: 'github',
          authorizationUrl: 'http://attacker.example/oauth',
        }),
      ),
    );

    await expect(beginPluginConnection('github', vi.fn())).rejects.toThrow(
      'unexpected authorization link',
    );
  });

  it('sends refresh and disconnect actions through the existing hardened tools route', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response({ ok: true, connection }))
      .mockResolvedValueOnce(response({ ok: true, disconnected: true }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(refreshPluginConnection('github', 'connection-1')).resolves.toEqual(connection);
    await disconnectPluginConnection('github', 'connection-1');

    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      action: 'plugin.connection.refresh',
      provider: 'github',
      connectionId: 'connection-1',
    });
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      action: 'plugin.connection.disconnect',
      provider: 'github',
      connectionId: 'connection-1',
      revokeRemote: true,
    });
  });
});

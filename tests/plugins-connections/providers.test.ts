// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  getPluginProvider,
  listPluginProviderDescriptors,
} from '@/server/plugins/providers/registry';
import { fullProviderTestEnv, makeTestEncryptionKeyHex } from './helpers';

const TEST_REDIRECT_BASE = 'https://kavora.example/api/tools?action=plugin.connection.callback';

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('official OAuth 2.0 provider adapters', () => {
  const env = fullProviderTestEnv(makeTestEncryptionKeyHex());

  it('lists all 5 providers with honest, distinct capability descriptors', () => {
    const descriptors = listPluginProviderDescriptors(env);
    expect(descriptors.map((d) => d.id)).toEqual([
      'github',
      'supabase',
      'vercel',
      'linear',
      'figma',
    ]);
    const byId = Object.fromEntries(descriptors.map((d) => [d.id, d]));

    expect(byId.github!.scopeModel).toBe('app_permissions_only');
    expect(byId.supabase!.scopeModel).toBe('app_configured_scopes');
    expect(byId.supabase!.remoteRevocationStability).toBe('experimental');
    expect(byId.vercel!.pkceRequired).toBe(true);
    expect(byId.vercel!.refreshTokenRotates).toBe(true);
    expect(byId.linear!.refreshTokenRotates).toBe(true);
    expect(byId.figma!.remoteRevocationSupported).toBe(false);
    expect(byId.figma!.remoteRevocationStability).toBe('unsupported');
    expect(byId.figma!.authorizationCodeTtlSeconds).toBe(30);
    expect(byId.figma!.refreshTokenRotates).toBe(false);
  });

  it('GitHub App adapter enforces offline_access scope, PKCE S256, handles HTTP-200 error trap, fetches /user, and revokes via DELETE /grant', async () => {
    const github = getPluginProvider('github');
    const redirectUri = `${TEST_REDIRECT_BASE}&provider=github`;

    // GitHub App rejects OAuth App repo scope
    expect(() => github.validateRequestedScopes(['repo'], env)).toThrow();

    const authUrl = new URL(
      github.buildAuthorizationUrl({
        env,
        redirectUri,
        state: 'state-gh-1',
        codeChallenge: 'challenge-gh-1',
        scopes: ['offline_access'],
      }),
    );
    expect(authUrl.origin + authUrl.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authUrl.searchParams.get('scope')).toBe('offline_access');

    // HTTP 200 with error field MUST fail closed with PROVIDER_CODE_EXPIRED
    const errorFetch = vi.fn(async () =>
      jsonRes({ error: 'bad_verification_code', error_description: 'secret-detail-canary' }, 200),
    ) as unknown as typeof fetch;
    await expect(
      github.exchangeCode({
        env,
        code: 'expired-code',
        codeVerifier: 'verifier-1',
        redirectUri,
        requestedScopes: ['offline_access'],
        fetchImpl: errorFetch,
      }),
    ).rejects.toMatchObject({ code: 'PROVIDER_CODE_EXPIRED' });

    // Happy path exchange + identity + grant revocation
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      expect(init?.redirect).toBe('error');
      if (url === 'https://github.com/login/oauth/access_token') {
        return jsonRes({
          access_token: 'ghu_synthetic_token',
          token_type: 'bearer',
          expires_in: 28800,
          refresh_token: 'ghr_synthetic_refresh',
          refresh_token_expires_in: 15897600,
          scope: 'offline_access',
        });
      }
      if (url === 'https://api.github.com/user') {
        expect((init?.headers as Record<string, string>)['X-GitHub-Api-Version']).toBe('2026-03-10');
        return jsonRes({ id: 4242, login: 'octodev', name: 'Octo Dev', email: 'octo@example.com' });
      }
      if (url === 'https://api.github.com/applications/gh-test-client-id/grant') {
        expect(init?.method).toBe('DELETE');
        expect((init?.headers as Record<string, string>).Authorization).toMatch(/^Basic /);
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const exchanged = await github.exchangeCode({
      env,
      code: 'valid-code',
      codeVerifier: 'verifier-1',
      redirectUri,
      requestedScopes: ['offline_access'],
      fetchImpl: fetchMock,
    });
    expect(exchanged.accessToken).toBe('ghu_synthetic_token');
    expect(exchanged.refreshToken).toBe('ghr_synthetic_refresh');

    const identity = await github.fetchIdentity({
      env,
      accessToken: exchanged.accessToken,
      tokenResponseMeta: exchanged.rawIdentityHints,
      fetchImpl: fetchMock,
    });
    expect(identity.id).toBe('4242');
    expect(identity.label).toBe('octodev');

    const revoked = await github.revokeToken({
      env,
      accessToken: exchanged.accessToken,
      refreshToken: exchanged.refreshToken,
      fetchImpl: fetchMock,
    });
    expect(revoked).toBe('revoked');
  });

  it('Supabase adapter uses Basic auth, PKCE S256, captures project_refs, verifies /v1/organizations, and revokes via JSON POST /v1/oauth/revoke', async () => {
    const supabase = getPluginProvider('supabase');
    const redirectUri = `${TEST_REDIRECT_BASE}&provider=supabase`;

    const authUrl = new URL(
      supabase.buildAuthorizationUrl({
        env,
        redirectUri,
        state: 'state-sb-1',
        codeChallenge: 'challenge-sb-1',
        scopes: [],
        options: { organizationSlug: 'acme-org' },
      }),
    );
    expect(authUrl.origin + authUrl.pathname).toBe('https://api.supabase.com/v1/oauth/authorize');
    expect(authUrl.searchParams.get('organization_slug')).toBe('acme-org');
    expect(authUrl.searchParams.get('scope')).toBeNull(); // deprecated param omitted

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://api.supabase.com/v1/oauth/token') {
        expect((init?.headers as Record<string, string>).Authorization).toBe(
          `Basic ${Buffer.from('sb-test-client-id:sb-test-client-secret-canary').toString('base64')}`,
        );
        return jsonRes({
          access_token: 'sbp_oauth_synthetic',
          refresh_token: 'sbr_oauth_synthetic',
          token_type: 'Bearer',
          expires_in: 86400,
          scope: 'organizations:read projects:read',
          project_refs: ['projref1234567890abcd'],
        });
      }
      if (url === 'https://api.supabase.com/v1/organizations') {
        return jsonRes([{ id: 'org-uuid-1', slug: 'acme-org', name: 'Acme Org' }]);
      }
      if (url === 'https://api.supabase.com/v1/oauth/revoke') {
        expect((init?.headers as Record<string, string>)['Content-Type']).toBe('application/json');
        const body = JSON.parse(String(init?.body)) as Record<string, string>;
        expect(body.refresh_token).toBe('sbr_oauth_synthetic');
        expect(body.client_id).toBe('sb-test-client-id');
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const exchanged = await supabase.exchangeCode({
      env,
      code: 'sb-code',
      codeVerifier: 'verifier-sb',
      redirectUri,
      requestedScopes: [],
      fetchImpl: fetchMock,
    });
    expect(exchanged.grantedScopes).toEqual(['organizations:read', 'projects:read']);
    expect(exchanged.rawIdentityHints?.projectRefs).toEqual(['projref1234567890abcd']);

    const identity = await supabase.fetchIdentity({
      env,
      accessToken: exchanged.accessToken,
      tokenResponseMeta: { ...exchanged.rawIdentityHints, organizationSlug: 'acme-org' },
      fetchImpl: fetchMock,
    });
    expect(identity.id).toBe('org-uuid-1');
    expect(identity.metadata.organizationSlug).toBe('acme-org');

    expect(
      await supabase.revokeToken({
        env,
        accessToken: exchanged.accessToken,
        refreshToken: exchanged.refreshToken,
        fetchImpl: fetchMock,
      }),
    ).toBe('revoked');
  });

  it('Vercel adapter requires openid scope, validates PKCE S256, checks userinfo sub, rotates refresh token, and revokes via Basic auth', async () => {
    const vercel = getPluginProvider('vercel');
    const redirectUri = `${TEST_REDIRECT_BASE}&provider=vercel`;

    expect(() => vercel.validateRequestedScopes(['email'], env)).toThrow();
    expect(vercel.expectedIssuer).toBe('https://vercel.com');

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://api.vercel.com/login/oauth/token') {
        const body = String(init?.body);
        if (body.includes('grant_type=refresh_token')) {
          return jsonRes({
            access_token: 'vca_new',
            refresh_token: 'vcr_rotated',
            token_type: 'Bearer',
            expires_in: 3600,
            scope: 'openid email offline_access',
          });
        }
        return jsonRes({
          access_token: 'vca_initial',
          refresh_token: 'vcr_initial',
          token_type: 'Bearer',
          expires_in: 3600,
          scope: 'openid email offline_access',
        });
      }
      if (url === 'https://api.vercel.com/login/oauth/userinfo') {
        return jsonRes({
          sub: 'vc-user-123',
          preferred_username: 'builder',
          email: 'builder@example.com',
        });
      }
      if (url === 'https://api.vercel.com/login/oauth/token/revoke') {
        expect((init?.headers as Record<string, string>).Authorization).toMatch(/^Basic /);
        return jsonRes({}, 200);
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const exchanged = await vercel.exchangeCode({
      env,
      code: 'vc-code',
      codeVerifier: 'verifier-vc',
      redirectUri,
      requestedScopes: ['openid', 'email', 'offline_access'],
      fetchImpl: fetchMock,
    });
    const identity = await vercel.fetchIdentity({
      env,
      accessToken: exchanged.accessToken,
      fetchImpl: fetchMock,
    });
    expect(identity.id).toBe('vc-user-123');
    expect(identity.label).toBe('builder');

    const refreshed = await vercel.refreshToken({
      env,
      refreshToken: exchanged.refreshToken!,
      fetchImpl: fetchMock,
    });
    expect(refreshed.accessToken).toBe('vca_new');
    expect(refreshed.refreshToken).toBe('vcr_rotated');

    expect(
      await vercel.revokeToken({
        env,
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken,
        fetchImpl: fetchMock,
      }),
    ).toBe('revoked');
  });

  it('Linear adapter handles comma authorize scopes, array/string token scopes, GraphQL viewer identity, and RFC 7009 token revocation', async () => {
    const linear = getPluginProvider('linear');
    const redirectUri = `${TEST_REDIRECT_BASE}&provider=linear`;

    const authUrl = new URL(
      linear.buildAuthorizationUrl({
        env,
        redirectUri,
        state: 'state-ln-1',
        codeChallenge: 'challenge-ln-1',
        scopes: ['read', 'issues:create'],
      }),
    );
    expect(authUrl.searchParams.get('scope')).toBe('read,issues:create');

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://api.linear.app/oauth/token') {
        // Legacy array-of-strings scope format supported per Linear docs
        return jsonRes({
          access_token: 'lin_oauth_synthetic',
          refresh_token: 'lin_refresh_synthetic',
          token_type: 'Bearer',
          expires_in: 86399,
          scope: ['read', 'issues:create'],
        });
      }
      if (url === 'https://api.linear.app/graphql') {
        return jsonRes({
          data: {
            viewer: { id: 'ln-usr-1', displayName: 'Alex', email: 'alex@example.com' },
            organization: { id: 'ln-org-1', name: 'Acme', urlKey: 'acme' },
          },
        });
      }
      if (url === 'https://api.linear.app/oauth/revoke') {
        const body = String(init?.body);
        expect(body).toContain('token=lin_oauth_synthetic');
        expect(body).toContain('token_type_hint=access_token');
        return new Response(null, { status: 400 }); // already revoked
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const exchanged = await linear.exchangeCode({
      env,
      code: 'ln-code',
      codeVerifier: 'verifier-ln',
      redirectUri,
      requestedScopes: ['read', 'issues:create'],
      fetchImpl: fetchMock,
    });
    expect(exchanged.grantedScopes).toEqual(['read', 'issues:create']);

    const identity = await linear.fetchIdentity({
      env,
      accessToken: exchanged.accessToken,
      fetchImpl: fetchMock,
    });
    expect(identity.id).toBe('ln-usr-1');
    expect(identity.metadata.organizationKey).toBe('acme');

    expect(
      await linear.revokeToken({
        env,
        accessToken: exchanged.accessToken,
        refreshToken: exchanged.refreshToken,
        fetchImpl: fetchMock,
      }),
    ).toBe('already_revoked');
  });

  it('Figma adapter rejects deprecated files:read scope, cross-checks user_id_string against /v1/me, refreshes via /v1/oauth/refresh preserving refresh_token, and reports unsupported remote revocation', async () => {
    const figma = getPluginProvider('figma');
    const redirectUri = `${TEST_REDIRECT_BASE}&provider=figma`;

    expect(() => figma.validateRequestedScopes(['files:read'], env)).toThrow();
    expect(() => figma.validateRequestedScopes(['file_read'], env)).toThrow();

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://api.figma.com/v1/oauth/token') {
        expect((init?.headers as Record<string, string>).Authorization).toMatch(/^Basic /);
        return jsonRes({
          user_id_string: '99887766554433221100',
          access_token: 'figu_synthetic',
          refresh_token: 'figr_reusable',
          token_type: 'bearer',
          expires_in: 7776000,
        });
      }
      if (url === 'https://api.figma.com/v1/me') {
        return jsonRes({
          id: '99887766554433221100',
          handle: 'designer',
          email: 'design@example.com',
        });
      }
      if (url === 'https://api.figma.com/v1/oauth/refresh') {
        expect(String(init?.body)).toBe('refresh_token=figr_reusable');
        return jsonRes({
          access_token: 'figu_refreshed',
          token_type: 'bearer',
          expires_in: 7776000,
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const exchanged = await figma.exchangeCode({
      env,
      code: 'fg-code',
      codeVerifier: 'verifier-fg',
      redirectUri,
      requestedScopes: ['current_user:read', 'file_content:read'],
      fetchImpl: fetchMock,
    });
    expect(exchanged.scopesVerifiedByProvider).toBe(false);

    const identity = await figma.fetchIdentity({
      env,
      accessToken: exchanged.accessToken,
      tokenResponseMeta: exchanged.rawIdentityHints,
      fetchImpl: fetchMock,
    });
    expect(identity.id).toBe('99887766554433221100');

    // Account mix-up check: mismatched /v1/me id vs token user_id_string MUST fail
    const mismatchFetch = vi.fn(async () =>
      jsonRes({ id: 'different-user-id', handle: 'attacker' }),
    ) as unknown as typeof fetch;
    await expect(
      figma.fetchIdentity({
        env,
        accessToken: exchanged.accessToken,
        tokenResponseMeta: { userIdString: '99887766554433221100' },
        fetchImpl: mismatchFetch,
      }),
    ).rejects.toMatchObject({ code: 'IDENTITY_VERIFICATION_FAILED' });

    const refreshed = await figma.refreshToken({
      env,
      refreshToken: 'figr_reusable',
      fetchImpl: fetchMock,
    });
    expect(refreshed.accessToken).toBe('figu_refreshed');
    expect(refreshed.refreshToken).toBe('figr_reusable'); // reused non-rotating token

    expect(
      await figma.revokeToken({
        env,
        accessToken: 'figu_refreshed',
        refreshToken: 'figr_reusable',
        fetchImpl: fetchMock,
      }),
    ).toBe('unsupported');
  });

  it('sanitizes upstream error bodies so provider secrets or tokens never leak in thrown errors', async () => {
    const linear = getPluginProvider('linear');
    const secretCanary = 'ln-leak-canary-987654321';
    const failFetch = vi.fn(async () =>
      new Response(`Internal error with token ${secretCanary} and client_secret`, { status: 500 }),
    ) as unknown as typeof fetch;

    let errText = '';
    try {
      await linear.exchangeCode({
        env,
        code: 'c',
        codeVerifier: 'v',
        redirectUri: `${TEST_REDIRECT_BASE}&provider=linear`,
        requestedScopes: ['read'],
        fetchImpl: failFetch,
      });
    } catch (err) {
      errText = err instanceof Error ? `${err.message} ${JSON.stringify(err)}` : String(err);
    }
    expect(errText).not.toContain(secretCanary);
    expect(errText).not.toContain('ln-test-client-secret-canary');
  });
});

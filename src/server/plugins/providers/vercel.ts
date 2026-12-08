/**
 * Official Vercel Authorization Server API ("Sign in with Vercel" / Vercel Apps)
 * OAuth 2.0 + OIDC adapter.
 *
 * Verified against official Vercel Docs:
 * - https://vercel.com/docs/sign-in-with-vercel/authorization-server-api
 * - https://vercel.com/docs/sign-in-with-vercel/manage-from-dashboard
 *
 * Notable provider specifics:
 * - PKCE S256 (`code_challenge` + `code_challenge_method=S256`) is REQUIRED.
 * - `openid` scope is required to query `/login/oauth/userinfo`.
 * - Access tokens expire after 1 hour; refresh tokens expire after 30 days and
 *   ROTATE on every refresh.
 * - Revoking the access token via `POST /login/oauth/token/revoke` also revokes
 *   its paired refresh token.
 * - REST API resource permissions are configured on the Vercel App Manage page.
 */

import { PluginConnectionError } from '../connections/errors';
import type {
  EnvSource,
  ExchangedTokenSet,
  PluginOAuthProvider,
  PluginProviderDescriptor,
  RefreshedTokenSet,
  RemoteRevocationOutcome,
  VerifiedProviderIdentity,
} from '../connections/types';
import {
  assertPositiveTokenString,
  buildBasicAuthHeader,
  extractOAuthErrorToken,
  isRecord,
  parsePositiveIntSeconds,
  parseScopeList,
  providerFetchJson,
  requireClientCredentials,
  throwForTokenExchangeFailure,
  throwForTokenRefreshFailure,
  truncateSafeLabel,
} from './http';

const VERCEL_AUTHORIZE_URL = 'https://vercel.com/oauth/authorize';
const VERCEL_TOKEN_URL = 'https://api.vercel.com/login/oauth/token';
const VERCEL_REVOKE_URL = 'https://api.vercel.com/login/oauth/token/revoke';
const VERCEL_USERINFO_URL = 'https://api.vercel.com/login/oauth/userinfo';

const VERCEL_ALLOWED_SCOPES = ['openid', 'email', 'profile', 'offline_access'] as const;
const VERCEL_DEFAULT_SCOPES = ['openid', 'profile', 'email', 'offline_access'] as const;

function getVercelClientId(env: EnvSource): string | undefined {
  return env.KAVORA_PLUGIN_VERCEL_CLIENT_ID?.trim() || env.VERCEL_CLIENT_ID?.trim();
}

function getVercelClientSecret(env: EnvSource): string | undefined {
  return env.KAVORA_PLUGIN_VERCEL_CLIENT_SECRET?.trim() || env.VERCEL_CLIENT_SECRET?.trim();
}

function getCredentials(env: EnvSource): { clientId: string; clientSecret: string } {
  return requireClientCredentials('vercel', getVercelClientId(env), getVercelClientSecret(env));
}

export const vercelProvider: PluginOAuthProvider = {
  id: 'vercel',
  expectedIssuer: 'https://vercel.com',

  isConfigured(env: EnvSource): boolean {
    return Boolean(getVercelClientId(env) && getVercelClientSecret(env));
  },

  describe(env: EnvSource): PluginProviderDescriptor {
    return {
      id: 'vercel',
      displayName: 'Vercel',
      configured: this.isConfigured(env),
      // The adapter and the shared OAuth callback route are implemented; the
      // marketplace only disables Connect when this deployment has no OAuth
      // credentials, and explains exactly that in a tooltip.
      implemented: true,
      connectionMode: 'oauth',
      authFlow: 'oauth2_authorization_code',
      appModel: 'oidc_oauth_app',
      pkceSupported: true,
      pkceRequired: true,
      pkceMethod: 'S256',
      scopeModel: 'oidc_plus_app_permissions',
      defaultScopes: [...VERCEL_DEFAULT_SCOPES],
      allowedScopes: [...VERCEL_ALLOWED_SCOPES],
      refreshSupported: true,
      refreshTokenRotates: true,
      remoteRevocationSupported: true,
      remoteRevocationStability: 'stable',
      manualRevocationUrl: 'https://vercel.com/account/tokens',
      authorizationCodeTtlSeconds: null,
      defaultAccessTokenTtlSeconds: 3_600,
      notes:
        'Vercel Apps require PKCE S256 and `openid` scope. Access tokens expire after 1 hour; 30-day refresh tokens rotate on every refresh. REST API resource permissions are configured in the Vercel App dashboard.',
    };
  },

  validateRequestedScopes(scopes: readonly string[] | undefined): string[] {
    if (scopes === undefined) return [...VERCEL_DEFAULT_SCOPES];
    const allowed = new Set<string>(VERCEL_ALLOWED_SCOPES);
    const deduped = [...new Set(scopes.map((s) => s.trim()).filter(Boolean))];
    for (const scope of deduped) {
      if (!allowed.has(scope)) {
        throw new PluginConnectionError(
          'INVALID_SCOPE',
          'Vercel OAuth only permits openid, email, profile, and offline_access scopes.',
          { status: 400, provider: 'vercel' },
        );
      }
    }
    if (!deduped.includes('openid')) {
      throw new PluginConnectionError(
        'INVALID_SCOPE',
        'Vercel OAuth requires the openid scope for account identity verification.',
        { status: 400, provider: 'vercel' },
      );
    }
    return deduped;
  },

  buildAuthorizationUrl({ env, redirectUri, state, codeChallenge, scopes, options }) {
    const { clientId } = getCredentials(env);
    const url = new URL(VERCEL_AUTHORIZE_URL);
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    if (scopes.length > 0) {
      url.searchParams.set('scope', scopes.join(' '));
    }
    if (options?.prompt === 'consent' || options?.prompt === 'login') {
      url.searchParams.set('prompt', options.prompt);
    }
    return url.toString();
  },

  async exchangeCode({
    env,
    code,
    codeVerifier,
    redirectUri,
    requestedScopes,
    signal,
    fetchImpl,
  }): Promise<ExchangedTokenSet> {
    const { clientId, clientSecret } = getCredentials(env);
    const authHeader = buildBasicAuthHeader(clientId, clientSecret, 'vercel');
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      code_verifier: codeVerifier,
      redirect_uri: redirectUri,
    });

    const res = await providerFetchJson({
      provider: 'vercel',
      url: VERCEL_TOKEN_URL,
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
      signal,
      fetchImpl,
    });

    const oauthError = extractOAuthErrorToken(res.json);
    if (!res.ok || oauthError) {
      throwForTokenExchangeFailure('vercel', res.status, oauthError);
    }
    if (!isRecord(res.json)) {
      throw new PluginConnectionError(
        'PROVIDER_UNAVAILABLE',
        'Vercel returned an invalid token payload.',
        { status: 502, provider: 'vercel' },
      );
    }

    const accessToken = assertPositiveTokenString(res.json.access_token, 'vercel', 'access token');
    const refreshToken =
      typeof res.json.refresh_token === 'string' && res.json.refresh_token.trim().length > 0
        ? res.json.refresh_token.trim()
        : null;
    const rawScopes = parseScopeList(res.json.scope);

    if (rawScopes.length > 0 && !rawScopes.includes('openid')) {
      throw new PluginConnectionError(
        'INSUFFICIENT_SCOPE',
        'Vercel authorization did not grant the required openid scope.',
        { status: 400, provider: 'vercel', requiresReauth: true },
      );
    }

    return {
      accessToken,
      refreshToken,
      tokenType: typeof res.json.token_type === 'string' ? res.json.token_type : 'Bearer',
      expiresInSeconds: parsePositiveIntSeconds(res.json.expires_in),
      refreshTokenExpiresInSeconds: refreshToken ? 30 * 24 * 60 * 60 : null,
      grantedScopes: rawScopes.length > 0 ? rawScopes : [...requestedScopes],
      scopesVerifiedByProvider: rawScopes.length > 0,
    };
  },

  async refreshToken({ env, refreshToken, signal, fetchImpl }): Promise<RefreshedTokenSet> {
    const { clientId, clientSecret } = getCredentials(env);
    const authHeader = buildBasicAuthHeader(clientId, clientSecret, 'vercel');
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });

    const res = await providerFetchJson({
      provider: 'vercel',
      url: VERCEL_TOKEN_URL,
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
      signal,
      fetchImpl,
    });

    const oauthError = extractOAuthErrorToken(res.json);
    if (!res.ok || oauthError) {
      throwForTokenRefreshFailure('vercel', res.status, oauthError);
    }
    if (!isRecord(res.json)) {
      throw new PluginConnectionError(
        'PROVIDER_UNAVAILABLE',
        'Vercel returned an invalid refresh payload.',
        { status: 502, provider: 'vercel' },
      );
    }

    const accessToken = assertPositiveTokenString(res.json.access_token, 'vercel', 'access token');
    const rotatedRefresh =
      typeof res.json.refresh_token === 'string' && res.json.refresh_token.trim().length > 0
        ? res.json.refresh_token.trim()
        : refreshToken;
    const scopes = parseScopeList(res.json.scope);

    return {
      accessToken,
      refreshToken: rotatedRefresh,
      expiresInSeconds: parsePositiveIntSeconds(res.json.expires_in),
      refreshTokenExpiresInSeconds: 30 * 24 * 60 * 60,
      grantedScopes: scopes.length > 0 ? scopes : null,
    };
  },

  async fetchIdentity({ accessToken, signal, fetchImpl }): Promise<VerifiedProviderIdentity> {
    const res = await providerFetchJson({
      provider: 'vercel',
      url: VERCEL_USERINFO_URL,
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      signal,
      fetchImpl,
    });

    if (res.status === 401) {
      throw new PluginConnectionError(
        'CONNECTION_REVOKED',
        'Vercel rejected the access token as unauthorized or revoked.',
        { status: 401, provider: 'vercel', requiresReauth: true },
      );
    }
    if (res.status === 429) {
      throw new PluginConnectionError(
        'PROVIDER_RATE_LIMITED',
        'Vercel rate-limited identity verification. Please try again shortly.',
        { status: 502, provider: 'vercel' },
      );
    }
    if (!res.ok || !isRecord(res.json)) {
      throw new PluginConnectionError(
        'IDENTITY_VERIFICATION_FAILED',
        'Could not verify the authorized Vercel account.',
        { status: 502, provider: 'vercel' },
      );
    }

    const id = truncateSafeLabel(res.json.sub);
    if (!id) {
      throw new PluginConnectionError(
        'IDENTITY_VERIFICATION_FAILED',
        'Vercel userinfo response omitted the subject identifier.',
        { status: 502, provider: 'vercel' },
      );
    }

    const username = truncateSafeLabel(res.json.preferred_username);
    const name = truncateSafeLabel(res.json.name);
    const email = truncateSafeLabel(res.json.email, 320);

    return {
      id,
      label: username ?? name,
      email,
      metadata: {
        ...(username ? { username } : {}),
        ...(typeof res.json.email_verified === 'boolean'
          ? { emailVerified: res.json.email_verified }
          : {}),
      },
    };
  },

  async revokeToken({
    env,
    accessToken,
    refreshToken,
    signal,
    fetchImpl,
  }): Promise<RemoteRevocationOutcome> {
    const tokenToRevoke = accessToken ?? refreshToken;
    if (!tokenToRevoke) return 'skipped';
    const { clientId, clientSecret } = getCredentials(env);
    const authHeader = buildBasicAuthHeader(clientId, clientSecret, 'vercel');

    try {
      const res = await providerFetchJson({
        provider: 'vercel',
        url: VERCEL_REVOKE_URL,
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: new URLSearchParams({ token: tokenToRevoke }).toString(),
        signal,
        fetchImpl,
        allowEmptyBody: true,
      });

      if (res.ok) return 'revoked';
      if (res.status === 400 || res.status === 404) return 'already_revoked';
      return 'failed';
    } catch {
      return 'failed';
    }
  },
};

/**
 * Official Linear OAuth 2.0 adapter (user-actor authorization code flow + PKCE S256).
 *
 * Verified against official Linear Developers Docs:
 * - https://linear.app/developers/oauth-2-0-authentication
 *
 * Notable provider specifics:
 * - All OAuth2 applications migrated to rotating refresh tokens on April 1, 2026:
 *   access tokens live 24 hours (`86399` s) and refresh tokens live 30 days and
 *   rotate on every refresh.
 * - Authorize `scope` is comma-separated (default least-privilege: `read`).
 * - Token response `scope` is normally space-separated string, or string array
 *   on apps created prior to Dec 1, 2023.
 * - Identity is verified via GraphQL `POST https://api.linear.app/graphql`.
 * - Revocation calls `POST https://api.linear.app/oauth/revoke` with RFC 7009
 *   `token` + `token_type_hint` form fields (`200` revoked, `400` already revoked).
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

const LINEAR_AUTHORIZE_URL = 'https://linear.app/oauth/authorize';
const LINEAR_TOKEN_URL = 'https://api.linear.app/oauth/token';
const LINEAR_REVOKE_URL = 'https://api.linear.app/oauth/revoke';
const LINEAR_GRAPHQL_URL = 'https://api.linear.app/graphql';

const LINEAR_ALLOWED_SCOPES = [
  'read',
  'write',
  'issues:create',
  'comments:create',
  'timeSchedule:write',
  'admin',
  'customer:read',
  'customer:write',
  'initiative:read',
  'initiative:write',
] as const;

const LINEAR_DEFAULT_SCOPES = ['read'] as const;

const VIEWER_IDENTITY_QUERY =
  'query KavoraViewerIdentity { viewer { id name displayName email } organization { id name urlKey } }';

function getCredentials(env: EnvSource): { clientId: string; clientSecret: string } {
  return requireClientCredentials(
    'linear',
    env.KAVORA_PLUGIN_LINEAR_CLIENT_ID,
    env.KAVORA_PLUGIN_LINEAR_CLIENT_SECRET,
  );
}

export const linearProvider: PluginOAuthProvider = {
  id: 'linear',

  isConfigured(env: EnvSource): boolean {
    return Boolean(
      env.KAVORA_PLUGIN_LINEAR_CLIENT_ID?.trim() && env.KAVORA_PLUGIN_LINEAR_CLIENT_SECRET?.trim(),
    );
  },

  describe(env: EnvSource): PluginProviderDescriptor {
    return {
      id: 'linear',
      displayName: 'Linear',
      configured: this.isConfigured(env),
      // The adapter and the shared OAuth callback route are implemented; the
      // marketplace only disables Connect when this deployment has no OAuth
      // credentials, and explains exactly that in a tooltip.
      implemented: true,
      connectionMode: 'oauth',
      authFlow: 'oauth2_authorization_code',
      appModel: 'oauth2_app',
      pkceSupported: true,
      pkceRequired: false,
      pkceMethod: 'S256',
      scopeModel: 'oauth_scopes',
      defaultScopes: [...LINEAR_DEFAULT_SCOPES],
      allowedScopes: [...LINEAR_ALLOWED_SCOPES],
      refreshSupported: true,
      refreshTokenRotates: true,
      remoteRevocationSupported: true,
      remoteRevocationStability: 'stable',
      manualRevocationUrl: 'https://linear.app/settings/account/security',
      authorizationCodeTtlSeconds: null,
      defaultAccessTokenTtlSeconds: 86_399,
      notes:
        'Linear OAuth 2.0 issues 24-hour access tokens and 30-day rotating refresh tokens (migrated April 1, 2026). Authorize scopes are comma-separated; defaults to least-privilege `read`.',
    };
  },

  validateRequestedScopes(scopes: readonly string[] | undefined): string[] {
    if (scopes === undefined) return [...LINEAR_DEFAULT_SCOPES];
    const allowed = new Set<string>(LINEAR_ALLOWED_SCOPES);
    const deduped = [...new Set(scopes.map((s) => s.trim()).filter(Boolean))];
    if (deduped.length === 0) {
      throw new PluginConnectionError(
        'INVALID_SCOPE',
        'Linear OAuth requires at least one scope (for example read).',
        { status: 400, provider: 'linear' },
      );
    }
    for (const scope of deduped) {
      if (!allowed.has(scope)) {
        throw new PluginConnectionError(
          'INVALID_SCOPE',
          'One or more requested Linear OAuth scopes are not permitted.',
          { status: 400, provider: 'linear' },
        );
      }
    }
    return deduped;
  },

  buildAuthorizationUrl({ env, redirectUri, state, codeChallenge, scopes }) {
    const { clientId } = getCredentials(env);
    const url = new URL(LINEAR_AUTHORIZE_URL);
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('state', state);
    url.searchParams.set('scope', scopes.join(','));
    url.searchParams.set('code_challenge', codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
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
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      client_secret: clientSecret,
      code_verifier: codeVerifier,
    });

    const res = await providerFetchJson({
      provider: 'linear',
      url: LINEAR_TOKEN_URL,
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
      signal,
      fetchImpl,
    });

    const oauthError = extractOAuthErrorToken(res.json);
    if (!res.ok || oauthError) {
      throwForTokenExchangeFailure('linear', res.status, oauthError);
    }
    if (!isRecord(res.json)) {
      throw new PluginConnectionError(
        'PROVIDER_UNAVAILABLE',
        'Linear returned an invalid token payload.',
        { status: 502, provider: 'linear' },
      );
    }

    const accessToken = assertPositiveTokenString(res.json.access_token, 'linear', 'access token');
    const refreshToken =
      typeof res.json.refresh_token === 'string' && res.json.refresh_token.trim().length > 0
        ? res.json.refresh_token.trim()
        : null;
    const rawScopes = parseScopeList(res.json.scope);

    if (rawScopes.length > 0 && requestedScopes.length > 0) {
      const grantedSet = new Set(rawScopes);
      const missingRequired = requestedScopes.some(
        (scope) => !grantedSet.has(scope) && !(scope === 'read' && grantedSet.has('write')),
      );
      if (missingRequired) {
        throw new PluginConnectionError(
          'INSUFFICIENT_SCOPE',
          'Linear authorization did not include all requested scopes.',
          { status: 400, provider: 'linear', requiresReauth: true },
        );
      }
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
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    });

    const res = await providerFetchJson({
      provider: 'linear',
      url: LINEAR_TOKEN_URL,
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
      signal,
      fetchImpl,
    });

    const oauthError = extractOAuthErrorToken(res.json);
    if (!res.ok || oauthError) {
      throwForTokenRefreshFailure('linear', res.status, oauthError);
    }
    if (!isRecord(res.json)) {
      throw new PluginConnectionError(
        'PROVIDER_UNAVAILABLE',
        'Linear returned an invalid refresh payload.',
        { status: 502, provider: 'linear' },
      );
    }

    const accessToken = assertPositiveTokenString(res.json.access_token, 'linear', 'access token');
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
      provider: 'linear',
      url: LINEAR_GRAPHQL_URL,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ query: VIEWER_IDENTITY_QUERY }),
      signal,
      fetchImpl,
    });

    if (res.status === 401) {
      throw new PluginConnectionError(
        'CONNECTION_REVOKED',
        'Linear rejected the access token as unauthorized or revoked.',
        { status: 401, provider: 'linear', requiresReauth: true },
      );
    }
    if (res.status === 429) {
      throw new PluginConnectionError(
        'PROVIDER_RATE_LIMITED',
        'Linear rate-limited identity verification. Please try again shortly.',
        { status: 502, provider: 'linear' },
      );
    }
    if (!res.ok || !isRecord(res.json) || !isRecord(res.json.data)) {
      throw new PluginConnectionError(
        'IDENTITY_VERIFICATION_FAILED',
        'Could not verify the authorized Linear account.',
        { status: 502, provider: 'linear' },
      );
    }

    const viewer = isRecord(res.json.data.viewer) ? res.json.data.viewer : null;
    const org = isRecord(res.json.data.organization) ? res.json.data.organization : null;
    const id = viewer ? truncateSafeLabel(viewer.id) : null;
    if (!id) {
      throw new PluginConnectionError(
        'IDENTITY_VERIFICATION_FAILED',
        'Linear viewer response omitted the account identifier.',
        { status: 502, provider: 'linear' },
      );
    }

    const displayName = viewer ? truncateSafeLabel(viewer.displayName) : null;
    const name = viewer ? truncateSafeLabel(viewer.name) : null;
    const email = viewer ? truncateSafeLabel(viewer.email, 320) : null;
    const orgId = org ? truncateSafeLabel(org.id) : null;
    const orgName = org ? truncateSafeLabel(org.name) : null;
    const orgKey = org ? truncateSafeLabel(org.urlKey) : null;

    return {
      id,
      label: displayName ?? name,
      email,
      metadata: {
        ...(orgId ? { organizationId: orgId } : {}),
        ...(orgName ? { organizationName: orgName } : {}),
        ...(orgKey ? { organizationKey: orgKey } : {}),
      },
    };
  },

  async revokeToken({
    accessToken,
    refreshToken,
    signal,
    fetchImpl,
  }): Promise<RemoteRevocationOutcome> {
    const token = accessToken ?? refreshToken;
    if (!token) return 'skipped';
    const tokenTypeHint = accessToken ? 'access_token' : 'refresh_token';

    try {
      const res = await providerFetchJson({
        provider: 'linear',
        url: LINEAR_REVOKE_URL,
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: new URLSearchParams({
          token,
          token_type_hint: tokenTypeHint,
        }).toString(),
        signal,
        fetchImpl,
        allowEmptyBody: true,
      });

      if (res.status === 200 || res.status === 204) return 'revoked';
      if (res.status === 400 || res.status === 401) return 'already_revoked';
      return 'failed';
    } catch {
      return 'failed';
    }
  },
};

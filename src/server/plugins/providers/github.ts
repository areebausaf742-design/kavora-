/**
 * Official GitHub OAuth 2.0 adapter (GitHub App user-to-server preferred;
 * legacy OAuth App supported via `KAVORA_PLUGIN_GITHUB_APP_TYPE=oauth_app`).
 *
 * Verified against official GitHub Docs:
 * - https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app
 * - https://docs.github.com/en/rest/apps/oauth-applications
 *
 * Notable provider specifics:
 * - GitHub Apps control permissions on the App itself; the ONLY supported OAuth
 *   `scope` parameter is `offline_access` (which requests expiring 8h user
 *   tokens + 6-month rotating refresh tokens).
 * - `POST https://github.com/login/oauth/access_token` can return HTTP 200 OK
 *   with `{ "error": "bad_verification_code" | "bad_refresh_token" }`. Always
 *   inspect `json.error` even when `response.ok === true`.
 * - Revocation deletes the entire app grant via HTTP Basic auth to
 *   `DELETE https://api.github.com/applications/{client_id}/grant`.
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

const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
const GITHUB_USER_URL = 'https://api.github.com/user';
const GITHUB_API_VERSION = '2026-03-10';

const GITHUB_APP_ALLOWED_SCOPES = ['offline_access'] as const;
const GITHUB_APP_DEFAULT_SCOPES = ['offline_access'] as const;

const GITHUB_OAUTH_APP_ALLOWED_SCOPES = [
  'read:user',
  'user:email',
  'public_repo',
  'repo',
  'read:org',
  'offline_access',
] as const;
const GITHUB_OAUTH_APP_DEFAULT_SCOPES = ['read:user', 'user:email'] as const;

type GitHubAppType = 'github_app' | 'oauth_app';

function resolveAppType(env: EnvSource): GitHubAppType {
  const raw = env.KAVORA_PLUGIN_GITHUB_APP_TYPE?.trim().toLowerCase();
  return raw === 'oauth_app' ? 'oauth_app' : 'github_app';
}

function getGithubClientId(env: EnvSource): string | undefined {
  return env.KAVORA_PLUGIN_GITHUB_CLIENT_ID?.trim() || env.GITHUB_CLIENT_ID?.trim();
}

function getGithubClientSecret(env: EnvSource): string | undefined {
  return env.KAVORA_PLUGIN_GITHUB_CLIENT_SECRET?.trim() || env.GITHUB_CLIENT_SECRET?.trim();
}

function getCredentials(env: EnvSource): { clientId: string; clientSecret: string } {
  return requireClientCredentials('github', getGithubClientId(env), getGithubClientSecret(env));
}

export const githubProvider: PluginOAuthProvider = {
  id: 'github',

  isConfigured(env: EnvSource): boolean {
    return Boolean(getGithubClientId(env) && getGithubClientSecret(env));
  },

  describe(env: EnvSource): PluginProviderDescriptor {
    const appType = resolveAppType(env);
    const isGitHubApp = appType === 'github_app';
    return {
      id: 'github',
      displayName: 'GitHub',
      configured: this.isConfigured(env),
      implemented: true,
      connectionMode: 'oauth',
      authFlow: 'oauth2_authorization_code',
      appModel: appType,
      pkceSupported: true,
      pkceRequired: false,
      pkceMethod: 'S256',
      scopeModel: isGitHubApp ? 'app_permissions_only' : 'oauth_scopes',
      defaultScopes: isGitHubApp
        ? [...GITHUB_APP_DEFAULT_SCOPES]
        : [...GITHUB_OAUTH_APP_DEFAULT_SCOPES],
      allowedScopes: isGitHubApp
        ? [...GITHUB_APP_ALLOWED_SCOPES]
        : [...GITHUB_OAUTH_APP_ALLOWED_SCOPES],
      refreshSupported: true,
      refreshTokenRotates: true,
      remoteRevocationSupported: true,
      remoteRevocationStability: 'stable',
      manualRevocationUrl: isGitHubApp
        ? 'https://github.com/settings/apps/authorizations'
        : 'https://github.com/settings/applications',
      authorizationCodeTtlSeconds: 600,
      defaultAccessTokenTtlSeconds: isGitHubApp ? 28_800 : null,
      notes: isGitHubApp
        ? 'GitHub App permissions are configured on the App itself. Only offline_access is supported as an OAuth scope parameter to request expiring 8-hour user tokens and 6-month refresh tokens.'
        : 'GitHub OAuth App mode uses coarse-grained OAuth scopes. Source code access cannot be scoped read-only on OAuth Apps; prefer a GitHub App for fine-grained least privilege.',
    };
  },

  validateRequestedScopes(scopes: readonly string[] | undefined, env: EnvSource): string[] {
    const appType = resolveAppType(env);
    const isGitHubApp = appType === 'github_app';
    const defaults = isGitHubApp ? GITHUB_APP_DEFAULT_SCOPES : GITHUB_OAUTH_APP_DEFAULT_SCOPES;
    const allowed = new Set<string>(
      isGitHubApp ? GITHUB_APP_ALLOWED_SCOPES : GITHUB_OAUTH_APP_ALLOWED_SCOPES,
    );

    if (scopes === undefined) return [...defaults];
    const deduped = [...new Set(scopes.map((s) => s.trim()).filter(Boolean))];
    for (const scope of deduped) {
      if (!allowed.has(scope)) {
        throw new PluginConnectionError(
          'INVALID_SCOPE',
          isGitHubApp
            ? 'GitHub App authorization only accepts the offline_access scope; fine-grained permissions are configured on the GitHub App.'
            : 'One or more requested GitHub OAuth scopes are not permitted.',
          { status: 400, provider: 'github' },
        );
      }
    }
    if (!isGitHubApp && deduped.length === 0) {
      throw new PluginConnectionError(
        'INVALID_SCOPE',
        'GitHub OAuth App authorization requires at least one scope (for example read:user).',
        { status: 400, provider: 'github' },
      );
    }
    return deduped;
  },

  buildAuthorizationUrl({ env, redirectUri, state, codeChallenge, scopes }) {
    const { clientId } = getCredentials(env);
    const url = new URL(GITHUB_AUTHORIZE_URL);
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    if (scopes.length > 0) {
      url.searchParams.set('scope', scopes.join(' '));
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
    const body = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    });

    const res = await providerFetchJson({
      provider: 'github',
      url: GITHUB_TOKEN_URL,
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
      throwForTokenExchangeFailure('github', res.status, oauthError);
    }
    if (!isRecord(res.json)) {
      throw new PluginConnectionError(
        'PROVIDER_UNAVAILABLE',
        'GitHub returned an invalid token payload.',
        {
          status: 502,
          provider: 'github',
        },
      );
    }

    const accessToken = assertPositiveTokenString(res.json.access_token, 'github', 'access token');
    const refreshToken =
      typeof res.json.refresh_token === 'string' && res.json.refresh_token.trim().length > 0
        ? res.json.refresh_token.trim()
        : null;
    const rawScopes = parseScopeList(res.json.scope);
    const appType = resolveAppType(env);

    // For OAuth Apps, verify user/org granted the required read:user scope if requested.
    if (appType === 'oauth_app' && requestedScopes.includes('read:user')) {
      const hasReadUser = rawScopes.includes('read:user') || rawScopes.includes('user');
      if (!hasReadUser) {
        throw new PluginConnectionError(
          'INSUFFICIENT_SCOPE',
          'GitHub did not grant the required read:user scope.',
          { status: 400, provider: 'github', requiresReauth: true },
        );
      }
    }

    return {
      accessToken,
      refreshToken,
      tokenType: typeof res.json.token_type === 'string' ? res.json.token_type : 'bearer',
      expiresInSeconds: parsePositiveIntSeconds(res.json.expires_in),
      refreshTokenExpiresInSeconds: parsePositiveIntSeconds(res.json.refresh_token_expires_in),
      grantedScopes: rawScopes.length > 0 ? rawScopes : [...requestedScopes],
      scopesVerifiedByProvider:
        typeof res.json.scope === 'string' && res.json.scope.trim().length > 0,
      rawIdentityHints: { appType },
    };
  },

  async refreshToken({ env, refreshToken, signal, fetchImpl }): Promise<RefreshedTokenSet> {
    const { clientId, clientSecret } = getCredentials(env);
    const body = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });

    const res = await providerFetchJson({
      provider: 'github',
      url: GITHUB_TOKEN_URL,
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
      throwForTokenRefreshFailure('github', res.status, oauthError);
    }
    if (!isRecord(res.json)) {
      throw new PluginConnectionError(
        'PROVIDER_UNAVAILABLE',
        'GitHub returned an invalid refresh payload.',
        {
          status: 502,
          provider: 'github',
        },
      );
    }

    const accessToken = assertPositiveTokenString(res.json.access_token, 'github', 'access token');
    const nextRefresh =
      typeof res.json.refresh_token === 'string' && res.json.refresh_token.trim().length > 0
        ? res.json.refresh_token.trim()
        : refreshToken;
    const scopes = parseScopeList(res.json.scope);

    return {
      accessToken,
      refreshToken: nextRefresh,
      expiresInSeconds: parsePositiveIntSeconds(res.json.expires_in),
      refreshTokenExpiresInSeconds: parsePositiveIntSeconds(res.json.refresh_token_expires_in),
      grantedScopes: scopes.length > 0 ? scopes : null,
    };
  },

  async fetchIdentity({
    env,
    accessToken,
    tokenResponseMeta,
    signal,
    fetchImpl,
  }): Promise<VerifiedProviderIdentity> {
    const res = await providerFetchJson({
      provider: 'github',
      url: GITHUB_USER_URL,
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': GITHUB_API_VERSION,
      },
      signal,
      fetchImpl,
    });

    if (res.status === 401) {
      throw new PluginConnectionError(
        'CONNECTION_REVOKED',
        'GitHub rejected the access token as unauthorized or revoked.',
        { status: 401, provider: 'github', requiresReauth: true },
      );
    }
    if (res.status === 429) {
      throw new PluginConnectionError(
        'PROVIDER_RATE_LIMITED',
        'GitHub rate-limited identity verification. Please try again shortly.',
        { status: 502, provider: 'github' },
      );
    }
    if (!res.ok || !isRecord(res.json)) {
      throw new PluginConnectionError(
        'IDENTITY_VERIFICATION_FAILED',
        'Could not verify the authorized GitHub account.',
        { status: 502, provider: 'github' },
      );
    }

    const rawId = res.json.id;
    const id =
      typeof rawId === 'number' && Number.isSafeInteger(rawId) && rawId > 0
        ? String(rawId)
        : typeof rawId === 'string' && rawId.trim().length > 0
          ? rawId.trim()
          : '';
    if (!id) {
      throw new PluginConnectionError(
        'IDENTITY_VERIFICATION_FAILED',
        'GitHub did not return a valid account identifier.',
        { status: 502, provider: 'github' },
      );
    }

    const login = truncateSafeLabel(res.json.login);
    const name = truncateSafeLabel(res.json.name);
    const email = truncateSafeLabel(res.json.email, 320);
    const appType =
      tokenResponseMeta?.appType === 'oauth_app' || tokenResponseMeta?.appType === 'github_app'
        ? tokenResponseMeta.appType
        : resolveAppType(env);

    return {
      id,
      label: login ?? name,
      email,
      metadata: {
        appType,
        ...(login ? { login } : {}),
        ...(name ? { name } : {}),
      },
    };
  },

  async revokeToken({ env, accessToken, signal, fetchImpl }): Promise<RemoteRevocationOutcome> {
    if (!accessToken) return 'skipped';
    const { clientId, clientSecret } = getCredentials(env);
    const authHeader = buildBasicAuthHeader(clientId, clientSecret, 'github');

    try {
      const res = await providerFetchJson({
        provider: 'github',
        url: `https://api.github.com/applications/${encodeURIComponent(clientId)}/grant`,
        method: 'DELETE',
        headers: {
          Authorization: authHeader,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'X-GitHub-Api-Version': GITHUB_API_VERSION,
        },
        body: JSON.stringify({ access_token: accessToken }),
        signal,
        fetchImpl,
        allowEmptyBody: true,
      });

      if (res.status === 204 || res.status === 200) return 'revoked';
      if (res.status === 404 || res.status === 422) return 'already_revoked';
      return 'failed';
    } catch {
      return 'failed';
    }
  },
};

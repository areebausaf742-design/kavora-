/**
 * Official Figma REST API OAuth 2.0 adapter (granular scopes + PKCE S256).
 *
 * Verified against official Figma Developer Docs:
 * - https://developers.figma.com/docs/rest-api/oauth-apps/
 * - https://developers.figma.com/docs/rest-api/republish-oauth-apps/
 * - https://developers.figma.com/docs/rest-api/changelog/
 *
 * Notable provider specifics:
 * - Authorization codes expire **30 seconds** after issuance.
 * - Legacy `files:read` and `file_read` scopes are deprecated and explicitly
 *   rejected; only granular scopes (including `current_user:read` for identity
 *   verification via `GET /v1/me`) are allowed.
 * - Token exchange uses HTTP Basic auth + `application/x-www-form-urlencoded`
 *   to `POST https://api.figma.com/v1/oauth/token` and returns `user_id_string`
 *   (numeric `user_id` is deprecated due to JS safe-integer overflow).
 * - Token exchange does NOT echo `scope` in the JSON payload.
 * - Token refresh uses `POST https://api.figma.com/v1/oauth/refresh` with HTTP
 *   Basic auth and `refresh_token=...`; Figma refresh tokens are reusable and
 *   non-rotating (and refreshing invalidates the previous access token).
 *   (Note: Figma's changelog documents a parallel migration toward `/v1/oauth/token`.)
 * - Figma exposes NO public OAuth revocation API endpoint; disconnecting clears
 *   encrypted tokens locally and returns `remoteRevocation: 'unsupported'`.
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
  providerFetchJson,
  requireClientCredentials,
  throwForTokenExchangeFailure,
  throwForTokenRefreshFailure,
  truncateSafeLabel,
} from './http';

const FIGMA_AUTHORIZE_URL = 'https://www.figma.com/oauth';
const FIGMA_TOKEN_URL = 'https://api.figma.com/v1/oauth/token';
const FIGMA_REFRESH_URL = 'https://api.figma.com/v1/oauth/refresh';
const FIGMA_ME_URL = 'https://api.figma.com/v1/me';

const FIGMA_DEPRECATED_SCOPES = new Set(['files:read', 'file_read']);

const FIGMA_ALLOWED_SCOPES = [
  'current_user:read',
  'file_content:read',
  'file_metadata:read',
  'file_comments:read',
  'file_comments:write',
  'file_versions:read',
  'file_dev_resources:read',
  'file_dev_resources:write',
  'file_variables:read',
  'file_variables:write',
  'library_assets:read',
  'library_content:read',
  'projects:read',
  'selections:read',
  'team_library_content:read',
  'webhooks:read',
  'webhooks:write',
] as const;

const FIGMA_DEFAULT_SCOPES = [
  'current_user:read',
  'file_metadata:read',
  'file_content:read',
] as const;

function getCredentials(env: EnvSource): { clientId: string; clientSecret: string } {
  return requireClientCredentials(
    'figma',
    env.KAVORA_PLUGIN_FIGMA_CLIENT_ID,
    env.KAVORA_PLUGIN_FIGMA_CLIENT_SECRET,
  );
}

export const figmaProvider: PluginOAuthProvider = {
  id: 'figma',

  isConfigured(env: EnvSource): boolean {
    return Boolean(
      env.KAVORA_PLUGIN_FIGMA_CLIENT_ID?.trim() && env.KAVORA_PLUGIN_FIGMA_CLIENT_SECRET?.trim(),
    );
  },

  describe(env: EnvSource): PluginProviderDescriptor {
    return {
      id: 'figma',
      displayName: 'Figma',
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
      defaultScopes: [...FIGMA_DEFAULT_SCOPES],
      allowedScopes: [...FIGMA_ALLOWED_SCOPES],
      refreshSupported: true,
      refreshTokenRotates: false,
      remoteRevocationSupported: false,
      remoteRevocationStability: 'unsupported',
      manualRevocationUrl: 'https://www.figma.com/settings',
      authorizationCodeTtlSeconds: 30,
      defaultAccessTokenTtlSeconds: 7_776_000, // 90 days
      notes:
        'Figma authorization codes expire 30 seconds after consent. Legacy files:read/file_read scopes are deprecated and rejected in favor of granular scopes. Must be opened in a standard browser (WebViews are unsupported). Figma exposes no public OAuth revocation API; disconnecting removes encrypted tokens from Kavora only.',
    };
  },

  validateRequestedScopes(scopes: readonly string[] | undefined): string[] {
    if (scopes === undefined) return [...FIGMA_DEFAULT_SCOPES];
    const allowed = new Set<string>(FIGMA_ALLOWED_SCOPES);
    const deduped = [...new Set(scopes.map((s) => s.trim()).filter(Boolean))];
    for (const scope of deduped) {
      if (FIGMA_DEPRECATED_SCOPES.has(scope)) {
        throw new PluginConnectionError(
          'INVALID_SCOPE',
          'Legacy Figma scopes files:read and file_read are deprecated; request granular scopes such as current_user:read and file_content:read.',
          { status: 400, provider: 'figma' },
        );
      }
      if (!allowed.has(scope)) {
        throw new PluginConnectionError(
          'INVALID_SCOPE',
          'One or more requested Figma OAuth scopes are not permitted.',
          { status: 400, provider: 'figma' },
        );
      }
    }
    if (!deduped.includes('current_user:read')) {
      throw new PluginConnectionError(
        'INVALID_SCOPE',
        'Figma OAuth requires current_user:read to verify account identity via /v1/me.',
        { status: 400, provider: 'figma' },
      );
    }
    return deduped;
  },

  buildAuthorizationUrl({ env, redirectUri, state, codeChallenge, scopes }) {
    const { clientId } = getCredentials(env);
    const url = new URL(FIGMA_AUTHORIZE_URL);
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('scope', scopes.join(' '));
    url.searchParams.set('state', state);
    url.searchParams.set('response_type', 'code');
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
    const authHeader = buildBasicAuthHeader(clientId, clientSecret, 'figma');
    const body = new URLSearchParams({
      redirect_uri: redirectUri,
      code,
      grant_type: 'authorization_code',
      code_verifier: codeVerifier,
    });

    const res = await providerFetchJson({
      provider: 'figma',
      url: FIGMA_TOKEN_URL,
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
      throwForTokenExchangeFailure('figma', res.status, oauthError);
    }
    if (!isRecord(res.json)) {
      throw new PluginConnectionError(
        'PROVIDER_UNAVAILABLE',
        'Figma returned an invalid token payload.',
        { status: 502, provider: 'figma' },
      );
    }

    const accessToken = assertPositiveTokenString(res.json.access_token, 'figma', 'access token');
    const refreshToken =
      typeof res.json.refresh_token === 'string' && res.json.refresh_token.trim().length > 0
        ? res.json.refresh_token.trim()
        : null;
    // Prefer user_id_string (numeric user_id is deprecated and overflows float64).
    const userIdString =
      typeof res.json.user_id_string === 'string' && res.json.user_id_string.trim().length > 0
        ? res.json.user_id_string.trim()
        : undefined;

    return {
      accessToken,
      refreshToken,
      tokenType: typeof res.json.token_type === 'string' ? res.json.token_type : 'bearer',
      expiresInSeconds: parsePositiveIntSeconds(res.json.expires_in),
      refreshTokenExpiresInSeconds: null,
      // Figma token responses do not echo granted scopes.
      grantedScopes: [...requestedScopes],
      scopesVerifiedByProvider: false,
      rawIdentityHints: userIdString ? { userIdString } : undefined,
    };
  },

  async refreshToken({ env, refreshToken, signal, fetchImpl }): Promise<RefreshedTokenSet> {
    const { clientId, clientSecret } = getCredentials(env);
    const authHeader = buildBasicAuthHeader(clientId, clientSecret, 'figma');
    const body = new URLSearchParams({
      refresh_token: refreshToken,
    });

    const res = await providerFetchJson({
      provider: 'figma',
      url: FIGMA_REFRESH_URL,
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
      throwForTokenRefreshFailure('figma', res.status, oauthError);
    }
    if (!isRecord(res.json)) {
      throw new PluginConnectionError(
        'PROVIDER_UNAVAILABLE',
        'Figma returned an invalid refresh payload.',
        { status: 502, provider: 'figma' },
      );
    }

    const accessToken = assertPositiveTokenString(res.json.access_token, 'figma', 'access token');
    // Figma refresh tokens are non-rotating and reusable unless a replacement is explicitly returned.
    const nextRefresh =
      typeof res.json.refresh_token === 'string' && res.json.refresh_token.trim().length > 0
        ? res.json.refresh_token.trim()
        : refreshToken;

    return {
      accessToken,
      refreshToken: nextRefresh,
      expiresInSeconds: parsePositiveIntSeconds(res.json.expires_in),
      refreshTokenExpiresInSeconds: null,
      grantedScopes: null,
    };
  },

  async fetchIdentity({
    accessToken,
    tokenResponseMeta,
    signal,
    fetchImpl,
  }): Promise<VerifiedProviderIdentity> {
    const expectedUserId =
      typeof tokenResponseMeta?.userIdString === 'string'
        ? tokenResponseMeta.userIdString.trim()
        : undefined;

    const res = await providerFetchJson({
      provider: 'figma',
      url: FIGMA_ME_URL,
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      signal,
      fetchImpl,
    });

    if (res.status === 401 || res.status === 403) {
      throw new PluginConnectionError(
        'CONNECTION_REVOKED',
        'Figma rejected the access token as unauthorized, revoked, or missing current_user:read.',
        { status: 401, provider: 'figma', requiresReauth: true },
      );
    }
    if (res.status === 429) {
      throw new PluginConnectionError(
        'PROVIDER_RATE_LIMITED',
        'Figma rate-limited identity verification. Please try again shortly.',
        { status: 502, provider: 'figma' },
      );
    }
    if (!res.ok || !isRecord(res.json)) {
      throw new PluginConnectionError(
        'IDENTITY_VERIFICATION_FAILED',
        'Could not verify the authorized Figma account.',
        { status: 502, provider: 'figma' },
      );
    }

    const id = truncateSafeLabel(res.json.id);
    if (!id) {
      throw new PluginConnectionError(
        'IDENTITY_VERIFICATION_FAILED',
        'Figma /v1/me response omitted the user identifier.',
        { status: 502, provider: 'figma' },
      );
    }

    // Account mix-up guard: /v1/me id must match token exchange user_id_string when present.
    if (expectedUserId && id !== expectedUserId) {
      throw new PluginConnectionError(
        'IDENTITY_VERIFICATION_FAILED',
        'Figma account identity did not match the issued token subject.',
        { status: 502, provider: 'figma' },
      );
    }

    const handle = truncateSafeLabel(res.json.handle);
    const email = truncateSafeLabel(res.json.email, 320);

    return {
      id,
      label: handle,
      email,
      metadata: {
        ...(handle ? { handle } : {}),
      },
    };
  },

  async revokeToken(): Promise<RemoteRevocationOutcome> {
    // Figma does not publish a public OAuth 2.0 token revocation API endpoint.
    // Callers delete encrypted credentials locally and direct users to Figma
    // account settings if they also wish to remove the app authorization.
    return 'unsupported';
  },
};

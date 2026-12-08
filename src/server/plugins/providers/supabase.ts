/**
 * Official Supabase Management API OAuth 2.0 adapter.
 *
 * Verified against official Supabase Docs:
 * - https://supabase.com/docs/guides/integrations/build-a-supabase-oauth-integration
 * - https://supabase.com/docs/guides/integrations/build-a-supabase-oauth-integration/update-for-scoped-access
 * - https://supabase.com/docs/reference/api/v1-revoke-token
 * - https://supabase.com/docs/reference/api/v1-list-all-organizations
 *
 * Notable provider specifics:
 * - Scopes are configured on the OAuth App in Supabase Organization Settings;
 *   the `scope` authorization query parameter is deprecated and omitted.
 * - Token responses include `scope` and `project_refs` (`null` means all
 *   current and future projects in the authorized organization).
 * - Optional `organization_slug` or `project_ref` (mutually exclusive) may
 *   pre-select the organization/project on consent.
 * - Token exchange & refresh use HTTP Basic auth + `application/x-www-form-urlencoded`.
 * - Remote revocation uses Supabase's experimental/Beta `POST /v1/oauth/revoke`
 *   endpoint with JSON body `{ client_id, client_secret, refresh_token }`.
 */

import { createHash } from 'node:crypto';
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

const SUPABASE_AUTHORIZE_URL = 'https://api.supabase.com/v1/oauth/authorize';
const SUPABASE_TOKEN_URL = 'https://api.supabase.com/v1/oauth/token';
const SUPABASE_REVOKE_URL = 'https://api.supabase.com/v1/oauth/revoke';
const SUPABASE_ORGS_URL = 'https://api.supabase.com/v1/organizations';
const SUPABASE_PROJECTS_URL = 'https://api.supabase.com/v1/projects';

const SUPABASE_KNOWN_SCOPES = [
  'analytics:read',
  'analytics:write',
  'analytics_config:read',
  'analytics_config:write',
  'auth:read',
  'auth:write',
  'database:read',
  'database:write',
  'domains:read',
  'domains:write',
  'edge_functions:read',
  'edge_functions:write',
  'environment:read',
  'environment:write',
  'organizations:read',
  'organizations:write',
  'projects:read',
  'projects:write',
] as const;

function getSupabaseClientId(env: EnvSource): string | undefined {
  return env.KAVORA_PLUGIN_SUPABASE_CLIENT_ID?.trim() || env.SUPABASE_CLIENT_ID?.trim();
}

function getSupabaseClientSecret(env: EnvSource): string | undefined {
  return env.KAVORA_PLUGIN_SUPABASE_CLIENT_SECRET?.trim() || env.SUPABASE_CLIENT_SECRET?.trim();
}

function getCredentials(env: EnvSource): { clientId: string; clientSecret: string } {
  return requireClientCredentials(
    'supabase',
    getSupabaseClientId(env),
    getSupabaseClientSecret(env),
  );
}

export const supabaseProvider: PluginOAuthProvider = {
  id: 'supabase',

  isConfigured(env: EnvSource): boolean {
    return Boolean(getSupabaseClientId(env) && getSupabaseClientSecret(env));
  },

  describe(env: EnvSource): PluginProviderDescriptor {
    return {
      id: 'supabase',
      displayName: 'Supabase',
      // Supabase connects with a Personal Access Token, so missing OAuth client
      // credentials must not disable the card; `oauthConfigured` still reports
      // them for operators who set up the optional OAuth app.
      configured: true,
      oauthConfigured: this.isConfigured(env),
      implemented: true,
      connectionMode: 'pat',
      authFlow: 'personal_access_token',
      appModel: 'management_oauth_app',
      pkceSupported: true,
      pkceRequired: false,
      pkceMethod: 'S256',
      scopeModel: 'app_configured_scopes',
      defaultScopes: [],
      allowedScopes: [...SUPABASE_KNOWN_SCOPES],
      refreshSupported: true,
      refreshTokenRotates: true,
      remoteRevocationSupported: true,
      remoteRevocationStability: 'experimental',
      manualRevocationUrl: 'https://supabase.com/dashboard/account/security',
      authorizationCodeTtlSeconds: null,
      defaultAccessTokenTtlSeconds: 86_400,
      notes:
        'Supabase Management API OAuth configures scopes on the OAuth App itself (the authorize `scope` parameter is deprecated and omitted). Granted scopes and `project_refs` are read from the token response. Remote revocation uses Supabase Beta endpoint POST /v1/oauth/revoke.',
    };
  },

  validateRequestedScopes(scopes: readonly string[] | undefined): string[] {
    if (!scopes || scopes.length === 0) return [];
    const allowed = new Set<string>(SUPABASE_KNOWN_SCOPES);
    const deduped = [...new Set(scopes.map((s) => s.trim()).filter(Boolean))];
    for (const scope of deduped) {
      if (!allowed.has(scope)) {
        throw new PluginConnectionError(
          'INVALID_SCOPE',
          'Supabase Management API scopes are configured on the OAuth App; unsupported scope requested.',
          { status: 400, provider: 'supabase' },
        );
      }
    }
    return deduped;
  },

  buildAuthorizationUrl({ env, redirectUri, state, codeChallenge, options }) {
    const { clientId } = getCredentials(env);
    if (options?.organizationSlug && options?.projectRef) {
      throw new PluginConnectionError(
        'VALIDATION_ERROR',
        'Provide either organizationSlug or projectRef for Supabase OAuth, not both.',
        { status: 400, provider: 'supabase' },
      );
    }

    const url = new URL(SUPABASE_AUTHORIZE_URL);
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    // Note: Supabase explicitly deprecates the `scope` parameter on /oauth/authorize;
    // scopes are configured on the Supabase OAuth app and verified from the token response.
    if (options?.projectRef) {
      url.searchParams.set('project_ref', options.projectRef);
    } else if (options?.organizationSlug) {
      url.searchParams.set('organization_slug', options.organizationSlug);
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
    const authHeader = buildBasicAuthHeader(clientId, clientSecret, 'supabase');

    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    });

    const res = await providerFetchJson({
      provider: 'supabase',
      url: SUPABASE_TOKEN_URL,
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
      throwForTokenExchangeFailure('supabase', res.status, oauthError);
    }
    if (!isRecord(res.json)) {
      throw new PluginConnectionError(
        'PROVIDER_UNAVAILABLE',
        'Supabase returned an invalid token payload.',
        { status: 502, provider: 'supabase' },
      );
    }

    const accessToken = assertPositiveTokenString(
      res.json.access_token,
      'supabase',
      'access token',
    );
    const refreshToken =
      typeof res.json.refresh_token === 'string' && res.json.refresh_token.trim().length > 0
        ? res.json.refresh_token.trim()
        : null;
    const grantedScopes = parseScopeList(res.json.scope);

    // If caller asserted required scopes, confirm the Supabase OAuth app actually granted them.
    if (requestedScopes.length > 0 && grantedScopes.length > 0) {
      const grantedSet = new Set(grantedScopes);
      if (!requestedScopes.every((s) => grantedSet.has(s))) {
        throw new PluginConnectionError(
          'INSUFFICIENT_SCOPE',
          'Supabase authorization did not include all required scopes.',
          { status: 400, provider: 'supabase', requiresReauth: true },
        );
      }
    }

    const projectRefs = Array.isArray(res.json.project_refs)
      ? res.json.project_refs
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .slice(0, 100)
      : null;

    return {
      accessToken,
      refreshToken,
      tokenType: typeof res.json.token_type === 'string' ? res.json.token_type : 'Bearer',
      expiresInSeconds: parsePositiveIntSeconds(res.json.expires_in),
      refreshTokenExpiresInSeconds: null,
      grantedScopes,
      scopesVerifiedByProvider: typeof res.json.scope === 'string',
      rawIdentityHints: { projectRefs },
    };
  },

  async refreshToken({ env, refreshToken, signal, fetchImpl }): Promise<RefreshedTokenSet> {
    const { clientId, clientSecret } = getCredentials(env);
    const authHeader = buildBasicAuthHeader(clientId, clientSecret, 'supabase');
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });

    const res = await providerFetchJson({
      provider: 'supabase',
      url: SUPABASE_TOKEN_URL,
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
      throwForTokenRefreshFailure('supabase', res.status, oauthError);
    }
    if (!isRecord(res.json)) {
      throw new PluginConnectionError(
        'PROVIDER_UNAVAILABLE',
        'Supabase returned an invalid refresh payload.',
        { status: 502, provider: 'supabase' },
      );
    }

    const accessToken = assertPositiveTokenString(
      res.json.access_token,
      'supabase',
      'access token',
    );
    const nextRefresh =
      typeof res.json.refresh_token === 'string' && res.json.refresh_token.trim().length > 0
        ? res.json.refresh_token.trim()
        : refreshToken;
    const scopes = parseScopeList(res.json.scope);

    return {
      accessToken,
      refreshToken: nextRefresh,
      expiresInSeconds: parsePositiveIntSeconds(res.json.expires_in),
      refreshTokenExpiresInSeconds: null,
      grantedScopes: scopes.length > 0 ? scopes : null,
    };
  },

  async fetchIdentity({
    accessToken,
    tokenResponseMeta,
    signal,
    fetchImpl,
  }): Promise<VerifiedProviderIdentity> {
    const requestedSlug =
      typeof tokenResponseMeta?.organizationSlug === 'string'
        ? tokenResponseMeta.organizationSlug
        : undefined;
    const projectRefs = Array.isArray(tokenResponseMeta?.projectRefs)
      ? (tokenResponseMeta.projectRefs as string[])
      : null;

    const orgRes = await providerFetchJson({
      provider: 'supabase',
      url: SUPABASE_ORGS_URL,
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      signal,
      fetchImpl,
    });

    if (orgRes.status === 401) {
      throw new PluginConnectionError(
        'CONNECTION_REVOKED',
        'Supabase rejected the access token as unauthorized or revoked.',
        { status: 401, provider: 'supabase', requiresReauth: true },
      );
    }
    if (orgRes.status === 429) {
      throw new PluginConnectionError(
        'PROVIDER_RATE_LIMITED',
        'Supabase rate-limited organization verification. Please try again shortly.',
        { status: 502, provider: 'supabase' },
      );
    }

    if (orgRes.ok && Array.isArray(orgRes.json) && orgRes.json.length > 0) {
      const orgs = orgRes.json.filter(isRecord);
      const selected =
        (requestedSlug
          ? orgs.find((org) => org.slug === requestedSlug || org.id === requestedSlug)
          : undefined) ?? orgs[0];

      if (selected) {
        const id = truncateSafeLabel(selected.id) ?? truncateSafeLabel(selected.slug);
        const slug = truncateSafeLabel(selected.slug);
        const name = truncateSafeLabel(selected.name);
        if (id) {
          return {
            id,
            label: name ?? slug,
            email: null,
            metadata: {
              ...(slug ? { organizationSlug: slug } : {}),
              organizationCount: orgs.length,
              allProjects: projectRefs === null,
              ...(projectRefs !== null ? { projectRefs } : {}),
            },
          };
        }
      }
    }

    // Scoped apps without `organizations:read` return 403 on /v1/organizations.
    // Still verify live token acceptance against /v1/projects (never skip verification).
    if (orgRes.status === 403) {
      const projRes = await providerFetchJson({
        provider: 'supabase',
        url: SUPABASE_PROJECTS_URL,
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
        signal,
        fetchImpl,
      });
      if (projRes.status === 401) {
        throw new PluginConnectionError(
          'CONNECTION_REVOKED',
          'Supabase rejected the access token as unauthorized or revoked.',
          { status: 401, provider: 'supabase', requiresReauth: true },
        );
      }
      if (projRes.ok && Array.isArray(projRes.json)) {
        const refs = projRes.json
          .filter(isRecord)
          .map((p) => (typeof p.id === 'string' ? p.id : typeof p.ref === 'string' ? p.ref : ''))
          .filter(Boolean)
          .sort();
        const orgId =
          projRes.json
            .filter(isRecord)
            .map((p) => truncateSafeLabel(p.organization_id))
            .find(Boolean) ?? null;
        const derivedId =
          orgId ??
          (requestedSlug ? `org:${requestedSlug}` : null) ??
          `projects:${createHash('sha256').update(refs.join(',')).digest('hex').slice(0, 16)}`;
        return {
          id: derivedId,
          label: requestedSlug ?? `${refs.length} Supabase project(s)`,
          email: null,
          metadata: {
            ...(requestedSlug ? { organizationSlug: requestedSlug } : {}),
            allProjects: projectRefs === null,
            ...(projectRefs !== null ? { projectRefs } : {}),
            scopedWithoutOrgRead: true,
          },
        };
      }
    }

    throw new PluginConnectionError(
      'IDENTITY_VERIFICATION_FAILED',
      'Could not verify the authorized Supabase organization or project access.',
      { status: 502, provider: 'supabase' },
    );
  },

  async revokeToken({ env, refreshToken, signal, fetchImpl }): Promise<RemoteRevocationOutcome> {
    if (!refreshToken) return 'skipped';
    const { clientId, clientSecret } = getCredentials(env);

    try {
      const res = await providerFetchJson({
        provider: 'supabase',
        url: SUPABASE_REVOKE_URL,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          client_id: clientId,
          client_secret: clientSecret,
          refresh_token: refreshToken,
        }),
        signal,
        fetchImpl,
        allowEmptyBody: true,
      });

      if (res.status === 204 || res.status === 200) return 'revoked';
      if (res.status === 401 || res.status === 404) return 'already_revoked';
      return 'failed';
    } catch {
      return 'failed';
    }
  },
};

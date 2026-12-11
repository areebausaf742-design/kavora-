/**
 * Secure plugin connection orchestrator (`PluginConnectionService`).
 *
 * Coordinates verified-user scoping, AES-256-GCM token encryption at rest,
 * single-use PKCE/state OAuth lifecycle, strict redirect/provider/issuer
 * validation, token refresh with optimistic CAS concurrency control, remote
 * revocation & local deletion, and safe public projections.
 */

import { createRateLimiter, isServerProvidersEnabled, rateLimitPolicy } from '@/lib/ai/rate-limit';
import {
  getPluginProvider,
  isPluginProviderId,
  listPluginProviderDescriptors,
} from '../providers/registry';
import { assertVerifiedUserUuid, isVerifiedAuthConfigured } from './auth';
import {
  buildPkceAad,
  buildTokenAad,
  decryptSecret,
  encryptSecret,
  generateBrowserBindingToken,
  generateOAuthState,
  generatePkcePair,
  hashOpaqueToken,
  isPluginEncryptionConfigured,
  OAUTH_STATE_TTL_SECONDS,
  parseOAuthBindingCookie,
  safeEqualString,
} from './crypto';
import { PluginConnectionError } from './errors';
import {
  assertUnambiguousCallbackParams,
  resolveExpectedRedirectUri,
  validateClientRedirectUri,
  validateReturnToPath,
  verifyCallbackMatchesStoredRedirectUri,
} from './redirect';
import { isPluginPersistenceConfigured, PostgrestPluginConnectionStore } from './store';
import type {
  DisconnectConnectionInput,
  EnvSource,
  PluginConnectionStatus,
  PluginConnectionStore,
  PluginProviderDescriptor,
  PluginProviderId,
  PublicPluginConnection,
  ReconnectionInfo,
  RefreshConnectionInput,
  RemoteRevocationOutcome,
  StartConnectionInput,
  StatusConnectionInput,
  StoredPluginConnection,
  UsableProviderCredential,
} from './types';

/** Proactively refresh access tokens within 60 seconds of expiry. */
const TOKEN_REFRESH_BUFFER_MS = 60_000;
const OAUTH_STATE_PARAM_RE = /^[A-Za-z0-9_-]{24,128}$/;

/** Per-verified-owner read rate limiter (caps IP rotation). */
export const pluginConnectionsReadLimiter = createRateLimiter({
  prefix: 'plugin-conn-read',
  limit: 60,
  windowMs: 60_000,
  ...rateLimitPolicy(),
});

/** Per-verified-owner mutation / OAuth start rate limiter. */
export const pluginConnectionsWriteLimiter = createRateLimiter({
  prefix: 'plugin-conn-write',
  limit: 20,
  windowMs: 60_000,
  ...rateLimitPolicy(),
});

export function resetPluginConnectionGuards(key?: string): void {
  pluginConnectionsReadLimiter.reset(key);
  pluginConnectionsWriteLimiter.reset(key);
}

function addSecondsIso(nowMs: number, seconds: number | null): string | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return null;
  return new Date(nowMs + seconds * 1000).toISOString();
}

function isTokenExpiredOrExpiring(
  expiresAtIso: string | null,
  nowMs: number,
  bufferMs = 0,
): boolean {
  if (!expiresAtIso) return false;
  const parsed = Date.parse(expiresAtIso);
  if (!Number.isFinite(parsed)) return true;
  return parsed <= nowMs + bufferMs;
}

/**
 * Strip all non-allowlisted / potentially sensitive keys from `accountMetadata`
 * before exposing to clients or AI orchestration.
 */
function sanitizePublicMetadata(raw: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (/(token|secret|password|verifier|key_id|cipher|encrypted|cookie|auth)/i.test(key)) {
      continue;
    }
    if (key === 'scopesVerifiedByProvider') continue;
    safe[key] = value;
  }
  return safe;
}

/**
 * Strict allowlist projection converting a server-only database row into a
 * client- and model-safe public connection object.
 */
export function toPublicConnection(
  row: StoredPluginConnection,
  nowMs: number = Date.now(),
): PublicPluginConnection {
  const canRefresh = row.refreshTokenEncrypted !== null || row.hasRefreshTokenHint === true;
  const expiresMs = row.tokenExpiresAt ? Date.parse(row.tokenExpiresAt) : null;
  const isExpiredNow = expiresMs !== null && Number.isFinite(expiresMs) && expiresMs <= nowMs;
  const effectiveStatus: PluginConnectionStatus =
    row.status === 'connected' && isExpiredNow ? 'expired' : row.status;

  const expiresInSeconds =
    expiresMs !== null && Number.isFinite(expiresMs)
      ? Math.max(0, Math.floor((expiresMs - nowMs) / 1000))
      : null;

  const requiresReauth =
    effectiveStatus === 'needs_reauth' ||
    effectiveStatus === 'revoked' ||
    effectiveStatus === 'disconnected' ||
    effectiveStatus === 'error' ||
    (effectiveStatus === 'expired' && !canRefresh);

  const scopesVerified =
    typeof row.accountMetadata.scopesVerifiedByProvider === 'boolean'
      ? row.accountMetadata.scopesVerifiedByProvider
      : true;

  return {
    id: row.id,
    provider: row.provider,
    status: effectiveStatus,
    account: {
      id: row.providerAccountId,
      label: row.providerAccountLabel,
      email: row.providerAccountEmail,
      metadata: sanitizePublicMetadata(row.accountMetadata),
    },
    scopes: [...row.grantedScopes],
    scopesVerifiedByProvider: scopesVerified,
    expiresAt: row.tokenExpiresAt,
    expiresInSeconds,
    refreshTokenExpiresAt: row.refreshTokenExpiresAt,
    canRefresh,
    requiresReauth,
    lastErrorCode: row.lastErrorCode,
    connectedAt: row.connectedAt,
    lastRefreshedAt: row.lastRefreshedAt,
    lastVerifiedAt: row.lastVerifiedAt,
    updatedAt: row.updatedAt,
  };
}

export function computeReconnectionInfo(
  connection: PublicPluginConnection | null,
): ReconnectionInfo {
  if (!connection) {
    return {
      required: true,
      reason: 'not_connected',
      canRefresh: false,
      recommendedAction: 'connect',
    };
  }
  switch (connection.status) {
    case 'connected':
      return {
        required: false,
        reason: null,
        canRefresh: connection.canRefresh,
        recommendedAction: 'none',
      };
    case 'expired':
      return connection.canRefresh
        ? {
            required: false,
            reason: 'token_expired',
            canRefresh: true,
            recommendedAction: 'refresh',
          }
        : {
            required: true,
            reason: 'token_expired',
            canRefresh: false,
            recommendedAction: 'reconnect',
          };
    case 'needs_reauth':
      return {
        required: true,
        reason: connection.lastErrorCode ?? 'reauthorization_required',
        canRefresh: false,
        recommendedAction: 'reconnect',
      };
    case 'revoked':
      return {
        required: true,
        reason: 'authorization_revoked',
        canRefresh: false,
        recommendedAction: 'reconnect',
      };
    case 'disconnected':
      return {
        required: true,
        reason: 'disconnected',
        canRefresh: false,
        recommendedAction: 'connect',
      };
    case 'error':
      return {
        required: true,
        reason: connection.lastErrorCode ?? 'connection_error',
        canRefresh: connection.canRefresh,
        recommendedAction: 'reconnect',
      };
  }
}

export interface ListConnectionsResult {
  ok: true;
  action: 'plugin.connections.list';
  ownerId: string;
  readiness: {
    authConfigured: boolean;
    persistenceConfigured: boolean;
    encryptionConfigured: boolean;
    serverProvidersEnabled: boolean;
  };
  providers: PluginProviderDescriptor[];
  connections: PublicPluginConnection[];
}

export interface StartConnectionResult {
  browserBindingToken: string;
  payload: {
    ok: true;
    action: 'plugin.connection.start';
    provider: PluginProviderId;
    /** False when this deployment has no OAuth client credentials for the provider. */
    credentialsConfigured: boolean;
    authorizationUrl: string;
    redirectUri: string;
    scopes: string[];
    pkceMethod: 'S256';
    expiresAt: string;
    authorizationCodeTtlSeconds: number | null;
  };
}

export interface HandleCallbackResult {
  provider: PluginProviderId;
  returnTo: string;
  connection: PublicPluginConnection;
}

export interface DisconnectConnectionResult {
  ok: true;
  action: 'plugin.connection.disconnect';
  provider: PluginProviderId;
  connectionId: string;
  disconnected: true;
  remoteRevocation: RemoteRevocationOutcome;
  manualRevocationUrl: string;
}

export interface StatusConnectionResult {
  ok: true;
  action: 'plugin.connection.status';
  provider: PluginProviderId;
  connected: boolean;
  status: PluginConnectionStatus | 'not_connected';
  reconnection: ReconnectionInfo;
  connection: PublicPluginConnection | null;
}

export interface RefreshConnectionResult {
  ok: true;
  action: 'plugin.connection.refresh';
  provider: PluginProviderId;
  refreshed: true;
  connection: PublicPluginConnection;
}

export interface ConnectWithAccessTokenResult {
  ok: true;
  action: 'plugin.connection.pat';
  provider: PluginProviderId;
  connection: PublicPluginConnection;
}

export interface PluginConnectionServiceDeps {
  store?: PluginConnectionStore;
  env?: EnvSource;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export interface PluginConnectionService {
  listConnections(
    ownerId: string,
    options?: { provider?: PluginProviderId; signal?: AbortSignal },
  ): Promise<ListConnectionsResult>;
  startConnection(
    ownerId: string,
    input: StartConnectionInput,
    request: Request,
    options?: { signal?: AbortSignal },
  ): Promise<StartConnectionResult>;
  handleCallback(
    request: Request,
    options?: { authenticatedUserId?: string | null; signal?: AbortSignal },
  ): Promise<HandleCallbackResult>;
  disconnectConnection(
    ownerId: string,
    input: DisconnectConnectionInput,
    options?: { signal?: AbortSignal },
  ): Promise<DisconnectConnectionResult>;
  getConnectionStatus(
    ownerId: string,
    input: StatusConnectionInput,
    options?: { signal?: AbortSignal },
  ): Promise<StatusConnectionResult>;
  refreshConnection(
    ownerId: string,
    input: RefreshConnectionInput,
    options?: { signal?: AbortSignal },
  ): Promise<RefreshConnectionResult>;
  /**
   * Server-only credential resolver for Agent 3's tool execution runtime.
   * Strictly checks verified `ownerId`, enforces optional `requiredScopes`,
   * auto-refreshes expired/expiring tokens via optimistic CAS, and transitions
   * revoked grants to `needs_reauth` with stale token erasure.
   */
  getUsableProviderCredential(params: {
    ownerId: string;
    provider: PluginProviderId;
    connectionId?: string;
    requiredScopes?: readonly string[];
    signal?: AbortSignal;
  }): Promise<UsableProviderCredential>;
  /**
   * Called by tool execution when a live provider API call returns HTTP 401.
   * Attempts one refresh if a refresh token exists; otherwise marks revoked
   * and wipes stale credentials.
   */
  reportProviderUnauthorized(params: {
    ownerId: string;
    provider: PluginProviderId;
    connectionId?: string;
    signal?: AbortSignal;
  }): Promise<{ recovered: boolean; credential?: UsableProviderCredential }>;
  /**
   * Personal Access Token connection (Supabase). The token is verified against
   * the provider's management API before it is encrypted at rest with the same
   * AES-256-GCM envelope and AAD as OAuth tokens. Never returns the token.
   */
  connectWithAccessToken(
    ownerId: string,
    input: { provider: PluginProviderId; accessToken: string },
    options?: { signal?: AbortSignal },
  ): Promise<ConnectWithAccessTokenResult>;
}

/**
 * Refuse providers whose adapter is explicitly marked as not implemented, so a
 * Connect click can never reach a half-finished flow. Adapters that are
 * implemented but lack deployment credentials fail later with
 * `PROVIDER_NOT_CONFIGURED` instead.
 */
function assertProviderImplemented(env: EnvSource, provider: PluginProviderId): void {
  const descriptor = getPluginProvider(provider).describe(env);
  if (!descriptor.implemented) {
    throw new PluginConnectionError(
      'PROVIDER_NOT_IMPLEMENTED',
      `The ${descriptor.displayName} connection is not available yet.`,
      { status: 503, provider },
    );
  }
}

function assertServerProvidersEnabled(env: EnvSource, provider?: PluginProviderId): void {
  if (!isServerProvidersEnabled(env)) {
    throw new PluginConnectionError(
      'SERVER_PROVIDERS_DISABLED',
      'Outbound provider connections are temporarily disabled by server configuration.',
      { status: 503, provider },
    );
  }
}

export function createPluginConnectionService(
  deps: PluginConnectionServiceDeps = {},
): PluginConnectionService {
  const getEnv = (): EnvSource => deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const fetchImpl = deps.fetchImpl;
  const store: PluginConnectionStore =
    deps.store ?? new PostgrestPluginConnectionStore({ env: deps.env, fetchImpl: deps.fetchImpl });

  async function currentAfterStatusTransition(
    observed: StoredPluginConnection,
    transitioned: StoredPluginConnection | null,
    signal?: AbortSignal,
  ): Promise<StoredPluginConnection> {
    if (transitioned) return transitioned;
    const latest = await store.getConnection(observed.ownerId, observed.provider, observed.id, {
      signal,
    });
    if (latest) return latest;
    throw new PluginConnectionError(
      'CONCURRENT_MODIFICATION',
      'Connection changed concurrently. Please retry.',
      { status: 409, provider: observed.provider },
    );
  }

  async function performRefreshForRow(
    row: StoredPluginConnection,
    signal?: AbortSignal,
  ): Promise<{ connection: StoredPluginConnection; accessToken: string }> {
    const env = getEnv();
    const provider = getPluginProvider(row.provider);
    assertServerProvidersEnabled(env, row.provider);

    if (!row.refreshTokenEncrypted) {
      await store.transitionStatus(
        {
          expectedTokenVersion: row.tokenVersion,
          connectionId: row.id,
          ownerId: row.ownerId,
          provider: row.provider,
          status: 'expired',
          errorCode: 'TOKEN_EXPIRED',
          clearTokens: false,
          eventType: 'expired',
        },
        { signal },
      );
      throw new PluginConnectionError(
        'REFRESH_UNSUPPORTED',
        'This connection has no refresh token and must be re-authorized.',
        { status: 400, provider: row.provider, requiresReauth: true },
      );
    }

    const { plaintext: currentRefreshToken } = decryptSecret(
      row.refreshTokenEncrypted,
      buildTokenAad('refresh_token', row.ownerId, row.provider),
      env,
    );

    let refreshed;
    try {
      refreshed = await provider.refreshToken({
        env,
        refreshToken: currentRefreshToken,
        signal,
        fetchImpl,
      });
    } catch (error) {
      if (
        error instanceof PluginConnectionError &&
        (error.code === 'RECONNECTION_REQUIRED' || error.code === 'CONNECTION_REVOKED')
      ) {
        const nextStatus: PluginConnectionStatus =
          error.code === 'CONNECTION_REVOKED' ? 'revoked' : 'needs_reauth';
        const transitioned = await store.transitionStatus(
          {
            expectedTokenVersion: row.tokenVersion,
            connectionId: row.id,
            ownerId: row.ownerId,
            provider: row.provider,
            status: nextStatus,
            errorCode: error.code,
            clearTokens: true,
            eventType: nextStatus === 'revoked' ? 'revoked' : 'refresh_failed',
          },
          { signal },
        );
        if (!transitioned) {
          // Another instance may have rotated this single-use refresh grant
          // while the provider was replying. Never wipe its committed winner.
          const latest = await store.getConnection(row.ownerId, row.provider, row.id, { signal });
          if (
            latest &&
            latest.tokenVersion > row.tokenVersion &&
            latest.status === 'connected' &&
            latest.accessTokenEncrypted &&
            !isTokenExpiredOrExpiring(latest.tokenExpiresAt, now(), 0)
          ) {
            return {
              connection: latest,
              accessToken: decryptSecret(
                latest.accessTokenEncrypted,
                buildTokenAad('access_token', latest.ownerId, latest.provider),
                env,
              ).plaintext,
            };
          }
          throw new PluginConnectionError(
            'CONCURRENT_MODIFICATION',
            'Connection credentials changed concurrently. Please retry.',
            { status: 409, provider: row.provider },
          );
        }
      }
      throw error;
    }

    const nowMs = now();
    const encryptedAccess = encryptSecret(
      refreshed.accessToken,
      buildTokenAad('access_token', row.ownerId, row.provider),
      env,
    );
    const nextRefreshPlain = refreshed.refreshToken ?? currentRefreshToken;
    const encryptedRefresh = nextRefreshPlain
      ? encryptSecret(
          nextRefreshPlain,
          buildTokenAad('refresh_token', row.ownerId, row.provider),
          env,
        )
      : null;

    const rotated = await store.rotateTokens(
      {
        connectionId: row.id,
        ownerId: row.ownerId,
        provider: row.provider,
        expectedTokenVersion: row.tokenVersion,
        accessTokenEncrypted: encryptedAccess.envelope,
        refreshTokenEncrypted: encryptedRefresh?.envelope ?? null,
        encryptionKeyId: encryptedAccess.keyId,
        grantedScopes: refreshed.grantedScopes,
        tokenExpiresAt: addSecondsIso(nowMs, refreshed.expiresInSeconds),
        refreshTokenExpiresAt:
          addSecondsIso(nowMs, refreshed.refreshTokenExpiresInSeconds) ??
          (nextRefreshPlain === currentRefreshToken ? row.refreshTokenExpiresAt : null),
      },
      { signal },
    );

    if (rotated.status === 'not_found') {
      throw new PluginConnectionError('CONNECTION_NOT_FOUND', 'Plugin connection was not found.', {
        status: 404,
        provider: row.provider,
      });
    }
    if (rotated.status === 'conflict') {
      const latest = await store.getConnection(row.ownerId, row.provider, row.id, { signal });
      if (
        latest &&
        latest.tokenVersion > row.tokenVersion &&
        latest.status === 'connected' &&
        latest.accessTokenEncrypted &&
        !isTokenExpiredOrExpiring(latest.tokenExpiresAt, now(), 0)
      ) {
        const decryptedLatest = decryptSecret(
          latest.accessTokenEncrypted,
          buildTokenAad('access_token', latest.ownerId, latest.provider),
          env,
        );
        return { connection: latest, accessToken: decryptedLatest.plaintext };
      }
      throw new PluginConnectionError(
        'CONCURRENT_MODIFICATION',
        'Connection credentials were updated concurrently. Please retry.',
        { status: 409, provider: row.provider },
      );
    }

    return { connection: rotated.connection, accessToken: refreshed.accessToken };
  }

  const service: PluginConnectionService = {
    async listConnections(rawOwnerId, options = {}) {
      const ownerId = assertVerifiedUserUuid(rawOwnerId);
      const env = getEnv();
      const rows = await store.listConnectionsByOwner(ownerId, options.provider, {
        signal: options.signal,
      });
      const nowMs = now();
      return {
        ok: true,
        action: 'plugin.connections.list',
        ownerId,
        readiness: {
          authConfigured: isVerifiedAuthConfigured(env),
          persistenceConfigured: deps.store ? true : isPluginPersistenceConfigured(env),
          encryptionConfigured: isPluginEncryptionConfigured(env),
          serverProvidersEnabled: isServerProvidersEnabled(env),
        },
        providers: listPluginProviderDescriptors(env, options.provider),
        connections: rows.map((row) => toPublicConnection(row, nowMs)),
      };
    },

    async startConnection(rawOwnerId, input, request, options = {}) {
      const ownerId = assertVerifiedUserUuid(rawOwnerId);
      const env = getEnv();
      const provider = getPluginProvider(input.provider);

      // Supabase has no redirect flow: it connects with a Personal Access
      // Token through `plugin.connection.pat`, so starting OAuth for it would
      // strand the browser on a callback that can never complete.
      if (input.provider === 'supabase') {
        const descriptor = provider.describe(env);
        // Providers that keep an OAuth flow (e.g. a future Supabase OAuth app)
        // may still start it; only a token-only provider is refused here.
        if (descriptor.authFlow === 'personal_access_token') {
          throw new PluginConnectionError(
            'VALIDATION_ERROR',
            'Supabase connects with a personal access token, not an OAuth redirect. Use the access token form instead.',
            { status: 400, provider: 'supabase' },
          );
        }
      }
      assertProviderImplemented(env, input.provider);

      assertServerProvidersEnabled(env, input.provider);
      if (!isPluginEncryptionConfigured(env)) {
        throw new PluginConnectionError(
          'ENCRYPTION_UNAVAILABLE',
          'Plugin credential encryption is not configured on this deployment.',
          { status: 503, provider: input.provider },
        );
      }
      if (!provider.isConfigured(env)) {
        throw new PluginConnectionError(
          'PROVIDER_NOT_CONFIGURED',
          `OAuth credentials for ${input.provider} are not configured on this deployment.`,
          { status: 503, provider: input.provider },
        );
      }

      const scopes = provider.validateRequestedScopes(input.scopes, env);
      const returnTo = validateReturnToPath(input.returnTo);
      const expectedRedirectUri = resolveExpectedRedirectUri(input.provider, request, env);
      validateClientRedirectUri(input.redirectUri, expectedRedirectUri, input.provider);

      // Build provider-specific authorization metadata (strictly non-secret).
      // Supabase is excluded above because it connects with a PAT.
      const stateMetadata: Record<string, unknown> = {};

      const state = generateOAuthState();
      const stateHash = hashOpaqueToken(state);
      const browserBindingToken = generateBrowserBindingToken();
      const browserBindingHash = hashOpaqueToken(browserBindingToken);
      const pkce = generatePkcePair();
      const encryptedVerifier = encryptSecret(
        pkce.verifier,
        buildPkceAad(ownerId, input.provider, stateHash),
        env,
      );

      const expiresAt = new Date(now() + OAUTH_STATE_TTL_SECONDS * 1000).toISOString();

      const authorizationUrl = provider.buildAuthorizationUrl({
        env,
        redirectUri: expectedRedirectUri,
        state,
        codeChallenge: pkce.challenge,
        scopes,
        options: input.options,
      });

      try {
        await store.createOAuthState(
          {
            stateHash,
            ownerId,
            provider: input.provider,
            browserBindingHash,
            codeVerifierEncrypted: encryptedVerifier.envelope,
            redirectUri: expectedRedirectUri,
            requestedScopes: scopes,
            returnTo,
            metadata: stateMetadata,
            expiresAt,
          },
          { signal: options.signal },
        );
      } catch (err) {
        if (err instanceof PluginConnectionError) throw err;
        if (err instanceof Error && err.message === 'OAUTH_STATE_QUOTA_EXCEEDED') {
          throw new PluginConnectionError(
            'OAUTH_STATE_QUOTA_EXCEEDED',
            'Too many pending authorization attempts. Complete or wait for an earlier attempt to expire.',
            { status: 429, provider: input.provider },
          );
        }
        throw new PluginConnectionError(
          'PERSISTENCE_UNAVAILABLE',
          'Could not persist OAuth authorization state.',
          { status: 503, provider: input.provider },
        );
      }

      const descriptor = provider.describe(env);

      return {
        browserBindingToken,
        payload: {
          ok: true,
          action: 'plugin.connection.start',
          provider: input.provider,
          credentialsConfigured: descriptor.configured,
          authorizationUrl,
          redirectUri: expectedRedirectUri,
          scopes,
          pkceMethod: 'S256',
          expiresAt,
          authorizationCodeTtlSeconds: descriptor.authorizationCodeTtlSeconds,
        },
      };
    },

    async handleCallback(request, options = {}) {
      const env = getEnv();
      const url = new URL(request.url);
      assertUnambiguousCallbackParams(url);
      const rawState = url.searchParams.get('state')?.trim() ?? '';
      const rawCode = url.searchParams.get('code')?.trim() ?? '';
      const rawError = url.searchParams.get('error')?.trim() ?? '';
      const rawProviderParam = url.searchParams.get('provider')?.trim() ?? '';
      const rawIssuer = url.searchParams.get('iss')?.trim() ?? '';

      if (!OAUTH_STATE_PARAM_RE.test(rawState)) {
        throw new PluginConnectionError(
          'INVALID_OAUTH_STATE',
          'Missing or malformed OAuth state parameter.',
          { status: 400 },
        );
      }

      const bindingCookie = parseOAuthBindingCookie(request.headers.get('cookie'));
      if (!bindingCookie) {
        throw new PluginConnectionError(
          'INVALID_OAUTH_STATE',
          'Missing OAuth browser session cookie. Start the connection flow again in this browser.',
          { status: 400 },
        );
      }

      const stateHash = hashOpaqueToken(rawState);
      const bindingHash = hashOpaqueToken(bindingCookie);

      const consumed = await store.consumeOAuthState(stateHash, bindingHash, {
        signal: options.signal,
      });

      if (consumed.outcome === 'not_found' || consumed.outcome === 'binding_mismatch') {
        throw new PluginConnectionError(
          'INVALID_OAUTH_STATE',
          'OAuth authorization state is invalid or does not belong to this browser session.',
          { status: 400 },
        );
      }
      if (consumed.outcome === 'replayed') {
        throw new PluginConnectionError(
          'OAUTH_STATE_REPLAYED',
          'This OAuth authorization callback has already been used.',
          { status: 409 },
        );
      }
      if (consumed.outcome === 'expired') {
        throw new PluginConnectionError(
          'OAUTH_STATE_EXPIRED',
          'This OAuth authorization request has expired. Please start again.',
          { status: 400 },
        );
      }

      const state = consumed.state;
      const safeReturnTo = validateReturnToPath(state.returnTo);
      const provider = getPluginProvider(state.provider);

      const fail = async (err: PluginConnectionError): Promise<never> => {
        await store.recordOAuthFailure(state.ownerId, state.provider, err.code, {
          signal: options.signal,
        });
        throw new PluginConnectionError(err.code, err.message, {
          status: err.status,
          provider: state.provider,
          requiresReauth: err.requiresReauth,
          returnTo: safeReturnTo,
        });
      };

      // If caller also authenticated with a Bearer JWT, enforce exact account match.
      if (options.authenticatedUserId) {
        const verifiedCaller = assertVerifiedUserUuid(options.authenticatedUserId);
        if (!safeEqualString(verifiedCaller, state.ownerId.toLowerCase())) {
          await fail(
            new PluginConnectionError(
              'ACCOUNT_MISMATCH',
              'The signed-in account does not match the account that initiated this authorization.',
              { status: 403, provider: state.provider },
            ),
          );
        }
      }

      // Provider mix-up guard (query param vs stored state).
      if (rawProviderParam) {
        if (!isPluginProviderId(rawProviderParam) || rawProviderParam !== state.provider) {
          await fail(
            new PluginConnectionError(
              'PROVIDER_MISMATCH',
              'Callback provider does not match the initiated authorization provider.',
              { status: 400, provider: state.provider },
            ),
          );
        }
      }

      // RFC 9207 issuer verification when provider includes `iss`.
      if (
        rawIssuer &&
        provider.expectedIssuer &&
        !safeEqualString(rawIssuer, provider.expectedIssuer)
      ) {
        await fail(
          new PluginConnectionError(
            'PROVIDER_MISMATCH',
            'Callback authorization server issuer does not match the expected provider.',
            { status: 400, provider: state.provider },
          ),
        );
      }

      // Exact redirect URI match against what was sent on /authorize.
      try {
        verifyCallbackMatchesStoredRedirectUri(request, state.redirectUri, state.provider);
      } catch (err) {
        if (err instanceof PluginConnectionError) await fail(err);
        throw err;
      }

      if (rawError) {
        await fail(
          new PluginConnectionError(
            'PROVIDER_AUTH_DENIED',
            'Authorization was cancelled or denied by the provider.',
            { status: 400, provider: state.provider },
          ),
        );
      }

      if (!rawCode || rawCode.length > 2048) {
        await fail(
          new PluginConnectionError(
            'INVALID_CALLBACK',
            'OAuth callback is missing a valid authorization code.',
            { status: 400, provider: state.provider },
          ),
        );
      }

      try {
        assertServerProvidersEnabled(env, state.provider);
        const { plaintext: codeVerifier } = decryptSecret(
          state.codeVerifierEncrypted,
          buildPkceAad(state.ownerId, state.provider, state.stateHash),
          env,
        );

        const tokens = await provider.exchangeCode({
          env,
          code: rawCode,
          codeVerifier,
          redirectUri: state.redirectUri,
          requestedScopes: state.requestedScopes,
          signal: options.signal,
          fetchImpl,
        });

        const identity = await provider.fetchIdentity({
          env,
          accessToken: tokens.accessToken,
          tokenResponseMeta: { ...state.metadata, ...tokens.rawIdentityHints },
          signal: options.signal,
          fetchImpl,
        });

        const nowMs = now();
        const encryptedAccess = encryptSecret(
          tokens.accessToken,
          buildTokenAad('access_token', state.ownerId, state.provider),
          env,
        );
        const encryptedRefresh = tokens.refreshToken
          ? encryptSecret(
              tokens.refreshToken,
              buildTokenAad('refresh_token', state.ownerId, state.provider),
              env,
            )
          : null;

        const saved = await store.upsertConnection(
          {
            ownerId: state.ownerId,
            provider: state.provider,
            providerAccountId: identity.id,
            providerAccountLabel: identity.label,
            providerAccountEmail: identity.email,
            accountMetadata: {
              ...sanitizePublicMetadata(identity.metadata),
              scopesVerifiedByProvider: tokens.scopesVerifiedByProvider,
            },
            accessTokenEncrypted: encryptedAccess.envelope,
            refreshTokenEncrypted: encryptedRefresh?.envelope ?? null,
            encryptionKeyId: encryptedAccess.keyId,
            grantedScopes: tokens.grantedScopes,
            tokenExpiresAt: addSecondsIso(nowMs, tokens.expiresInSeconds),
            refreshTokenExpiresAt: addSecondsIso(nowMs, tokens.refreshTokenExpiresInSeconds),
          },
          { signal: options.signal },
        );

        return {
          provider: state.provider,
          returnTo: safeReturnTo,
          connection: toPublicConnection(saved, nowMs),
        };
      } catch (err) {
        if (err instanceof PluginConnectionError) {
          await fail(err);
        }
        await fail(
          new PluginConnectionError('INTERNAL_ERROR', 'Could not complete plugin authorization.', {
            status: 500,
            provider: state.provider,
          }),
        );
        throw err; // unreachable
      }
    },

    async disconnectConnection(rawOwnerId, input, options = {}) {
      const ownerId = assertVerifiedUserUuid(rawOwnerId);
      const env = getEnv();
      const provider = getPluginProvider(input.provider);
      const descriptor = provider.describe(env);

      const existing = await store.getConnection(ownerId, input.provider, input.connectionId, {
        signal: options.signal,
      });
      if (!existing) {
        throw new PluginConnectionError(
          'CONNECTION_NOT_FOUND',
          'Plugin connection was not found.',
          {
            status: 404,
            provider: input.provider,
          },
        );
      }

      // Delete locally before contacting the provider so revocation cannot block the wipe.
      const deleted = await store.deleteConnection(ownerId, input.provider, existing.id, {
        signal: options.signal,
      });
      if (!deleted.deleted) {
        throw new PluginConnectionError(
          'CONNECTION_NOT_FOUND',
          'Plugin connection was not found.',
          {
            status: 404,
            provider: input.provider,
          },
        );
      }

      const shouldRevokeRemote = input.revokeRemote !== false;
      let remoteRevocation: RemoteRevocationOutcome = 'skipped';

      if (!descriptor.remoteRevocationSupported) {
        remoteRevocation = 'unsupported';
      } else if (
        shouldRevokeRemote &&
        isServerProvidersEnabled(env) &&
        provider.isConfigured(env)
      ) {
        let accessToken: string | null = null;
        let refreshToken: string | null = null;
        if (existing.accessTokenEncrypted) {
          try {
            accessToken = decryptSecret(
              existing.accessTokenEncrypted,
              buildTokenAad('access_token', ownerId, input.provider),
              env,
            ).plaintext;
          } catch {
            accessToken = null;
          }
        }
        if (existing.refreshTokenEncrypted) {
          try {
            refreshToken = decryptSecret(
              existing.refreshTokenEncrypted,
              buildTokenAad('refresh_token', ownerId, input.provider),
              env,
            ).plaintext;
          } catch {
            refreshToken = null;
          }
        }
        if (accessToken || refreshToken) {
          try {
            remoteRevocation = await provider.revokeToken({
              env,
              accessToken,
              refreshToken,
              signal: options.signal,
              fetchImpl,
            });
          } catch {
            remoteRevocation = 'failed';
          }
        }
      }

      return {
        ok: true,
        action: 'plugin.connection.disconnect',
        provider: input.provider,
        connectionId: existing.id,
        disconnected: true,
        remoteRevocation,
        manualRevocationUrl: descriptor.manualRevocationUrl,
      };
    },

    async getConnectionStatus(rawOwnerId, input, options = {}) {
      const ownerId = assertVerifiedUserUuid(rawOwnerId);
      const env = getEnv();
      const row = await store.getConnection(ownerId, input.provider, input.connectionId, {
        signal: options.signal,
      });

      if (!row) {
        return {
          ok: true,
          action: 'plugin.connection.status',
          provider: input.provider,
          connected: false,
          status: 'not_connected',
          reconnection: computeReconnectionInfo(null),
          connection: null,
        };
      }

      let activeRow = row;
      if (input.verifyUpstream && (row.status === 'connected' || row.status === 'expired')) {
        assertServerProvidersEnabled(env, input.provider);
        const provider = getPluginProvider(input.provider);
        let accessToken: string | null = null;

        if (isTokenExpiredOrExpiring(row.tokenExpiresAt, now(), TOKEN_REFRESH_BUFFER_MS)) {
          if (row.refreshTokenEncrypted) {
            try {
              const refreshed = await performRefreshForRow(row, options.signal);
              activeRow = refreshed.connection;
              accessToken = refreshed.accessToken;
            } catch (err) {
              if (
                err instanceof PluginConnectionError &&
                (err.code === 'RECONNECTION_REQUIRED' || err.code === 'CONNECTION_REVOKED')
              ) {
                const reloaded = await store.getConnection(ownerId, input.provider, row.id, {
                  signal: options.signal,
                });
                const pub = toPublicConnection(reloaded ?? row, now());
                return {
                  ok: true,
                  action: 'plugin.connection.status',
                  provider: input.provider,
                  connected: false,
                  status: pub.status,
                  reconnection: computeReconnectionInfo(pub),
                  connection: pub,
                };
              }
              throw err;
            }
          }
        } else if (row.accessTokenEncrypted) {
          accessToken = decryptSecret(
            row.accessTokenEncrypted,
            buildTokenAad('access_token', ownerId, input.provider),
            env,
          ).plaintext;
        }

        if (accessToken) {
          try {
            await provider.fetchIdentity({
              env,
              accessToken,
              tokenResponseMeta: activeRow.accountMetadata,
              signal: options.signal,
              fetchImpl,
            });
            const verified = await store.transitionStatus(
              {
                expectedTokenVersion: activeRow.tokenVersion,
                connectionId: activeRow.id,
                ownerId,
                provider: input.provider,
                status: 'connected',
                errorCode: null,
                clearTokens: false,
                markVerified: true,
                eventType: null,
              },
              { signal: options.signal },
            );
            activeRow = await currentAfterStatusTransition(activeRow, verified, options.signal);
          } catch (err) {
            if (err instanceof PluginConnectionError && err.code === 'CONNECTION_REVOKED') {
              const revoked = await store.transitionStatus(
                {
                  expectedTokenVersion: activeRow.tokenVersion,
                  connectionId: activeRow.id,
                  ownerId,
                  provider: input.provider,
                  status: 'revoked',
                  errorCode: 'CONNECTION_REVOKED',
                  clearTokens: true,
                  eventType: 'revoked',
                },
                { signal: options.signal },
              );
              activeRow = await currentAfterStatusTransition(activeRow, revoked, options.signal);
            } else {
              throw err;
            }
          }
        }
      }

      const publicConn = toPublicConnection(activeRow, now());
      return {
        ok: true,
        action: 'plugin.connection.status',
        provider: input.provider,
        connected: publicConn.status === 'connected',
        status: publicConn.status,
        reconnection: computeReconnectionInfo(publicConn),
        connection: publicConn,
      };
    },

    async refreshConnection(rawOwnerId, input, options = {}) {
      const ownerId = assertVerifiedUserUuid(rawOwnerId);
      const row = await store.getConnection(ownerId, input.provider, input.connectionId, {
        signal: options.signal,
      });
      if (!row) {
        throw new PluginConnectionError(
          'CONNECTION_NOT_FOUND',
          'Plugin connection was not found.',
          {
            status: 404,
            provider: input.provider,
          },
        );
      }
      if (row.status === 'revoked' || row.status === 'disconnected') {
        throw new PluginConnectionError(
          'CONNECTION_REVOKED',
          'This connection has been revoked or disconnected. Please reconnect the account.',
          { status: 401, provider: input.provider, requiresReauth: true },
        );
      }
      // Personal access tokens have no refresh grant: a rejected token must be
      // replaced by the user rather than retried against the provider.
      if (!row.refreshTokenEncrypted) {
        throw new PluginConnectionError(
          'REFRESH_UNSUPPORTED',
          'This connection does not use refreshable tokens. Replace the access token instead.',
          { status: 400, provider: input.provider, requiresReauth: false },
        );
      }

      const { connection } = await performRefreshForRow(row, options.signal);
      return {
        ok: true,
        action: 'plugin.connection.refresh',
        provider: input.provider,
        refreshed: true,
        connection: toPublicConnection(connection, now()),
      };
    },

    async getUsableProviderCredential({
      ownerId: rawOwnerId,
      provider: providerId,
      connectionId,
      requiredScopes,
      signal,
    }) {
      const ownerId = assertVerifiedUserUuid(rawOwnerId);
      const env = getEnv();
      const row = await store.getConnection(ownerId, providerId, connectionId, { signal });
      if (!row) {
        throw new PluginConnectionError(
          'CONNECTION_NOT_FOUND',
          'Plugin connection was not found.',
          {
            status: 404,
            provider: providerId,
          },
        );
      }

      // Defense in depth: confirm exact owner match even if a custom store was injected.
      if (!safeEqualString(row.ownerId.toLowerCase(), ownerId)) {
        throw new PluginConnectionError(
          'CONNECTION_NOT_FOUND',
          'Plugin connection was not found.',
          {
            status: 404,
            provider: providerId,
          },
        );
      }

      if (row.status === 'revoked' || row.status === 'disconnected') {
        throw new PluginConnectionError(
          'CONNECTION_REVOKED',
          'This plugin connection is revoked or disconnected. Please reconnect the account.',
          { status: 401, provider: providerId, requiresReauth: true },
        );
      }
      if (row.status === 'needs_reauth') {
        throw new PluginConnectionError(
          'RECONNECTION_REQUIRED',
          'This plugin connection requires re-authorization before use.',
          { status: 401, provider: providerId, requiresReauth: true },
        );
      }

      if (requiredScopes && requiredScopes.length > 0) {
        const granted = new Set(row.grantedScopes);
        if (!requiredScopes.every((s) => granted.has(s))) {
          throw new PluginConnectionError(
            'INSUFFICIENT_SCOPE',
            'This plugin connection does not have the required authorization scopes for this action.',
            { status: 403, provider: providerId, requiresReauth: true },
          );
        }
      }

      const nowMs = now();
      if (isTokenExpiredOrExpiring(row.tokenExpiresAt, nowMs, TOKEN_REFRESH_BUFFER_MS)) {
        if (!row.refreshTokenEncrypted) {
          await store.transitionStatus(
            {
              expectedTokenVersion: row.tokenVersion,
              connectionId: row.id,
              ownerId,
              provider: providerId,
              status: 'expired',
              errorCode: 'TOKEN_EXPIRED',
              clearTokens: false,
              eventType: 'expired',
            },
            { signal },
          );
          throw new PluginConnectionError(
            'TOKEN_EXPIRED',
            'Your provider access token has expired. Please reconnect the account.',
            { status: 401, provider: providerId, requiresReauth: true },
          );
        }
        const refreshed = await performRefreshForRow(row, signal);
        return {
          connectionId: refreshed.connection.id,
          ownerId,
          provider: providerId,
          providerAccountId: refreshed.connection.providerAccountId,
          accessToken: refreshed.accessToken,
          scopes: [...refreshed.connection.grantedScopes],
          expiresAt: refreshed.connection.tokenExpiresAt,
          refreshedDuringAcquisition: true,
          metadata: sanitizePublicMetadata(refreshed.connection.accountMetadata),
        };
      }

      if (!row.accessTokenEncrypted) {
        throw new PluginConnectionError(
          'RECONNECTION_REQUIRED',
          'Stored credentials are missing. Please reconnect the account.',
          { status: 401, provider: providerId, requiresReauth: true },
        );
      }

      const { plaintext: accessToken } = decryptSecret(
        row.accessTokenEncrypted,
        buildTokenAad('access_token', ownerId, providerId),
        env,
      );

      return {
        connectionId: row.id,
        ownerId,
        provider: providerId,
        providerAccountId: row.providerAccountId,
        accessToken,
        scopes: [...row.grantedScopes],
        expiresAt: row.tokenExpiresAt,
        refreshedDuringAcquisition: false,
        metadata: sanitizePublicMetadata(row.accountMetadata),
      };
    },

    async reportProviderUnauthorized({ ownerId: rawOwnerId, provider, connectionId, signal }) {
      const ownerId = assertVerifiedUserUuid(rawOwnerId);
      const row = await store.getConnection(ownerId, provider, connectionId, { signal });
      if (!row) return { recovered: false };

      if (!row.refreshTokenEncrypted) {
        await store.transitionStatus(
          {
            expectedTokenVersion: row.tokenVersion,
            connectionId: row.id,
            ownerId,
            provider,
            status: 'revoked',
            errorCode: 'CONNECTION_REVOKED',
            clearTokens: true,
            eventType: 'revoked',
          },
          { signal },
        );
        return { recovered: false };
      }

      try {
        const refreshed = await performRefreshForRow(row, signal);
        return {
          recovered: true,
          credential: {
            connectionId: refreshed.connection.id,
            ownerId,
            provider,
            providerAccountId: refreshed.connection.providerAccountId,
            accessToken: refreshed.accessToken,
            scopes: [...refreshed.connection.grantedScopes],
            expiresAt: refreshed.connection.tokenExpiresAt,
            refreshedDuringAcquisition: true,
            metadata: sanitizePublicMetadata(refreshed.connection.accountMetadata),
          },
        };
      } catch (err) {
        if (
          err instanceof PluginConnectionError &&
          (err.code === 'RECONNECTION_REQUIRED' || err.code === 'CONNECTION_REVOKED')
        ) {
          return { recovered: false };
        }
        throw err;
      }
    },

    async connectWithAccessToken(rawOwnerId, input, options = {}) {
      const ownerId = assertVerifiedUserUuid(rawOwnerId);
      const env = getEnv();
      const providerId = input.provider;

      // Only providers whose descriptor advertises a token flow may be connected
      // this way; everything else must use its own (implemented) flow.
      const descriptor = getPluginProvider(providerId).describe(env);
      if (descriptor.connectionMode !== 'pat') {
        throw new PluginConnectionError(
          'VALIDATION_ERROR',
          'This provider does not support personal access token connections.',
          { status: 400, provider: providerId },
        );
      }
      assertServerProvidersEnabled(env, providerId);
      if (!isPluginEncryptionConfigured(env)) {
        throw new PluginConnectionError(
          'ENCRYPTION_UNAVAILABLE',
          'Plugin credential encryption is not configured on this deployment.',
          { status: 503, provider: providerId },
        );
      }

      const provider = getPluginProvider(providerId);
      const accessToken = input.accessToken.trim();

      // Verify live acceptance BEFORE persisting anything, so an invalid or
      // revoked token is never stored (even briefly).
      const identity = await provider.fetchIdentity({
        env,
        accessToken,
        tokenResponseMeta: { authMethod: 'personal_access_token' },
        signal: options.signal,
        fetchImpl,
      });

      const nowMs = now();
      const encryptedAccess = encryptSecret(
        accessToken,
        buildTokenAad('access_token', ownerId, providerId),
        env,
      );

      const saved = await store.upsertConnection(
        {
          ownerId,
          provider: providerId,
          providerAccountId: identity.id,
          providerAccountLabel: identity.label,
          providerAccountEmail: identity.email,
          accountMetadata: {
            ...sanitizePublicMetadata(identity.metadata),
            authMethod: 'personal_access_token',
            scopesVerifiedByProvider: false,
          },
          accessTokenEncrypted: encryptedAccess.envelope,
          refreshTokenEncrypted: null,
          encryptionKeyId: encryptedAccess.keyId,
          grantedScopes: [],
          // A personal access token has no provider-reported expiry we can
          // trust; it stays usable until the provider starts rejecting it.
          tokenExpiresAt: null,
          refreshTokenExpiresAt: null,
        },
        { signal: options.signal },
      );

      return {
        ok: true,
        action: 'plugin.connection.pat',
        provider: providerId,
        connection: toPublicConnection(saved, nowMs),
      };
    },
  };

  return service;
}

let testOverrideService: PluginConnectionService | null = null;
const defaultService = createPluginConnectionService();

export function getPluginConnectionService(): PluginConnectionService {
  return testOverrideService ?? defaultService;
}

/** Vitest injection hook; never called in production code. */
export function setPluginConnectionServiceForTests(service: PluginConnectionService | null): void {
  testOverrideService = service;
}

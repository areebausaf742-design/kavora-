/**
 * Canonical types and strict Zod v4 request schemas for Kavora's secure
 * per-user plugin connections subsystem.
 *
 * NOTE: Agent 3's contract files (`src/features/plugins/contracts.ts`,
 * `src/server/plugins/contracts.ts`) are not yet on `main` (`3b23dda`).
 * Keeping these types inside Agent 2's exclusively owned directory avoids
 * touching unowned files and allows trivial re-export/alignment once
 * `feat/plugins-orchestrator` is merged.
 */

import { z } from 'zod';

export const PLUGIN_PROVIDER_IDS = ['github', 'supabase', 'vercel', 'linear', 'figma'] as const;

export type PluginProviderId = (typeof PLUGIN_PROVIDER_IDS)[number];

export const PLUGIN_CONNECTION_STATUSES = [
  'connected',
  'expired',
  'needs_reauth',
  'revoked',
  'disconnected',
  'error',
] as const;

export type PluginConnectionStatus = (typeof PLUGIN_CONNECTION_STATUSES)[number];

export type RemoteRevocationOutcome =
  'revoked' | 'already_revoked' | 'failed' | 'skipped' | 'unsupported';

export type PluginConnectionEventType =
  | 'oauth_started'
  | 'connected'
  | 'reconnected'
  | 'refreshed'
  | 'refresh_failed'
  | 'expired'
  | 'revoked'
  | 'disconnected'
  | 'oauth_failed'
  | 'oauth_replayed';

export type PluginConnectionErrorCode =
  | 'AUTH_UNAVAILABLE'
  | 'UNAUTHENTICATED'
  | 'ACCOUNT_MISMATCH'
  | 'CROSS_ORIGIN_REJECTED'
  | 'PERSISTENCE_UNAVAILABLE'
  | 'ENCRYPTION_UNAVAILABLE'
  | 'SERVER_PROVIDERS_DISABLED'
  | 'PROVIDER_NOT_CONFIGURED'
  | 'PROVIDER_NOT_IMPLEMENTED'
  | 'RATE_LIMITED'
  | 'RATE_LIMIT_BACKEND_UNAVAILABLE'
  | 'PAYLOAD_TOO_LARGE'
  | 'INVALID_JSON'
  | 'INVALID_ACTION'
  | 'VALIDATION_ERROR'
  | 'INVALID_SCOPE'
  | 'INSUFFICIENT_SCOPE'
  | 'INVALID_REDIRECT_URI'
  | 'INVALID_OAUTH_STATE'
  | 'OAUTH_STATE_EXPIRED'
  | 'OAUTH_STATE_REPLAYED'
  | 'OAUTH_STATE_QUOTA_EXCEEDED'
  | 'PROVIDER_MISMATCH'
  | 'INVALID_CALLBACK'
  | 'PROVIDER_AUTH_DENIED'
  | 'PROVIDER_CODE_EXPIRED'
  | 'CONNECTION_NOT_FOUND'
  | 'REFRESH_UNSUPPORTED'
  | 'TOKEN_EXPIRED'
  | 'RECONNECTION_REQUIRED'
  | 'CONNECTION_REVOKED'
  | 'CONCURRENT_MODIFICATION'
  | 'PROVIDER_RATE_LIMITED'
  | 'IDENTITY_VERIFICATION_FAILED'
  | 'PROVIDER_UNAVAILABLE'
  | 'REQUEST_ABORTED'
  | 'INTERNAL_ERROR';

export type EnvSource = Record<string, string | undefined>;

export interface PluginValidationDetail {
  path: string;
  code: string;
  message: string;
}

/**
 * How the browser establishes a connection for this provider.
 *
 * - `oauth`        — full OAuth 2.0 redirect flow with a working callback route.
 * - `pat`          — the user pastes a provider Personal Access Token into an
 *                    inline modal; the server verifies it and encrypts it.
 * - `unavailable`  — the adapter exists but is not wired up end to end yet, so
 *                    the UI must show a disabled "Coming soon" action instead
 *                    of a Connect button that silently does nothing.
 */
export const PLUGIN_CONNECTION_MODES = ['oauth', 'pat', 'unavailable'] as const;

export type PluginConnectionMode = (typeof PLUGIN_CONNECTION_MODES)[number];

export interface PluginProviderDescriptor {
  id: PluginProviderId;
  displayName: string;
  configured: boolean;
  /** True only when the deployment holds this provider's OAuth client credentials. */
  oauthConfigured?: boolean;
  /** False when the provider cannot be connected yet (adapter not wired up). */
  implemented: boolean;
  connectionMode: PluginConnectionMode;
  authFlow: 'oauth2_authorization_code' | 'personal_access_token';
  appModel: string;
  pkceSupported: boolean;
  pkceRequired: boolean;
  pkceMethod: 'S256';
  scopeModel:
    'oauth_scopes' | 'app_permissions_only' | 'app_configured_scopes' | 'oidc_plus_app_permissions';
  defaultScopes: string[];
  allowedScopes: string[];
  refreshSupported: boolean;
  refreshTokenRotates: boolean;
  remoteRevocationSupported: boolean;
  remoteRevocationStability: 'stable' | 'experimental' | 'unsupported';
  manualRevocationUrl: string;
  authorizationCodeTtlSeconds: number | null;
  defaultAccessTokenTtlSeconds: number | null;
  notes: string;
}

export interface PublicPluginAccount {
  id: string;
  label: string | null;
  email: string | null;
  metadata: Record<string, unknown>;
}

/**
 * Client- and AI-model-safe connection projection.
 * NEVER contains tokens, encrypted envelopes, IVs, tags, verifiers, or secrets.
 */
export interface PublicPluginConnection {
  id: string;
  provider: PluginProviderId;
  status: PluginConnectionStatus;
  account: PublicPluginAccount;
  scopes: string[];
  scopesVerifiedByProvider: boolean;
  expiresAt: string | null;
  expiresInSeconds: number | null;
  refreshTokenExpiresAt: string | null;
  canRefresh: boolean;
  requiresReauth: boolean;
  lastErrorCode: PluginConnectionErrorCode | null;
  connectedAt: string;
  lastRefreshedAt: string | null;
  lastVerifiedAt: string | null;
  updatedAt: string;
}

export interface ReconnectionInfo {
  required: boolean;
  reason: string | null;
  canRefresh: boolean;
  recommendedAction: 'none' | 'connect' | 'refresh' | 'reconnect';
}

/** Internal database row representation (server-only, never serialized to clients). */
export interface StoredPluginConnection {
  id: string;
  ownerId: string;
  provider: PluginProviderId;
  providerAccountId: string;
  providerAccountLabel: string | null;
  providerAccountEmail: string | null;
  accountMetadata: Record<string, unknown>;
  accessTokenEncrypted: string | null;
  refreshTokenEncrypted: string | null;
  /** Optional hint when RPC returned a secret-free projection (e.g. upsert/rotate). */
  hasRefreshTokenHint?: boolean;
  encryptionKeyId: string | null;
  grantedScopes: string[];
  tokenExpiresAt: string | null;
  refreshTokenExpiresAt: string | null;
  status: PluginConnectionStatus;
  lastErrorCode: PluginConnectionErrorCode | null;
  tokenVersion: number;
  connectedAt: string;
  lastRefreshedAt: string | null;
  lastVerifiedAt: string | null;
  disconnectedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoredOAuthState {
  id: string;
  stateHash: string;
  ownerId: string;
  provider: PluginProviderId;
  browserBindingHash: string;
  codeVerifierEncrypted: string;
  redirectUri: string;
  requestedScopes: string[];
  returnTo: string;
  metadata: Record<string, unknown>;
  createdAt: string;
  expiresAt: string;
  consumedAt: string | null;
}

export type ConsumeOAuthStateResult =
  | { outcome: 'consumed'; state: StoredOAuthState }
  | { outcome: 'not_found' }
  | { outcome: 'binding_mismatch' }
  | { outcome: 'expired' }
  | { outcome: 'replayed' };

export interface CreateOAuthStateInput {
  stateHash: string;
  ownerId: string;
  provider: PluginProviderId;
  browserBindingHash: string;
  codeVerifierEncrypted: string;
  redirectUri: string;
  requestedScopes: string[];
  returnTo: string;
  metadata: Record<string, unknown>;
  expiresAt: string;
}

export interface UpsertPluginConnectionInput {
  ownerId: string;
  provider: PluginProviderId;
  providerAccountId: string;
  providerAccountLabel: string | null;
  providerAccountEmail: string | null;
  accountMetadata: Record<string, unknown>;
  accessTokenEncrypted: string;
  refreshTokenEncrypted: string | null;
  encryptionKeyId: string;
  grantedScopes: string[];
  tokenExpiresAt: string | null;
  refreshTokenExpiresAt: string | null;
}

export interface RotatePluginTokensInput {
  connectionId: string;
  ownerId: string;
  provider: PluginProviderId;
  expectedTokenVersion: number;
  accessTokenEncrypted: string;
  refreshTokenEncrypted: string | null;
  encryptionKeyId: string;
  grantedScopes?: string[] | null;
  tokenExpiresAt: string | null;
  refreshTokenExpiresAt?: string | null;
}

export interface TransitionConnectionStatusInput {
  /** When supplied, stale provider responses cannot change newer credentials. */
  expectedTokenVersion?: number;
  connectionId: string;
  ownerId: string;
  provider: PluginProviderId;
  status: PluginConnectionStatus;
  errorCode: PluginConnectionErrorCode | null;
  clearTokens: boolean;
  markVerified?: boolean;
  eventType?: PluginConnectionEventType | null;
}

export interface StoreRequestOptions {
  signal?: AbortSignal;
}

export interface PluginConnectionStore {
  createOAuthState(
    input: CreateOAuthStateInput,
    options?: StoreRequestOptions,
  ): Promise<{ id: string }>;
  consumeOAuthState(
    stateHash: string,
    browserBindingHash: string,
    options?: StoreRequestOptions,
  ): Promise<ConsumeOAuthStateResult>;
  listConnectionsByOwner(
    ownerId: string,
    provider?: PluginProviderId,
    options?: StoreRequestOptions,
  ): Promise<StoredPluginConnection[]>;
  getConnection(
    ownerId: string,
    provider: PluginProviderId,
    connectionId?: string,
    options?: StoreRequestOptions,
  ): Promise<StoredPluginConnection | null>;
  upsertConnection(
    input: UpsertPluginConnectionInput,
    options?: StoreRequestOptions,
  ): Promise<StoredPluginConnection>;
  rotateTokens(
    input: RotatePluginTokensInput,
    options?: StoreRequestOptions,
  ): Promise<
    | { status: 'updated'; connection: StoredPluginConnection }
    | { status: 'conflict' }
    | { status: 'not_found' }
  >;
  transitionStatus(
    input: TransitionConnectionStatusInput,
    options?: StoreRequestOptions,
  ): Promise<StoredPluginConnection | null>;
  deleteConnection(
    ownerId: string,
    provider: PluginProviderId,
    connectionId?: string,
    options?: StoreRequestOptions,
  ): Promise<{ deleted: boolean; id: string | null }>;
  recordOAuthFailure(
    ownerId: string,
    provider: PluginProviderId,
    errorCode: PluginConnectionErrorCode,
    options?: StoreRequestOptions,
  ): Promise<void>;
}

/** Provider adapter contract (implemented strictly against official provider APIs). */
export interface ProviderStartOptions {
  organizationSlug?: string;
  projectRef?: string;
  prompt?: 'consent' | 'login';
}

export interface ExchangedTokenSet {
  accessToken: string;
  refreshToken: string | null;
  tokenType: string;
  expiresInSeconds: number | null;
  refreshTokenExpiresInSeconds: number | null;
  grantedScopes: string[];
  scopesVerifiedByProvider: boolean;
  rawIdentityHints?: Record<string, unknown>;
}

export interface RefreshedTokenSet {
  accessToken: string;
  refreshToken: string | null;
  expiresInSeconds: number | null;
  refreshTokenExpiresInSeconds: number | null;
  grantedScopes: string[] | null;
}

export interface VerifiedProviderIdentity {
  id: string;
  label: string | null;
  email: string | null;
  metadata: Record<string, unknown>;
}

export interface PluginOAuthProvider {
  readonly id: PluginProviderId;
  readonly expectedIssuer?: string;
  isConfigured(env: EnvSource): boolean;
  describe(env: EnvSource): PluginProviderDescriptor;
  validateRequestedScopes(scopes: readonly string[] | undefined, env: EnvSource): string[];
  buildAuthorizationUrl(params: {
    env: EnvSource;
    redirectUri: string;
    state: string;
    codeChallenge: string;
    scopes: readonly string[];
    options?: ProviderStartOptions;
  }): string;
  exchangeCode(params: {
    env: EnvSource;
    code: string;
    codeVerifier: string;
    redirectUri: string;
    requestedScopes: readonly string[];
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  }): Promise<ExchangedTokenSet>;
  refreshToken(params: {
    env: EnvSource;
    refreshToken: string;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  }): Promise<RefreshedTokenSet>;
  fetchIdentity(params: {
    env: EnvSource;
    accessToken: string;
    tokenResponseMeta?: Record<string, unknown>;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  }): Promise<VerifiedProviderIdentity>;
  revokeToken(params: {
    env: EnvSource;
    accessToken: string | null;
    refreshToken: string | null;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  }): Promise<RemoteRevocationOutcome>;
}

/** Server-only decrypted credential passed to Agent 3's tool execution runtime. */
export interface UsableProviderCredential {
  connectionId: string;
  ownerId: string;
  provider: PluginProviderId;
  providerAccountId: string;
  accessToken: string;
  scopes: string[];
  expiresAt: string | null;
  refreshedDuringAcquisition: boolean;
  metadata: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Discriminated Action Constants & Strict Zod v4 Request Schemas
// ---------------------------------------------------------------------------
export const PLUGIN_GET_ACTIONS = [
  'plugin.connections.list',
  'plugin.connection.callback',
] as const;

export const PLUGIN_POST_ACTIONS = [
  'plugin.connection.start',
  'plugin.connection.pat',
  'plugin.connection.disconnect',
  'plugin.connection.status',
  'plugin.connection.refresh',
] as const;

export type PluginGetAction = (typeof PLUGIN_GET_ACTIONS)[number];
export type PluginPostAction = (typeof PLUGIN_POST_ACTIONS)[number];

export const providerIdSchema = z.enum(PLUGIN_PROVIDER_IDS);

const uuidSchema = z.string().uuid();

const scopeItemSchema = z
  .string()
  .trim()
  .min(1, 'Scope must not be empty.')
  .max(128, 'Scope is too long.')
  .regex(/^[A-Za-z0-9:._/-]+$/, 'Scope contains unsupported characters.');

const slugOrRefSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/, 'Identifier contains unsupported characters.');

export const startConnectionSchema = z
  .object({
    action: z.literal('plugin.connection.start'),
    provider: providerIdSchema,
    scopes: z.array(scopeItemSchema).max(32).optional(),
    redirectUri: z.string().min(1).max(1024).optional(),
    returnTo: z.string().min(1).max(256).optional(),
    options: z
      .object({
        organizationSlug: slugOrRefSchema.optional(),
        projectRef: slugOrRefSchema.optional(),
        prompt: z.enum(['consent', 'login']).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/**
 * Personal access token submission (Supabase today).
 *
 * The token is only ever accepted in a same-origin POST body: it must never be
 * a query parameter, where it would land in logs, Referer headers and history.
 * The shape check is deliberately loose about the exact provider prefix so a
 * future provider can reuse it, but bounds length and rejects whitespace and
 * control characters that would corrupt an Authorization header.
 */
export const patConnectionSchema = z
  .object({
    action: z.literal('plugin.connection.pat'),
    provider: providerIdSchema,
    accessToken: z
      .string()
      .trim()
      .min(20, 'Access token looks too short to be valid.')
      .max(512, 'Access token is too long.')
      .regex(/^[A-Za-z0-9._~+/=-]+$/, 'Access token contains unsupported characters.'),
  })
  .strict();

export const disconnectConnectionSchema = z
  .object({
    action: z.literal('plugin.connection.disconnect'),
    provider: providerIdSchema,
    connectionId: uuidSchema.optional(),
    revokeRemote: z.boolean().optional(),
  })
  .strict();

export const statusConnectionSchema = z
  .object({
    action: z.literal('plugin.connection.status'),
    provider: providerIdSchema,
    connectionId: uuidSchema.optional(),
    verifyUpstream: z.boolean().optional(),
  })
  .strict();

export const refreshConnectionSchema = z
  .object({
    action: z.literal('plugin.connection.refresh'),
    provider: providerIdSchema,
    connectionId: uuidSchema.optional(),
  })
  .strict();

export type StartConnectionInput = z.infer<typeof startConnectionSchema>;
export type PatConnectionInput = z.infer<typeof patConnectionSchema>;
export type DisconnectConnectionInput = z.infer<typeof disconnectConnectionSchema>;
export type StatusConnectionInput = z.infer<typeof statusConnectionSchema>;
export type RefreshConnectionInput = z.infer<typeof refreshConnectionSchema>;

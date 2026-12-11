/**
 * Server-only PostgREST persistence store for `kavora_plugin_connections`,
 * `kavora_plugin_oauth_states`, and `kavora_plugin_connection_events`.
 *
 * Security invariants:
 * - Strictly requires `SUPABASE_SERVICE_ROLE_KEY` (never falls back to anon key).
 * - Fails closed with `503 PERSISTENCE_UNAVAILABLE` when unconfigured or unreachable.
 * - All multi-table writes run atomically through the allowlisted Postgres RPCs
 *   defined in `supabase/migrations/20261206120000_plugin_connections.sql`.
 * - Every read explicitly asserts `row.owner_id === ownerId` as defense in depth.
 * - `listConnectionsByOwner` never selects `access_token_encrypted` or `refresh_token_encrypted`.
 * - Never surfaces raw Postgres / PostgREST error text to callers.
 */

import { resolveSecureSupabaseUrl } from '@/server/supabase/url-policy';
import { isAbortError, PluginConnectionError } from './errors';
import type {
  ConsumeOAuthStateResult,
  CreateOAuthStateInput,
  EnvSource,
  PluginConnectionErrorCode,
  PluginConnectionStatus,
  PluginConnectionStore,
  PluginProviderId,
  RotatePluginTokensInput,
  StoredOAuthState,
  StoredPluginConnection,
  StoreRequestOptions,
  TransitionConnectionStatusInput,
  UpsertPluginConnectionInput,
} from './types';

const UPSTREAM_TIMEOUT_MS = 10_000;
const CONNECTIONS_TABLE = 'kavora_plugin_connections';
const EVENTS_TABLE = 'kavora_plugin_connection_events';

const ALLOWED_RPCS = new Set([
  'kavora_create_plugin_oauth_state',
  'kavora_purge_expired_plugin_oauth_states',
  'kavora_consume_plugin_oauth_state',
  'kavora_upsert_plugin_connection',
  'kavora_rotate_plugin_tokens',
  'kavora_transition_plugin_connection_status',
  'kavora_transition_plugin_status_if_version',
  'kavora_delete_plugin_connection',
]);

interface SupabaseSettings {
  url: string;
  key: string;
}

function getSupabaseSettings(env: EnvSource): SupabaseSettings | null {
  // HTTPS is required in production (loopback HTTP only in dev/test). An
  // insecure URL is treated as unconfigured so the service-role key is never
  // sent over plain HTTP. See `src/server/supabase/url-policy.ts`.
  const url = resolveSecureSupabaseUrl(env);
  const key = env.SUPABASE_SERVICE_ROLE_KEY?.trim() || '';
  if (!url || !key) return null;
  return { url, key };
}

export function isPluginPersistenceConfigured(env: EnvSource = process.env): boolean {
  return getSupabaseSettings(env) !== null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function errorName(error: unknown): string {
  // Even Error.name can contain opaque credentials. Log only fixed metadata.
  return error instanceof Error ? 'Error' : 'NonError';
}

function logPersistenceFailure(
  event: string,
  fields: Record<string, string | number | boolean | null>,
): void {
  // Keep logs useful for operators while never logging request URLs, owner IDs,
  // raw PostgREST messages, credentials, tokens, OAuth codes, or cookies.
  console.error(`[plugins.persistence] ${event}`, fields);
}

async function parseJsonOrNull(response: Response, operation: string): Promise<unknown | null> {
  try {
    return await response.json();
  } catch (error) {
    logPersistenceFailure('invalid_json_response', {
      operation,
      httpStatus: response.status,
      errorName: errorName(error),
    });
    return null;
  }
}

async function logPostgrestFailure(operation: string, response: Response): Promise<string | null> {
  const payload = await parseJsonOrNull(response.clone(), `${operation}.error`);
  const code =
    isRecord(payload) &&
    typeof payload.code === 'string' &&
    /^(?:[0-9A-Z]{5}|PGRST\d{3})$/.test(payload.code)
      ? payload.code
      : null;
  logPersistenceFailure('postgrest_request_failed', {
    operation,
    httpStatus: response.status,
    databaseCode: code ?? 'UNKNOWN',
  });
  return code;
}

function mapConnectionRow(
  raw: unknown,
  expectedOwnerId: string,
  includeCiphertext: boolean,
): StoredPluginConnection {
  if (!isRecord(raw)) {
    throw new PluginConnectionError(
      'PERSISTENCE_UNAVAILABLE',
      'Persistent plugin storage returned a malformed connection record.',
      { status: 503 },
    );
  }
  const ownerId = asString(raw.owner_id)?.toLowerCase();
  const id = asString(raw.id);
  const provider = asString(raw.provider) as PluginProviderId | null;
  const providerAccountId = asString(raw.provider_account_id);
  const status = asString(raw.status) as PluginConnectionStatus | null;
  const connectedAt = asString(raw.connected_at);
  const createdAt = asString(raw.created_at);
  const updatedAt = asString(raw.updated_at);
  const tokenVersion = Number(raw.token_version);

  if (
    !ownerId ||
    ownerId !== expectedOwnerId.toLowerCase() ||
    !id ||
    !provider ||
    !providerAccountId ||
    !status ||
    !connectedAt ||
    !createdAt ||
    !updatedAt ||
    !Number.isSafeInteger(tokenVersion) ||
    tokenVersion < 1
  ) {
    throw new PluginConnectionError(
      'PERSISTENCE_UNAVAILABLE',
      'Persistent plugin storage returned an invalid or mismatched connection record.',
      { status: 503 },
    );
  }

  const rawRefresh = asString(raw.refresh_token_encrypted);
  const hasRefreshHint =
    typeof raw.has_refresh_token === 'boolean' ? raw.has_refresh_token : rawRefresh !== null;

  return {
    id,
    ownerId,
    provider,
    providerAccountId,
    providerAccountLabel: asString(raw.provider_account_label),
    providerAccountEmail: asString(raw.provider_account_email),
    accountMetadata: asRecord(raw.account_metadata),
    accessTokenEncrypted: includeCiphertext ? asString(raw.access_token_encrypted) : null,
    refreshTokenEncrypted: includeCiphertext ? rawRefresh : null,
    hasRefreshTokenHint: hasRefreshHint,
    encryptionKeyId: asString(raw.encryption_key_id),
    grantedScopes: asStringArray(raw.granted_scopes),
    tokenExpiresAt: asString(raw.token_expires_at),
    refreshTokenExpiresAt: asString(raw.refresh_token_expires_at),
    status,
    lastErrorCode: asString(raw.last_error_code) as PluginConnectionErrorCode | null,
    tokenVersion,
    connectedAt,
    lastRefreshedAt: asString(raw.last_refreshed_at),
    lastVerifiedAt: asString(raw.last_verified_at),
    disconnectedAt: asString(raw.disconnected_at),
    createdAt,
    updatedAt,
  };
}

function mapOAuthStateRow(raw: unknown): StoredOAuthState {
  if (!isRecord(raw)) {
    throw new PluginConnectionError(
      'PERSISTENCE_UNAVAILABLE',
      'Persistent plugin storage returned a malformed OAuth state record.',
      { status: 503 },
    );
  }
  const id = asString(raw.id);
  const stateHash = asString(raw.state_hash);
  const ownerId = asString(raw.owner_id)?.toLowerCase();
  const provider = asString(raw.provider) as PluginProviderId | null;
  const browserBindingHash = asString(raw.browser_binding_hash);
  const codeVerifierEncrypted = asString(raw.code_verifier_encrypted);
  const redirectUri = asString(raw.redirect_uri);
  const returnTo = asString(raw.return_to) ?? '/';
  const createdAt = asString(raw.created_at);
  const expiresAt = asString(raw.expires_at);

  if (
    !id ||
    !stateHash ||
    !ownerId ||
    !provider ||
    !browserBindingHash ||
    !codeVerifierEncrypted ||
    !redirectUri ||
    !createdAt ||
    !expiresAt
  ) {
    throw new PluginConnectionError(
      'PERSISTENCE_UNAVAILABLE',
      'Persistent plugin storage returned an incomplete OAuth state record.',
      { status: 503 },
    );
  }

  return {
    id,
    stateHash,
    ownerId,
    provider,
    browserBindingHash,
    codeVerifierEncrypted,
    redirectUri,
    requestedScopes: asStringArray(raw.requested_scopes),
    returnTo,
    metadata: asRecord(raw.metadata),
    createdAt,
    expiresAt,
    consumedAt: asString(raw.consumed_at),
  };
}

function buildSignal(parent?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(UPSTREAM_TIMEOUT_MS);
  return parent ? AbortSignal.any([parent, timeout]) : timeout;
}

async function readSqlState(response: Response, operation: string): Promise<string | null> {
  return logPostgrestFailure(operation, response);
}

export class PostgrestPluginConnectionStore implements PluginConnectionStore {
  private readonly env: EnvSource;
  private readonly fetchImpl: typeof fetch;

  constructor(options: { env?: EnvSource; fetchImpl?: typeof fetch } = {}) {
    this.env = options.env ?? process.env;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  private requireSettings(): SupabaseSettings {
    const settings = getSupabaseSettings(this.env);
    if (!settings) {
      throw new PluginConnectionError(
        'PERSISTENCE_UNAVAILABLE',
        'Plugin connection storage is not configured on this deployment.',
        { status: 503 },
      );
    }
    return settings;
  }

  private async request(url: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
    try {
      return await this.fetchImpl(url, {
        cache: 'no-store',
        redirect: 'error',
        ...init,
        signal: buildSignal(signal),
      });
    } catch (error) {
      if (signal?.aborted) {
        throw new PluginConnectionError('REQUEST_ABORTED', 'Request was cancelled.', {
          status: 499,
        });
      }
      const timedOut = isAbortError(error);
      logPersistenceFailure('request_failed', {
        errorName: errorName(error),
        timedOut,
      });
      if (timedOut) {
        throw new PluginConnectionError(
          'PERSISTENCE_UNAVAILABLE',
          'Plugin connection storage request timed out.',
          { status: 503 },
        );
      }
      throw new PluginConnectionError(
        'PERSISTENCE_UNAVAILABLE',
        'Plugin connection storage is temporarily unavailable.',
        { status: 503 },
      );
    }
  }

  private async callRpc(
    fn: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Response> {
    if (!ALLOWED_RPCS.has(fn)) {
      throw new PluginConnectionError('INTERNAL_ERROR', 'Disallowed persistence RPC.', {
        status: 500,
      });
    }
    const settings = this.requireSettings();
    return this.request(
      `${settings.url}/rest/v1/rpc/${fn}`,
      {
        method: 'POST',
        headers: {
          apikey: settings.key,
          Authorization: `Bearer ${settings.key}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(args),
      },
      signal,
    );
  }

  async createOAuthState(
    input: CreateOAuthStateInput,
    options?: StoreRequestOptions,
  ): Promise<{ id: string }> {
    const res = await this.callRpc(
      'kavora_create_plugin_oauth_state',
      {
        p_state_hash: input.stateHash,
        p_owner_id: input.ownerId,
        p_provider: input.provider,
        p_browser_binding_hash: input.browserBindingHash,
        p_code_verifier_encrypted: input.codeVerifierEncrypted,
        p_redirect_uri: input.redirectUri,
        p_requested_scopes: input.requestedScopes,
        p_return_to: input.returnTo,
        p_metadata: input.metadata,
        p_expires_at: input.expiresAt,
      },
      options?.signal,
    );

    if (!res.ok) {
      const sqlState = await readSqlState(res, 'create_oauth_state');
      if (sqlState === '54000') {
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

    const id: unknown = await parseJsonOrNull(res, 'create_oauth_state');
    if (typeof id !== 'string' || !id) {
      throw new PluginConnectionError(
        'PERSISTENCE_UNAVAILABLE',
        'Persistence returned an invalid OAuth state identifier.',
        { status: 503, provider: input.provider },
      );
    }
    // Use the RPC's default retention so recent expired/consumed states can still
    // be classified on callback. Housekeeping must not prevent authorization.
    try {
      const cleanup = await this.callRpc(
        'kavora_purge_expired_plugin_oauth_states',
        {},
        options?.signal,
      );
      if (!cleanup.ok) await logPostgrestFailure('purge_expired_oauth_states', cleanup);
    } catch {
      // callRpc already handles transport failures; the state was created successfully.
    }
    return { id };
  }

  async consumeOAuthState(
    stateHash: string,
    browserBindingHash: string,
    options?: StoreRequestOptions,
  ): Promise<ConsumeOAuthStateResult> {
    const res = await this.callRpc(
      'kavora_consume_plugin_oauth_state',
      {
        p_state_hash: stateHash,
        p_browser_binding_hash: browserBindingHash,
      },
      options?.signal,
    );

    if (!res.ok) {
      await logPostgrestFailure('consume_oauth_state', res);
      throw new PluginConnectionError(
        'PERSISTENCE_UNAVAILABLE',
        'Could not validate OAuth authorization state.',
        { status: 503 },
      );
    }

    const body: unknown = await parseJsonOrNull(res, 'consume_oauth_state');
    if (!isRecord(body) || typeof body.outcome !== 'string') {
      throw new PluginConnectionError(
        'PERSISTENCE_UNAVAILABLE',
        'Persistence returned a malformed OAuth state outcome.',
        { status: 503 },
      );
    }

    if (body.outcome === 'consumed') {
      return { outcome: 'consumed', state: mapOAuthStateRow(body.state) };
    }
    if (
      body.outcome === 'not_found' ||
      body.outcome === 'binding_mismatch' ||
      body.outcome === 'expired' ||
      body.outcome === 'replayed'
    ) {
      return { outcome: body.outcome };
    }
    throw new PluginConnectionError(
      'PERSISTENCE_UNAVAILABLE',
      'Persistence returned an unrecognized OAuth state outcome.',
      { status: 503 },
    );
  }

  async listConnectionsByOwner(
    ownerId: string,
    provider?: PluginProviderId,
    options?: StoreRequestOptions,
  ): Promise<StoredPluginConnection[]> {
    const settings = this.requireSettings();
    const url = new URL(`${settings.url}/rest/v1/${CONNECTIONS_TABLE}`);
    // Explicitly omit both access_token_encrypted and refresh_token_encrypted on list reads.
    url.searchParams.set(
      'select',
      [
        'id',
        'owner_id',
        'provider',
        'provider_account_id',
        'provider_account_label',
        'provider_account_email',
        'account_metadata',
        'has_refresh_token',
        'encryption_key_id',
        'granted_scopes',
        'token_expires_at',
        'refresh_token_expires_at',
        'status',
        'last_error_code',
        'token_version',
        'connected_at',
        'last_refreshed_at',
        'last_verified_at',
        'disconnected_at',
        'created_at',
        'updated_at',
      ].join(','),
    );
    url.searchParams.set('owner_id', `eq.${ownerId}`);
    if (provider) {
      url.searchParams.set('provider', `eq.${provider}`);
    }
    url.searchParams.set('order', 'provider.asc');
    url.searchParams.set('limit', '16');

    const res = await this.request(
      url.toString(),
      {
        method: 'GET',
        headers: {
          apikey: settings.key,
          Authorization: `Bearer ${settings.key}`,
          Accept: 'application/json',
        },
      },
      options?.signal,
    );

    if (!res.ok) {
      const databaseCode = await logPostgrestFailure('list_connections', res);
      const schemaCodes = new Set(['PGRST204', 'PGRST205', '42P01', '42703']);
      const schemaUnavailable = databaseCode !== null && schemaCodes.has(databaseCode);
      throw new PluginConnectionError(
        'PERSISTENCE_UNAVAILABLE',
        schemaUnavailable
          ? 'Plugin connection schema is missing or out of date. Apply supabase/migrations/20261206120000_plugin_connections.sql in Supabase.'
          : 'Could not load plugin connections. Verify Supabase connectivity and the plugin connection migration.',
        { status: 503 },
      );
    }

    const rows: unknown = await parseJsonOrNull(res, 'list_connections');
    if (!Array.isArray(rows)) {
      throw new PluginConnectionError(
        'PERSISTENCE_UNAVAILABLE',
        'Plugin connection storage returned a malformed list response.',
        { status: 503 },
      );
    }

    return rows.map((row) => mapConnectionRow(row, ownerId, false));
  }

  async getConnection(
    ownerId: string,
    provider: PluginProviderId,
    connectionId?: string,
    options?: StoreRequestOptions,
  ): Promise<StoredPluginConnection | null> {
    const settings = this.requireSettings();
    const url = new URL(`${settings.url}/rest/v1/${CONNECTIONS_TABLE}`);
    url.searchParams.set(
      'select',
      [
        'id',
        'owner_id',
        'provider',
        'provider_account_id',
        'provider_account_label',
        'provider_account_email',
        'account_metadata',
        'access_token_encrypted',
        'refresh_token_encrypted',
        'encryption_key_id',
        'granted_scopes',
        'token_expires_at',
        'refresh_token_expires_at',
        'status',
        'last_error_code',
        'token_version',
        'connected_at',
        'last_refreshed_at',
        'last_verified_at',
        'disconnected_at',
        'created_at',
        'updated_at',
      ].join(','),
    );
    url.searchParams.set('owner_id', `eq.${ownerId}`);
    url.searchParams.set('provider', `eq.${provider}`);
    if (connectionId) {
      url.searchParams.set('id', `eq.${connectionId}`);
    }
    url.searchParams.set('limit', '1');

    const res = await this.request(
      url.toString(),
      {
        method: 'GET',
        headers: {
          apikey: settings.key,
          Authorization: `Bearer ${settings.key}`,
          Accept: 'application/json',
        },
      },
      options?.signal,
    );

    if (!res.ok) {
      await logPostgrestFailure('get_connection', res);
      throw new PluginConnectionError(
        'PERSISTENCE_UNAVAILABLE',
        'Could not load plugin connection.',
        { status: 503, provider },
      );
    }

    const rows: unknown = await parseJsonOrNull(res, 'get_connection');
    if (!Array.isArray(rows) || rows.length > 1) {
      throw new PluginConnectionError(
        'PERSISTENCE_UNAVAILABLE',
        'Plugin connection storage returned a malformed response.',
        { status: 503, provider },
      );
    }
    if (rows.length === 0) return null;
    return mapConnectionRow(rows[0], ownerId, true);
  }

  async upsertConnection(
    input: UpsertPluginConnectionInput,
    options?: StoreRequestOptions,
  ): Promise<StoredPluginConnection> {
    const res = await this.callRpc(
      'kavora_upsert_plugin_connection',
      {
        p_owner_id: input.ownerId,
        p_provider: input.provider,
        p_provider_account_id: input.providerAccountId,
        p_provider_account_label: input.providerAccountLabel,
        p_provider_account_email: input.providerAccountEmail,
        p_account_metadata: input.accountMetadata,
        p_access_token_encrypted: input.accessTokenEncrypted,
        p_refresh_token_encrypted: input.refreshTokenEncrypted,
        p_encryption_key_id: input.encryptionKeyId,
        p_granted_scopes: input.grantedScopes,
        p_token_expires_at: input.tokenExpiresAt,
        p_refresh_token_expires_at: input.refreshTokenExpiresAt,
      },
      options?.signal,
    );

    if (!res.ok) {
      await logPostgrestFailure('upsert_connection', res);
      throw new PluginConnectionError(
        'PERSISTENCE_UNAVAILABLE',
        'Could not save the authorized plugin connection.',
        { status: 503, provider: input.provider },
      );
    }

    const row: unknown = await parseJsonOrNull(res, 'upsert_connection');
    return mapConnectionRow(row, input.ownerId, false);
  }

  async rotateTokens(
    input: RotatePluginTokensInput,
    options?: StoreRequestOptions,
  ): Promise<
    | { status: 'updated'; connection: StoredPluginConnection }
    | { status: 'conflict' }
    | { status: 'not_found' }
  > {
    const res = await this.callRpc(
      'kavora_rotate_plugin_tokens',
      {
        p_connection_id: input.connectionId,
        p_owner_id: input.ownerId,
        p_provider: input.provider,
        p_expected_token_version: input.expectedTokenVersion,
        p_access_token_encrypted: input.accessTokenEncrypted,
        p_refresh_token_encrypted: input.refreshTokenEncrypted,
        p_encryption_key_id: input.encryptionKeyId,
        p_granted_scopes: input.grantedScopes ?? null,
        p_token_expires_at: input.tokenExpiresAt,
        p_refresh_token_expires_at: input.refreshTokenExpiresAt ?? null,
      },
      options?.signal,
    );

    if (!res.ok) {
      const sqlState = await readSqlState(res, 'rotate_plugin_tokens');
      if (res.status === 409 || sqlState === '40001') {
        return { status: 'conflict' };
      }
      throw new PluginConnectionError(
        'PERSISTENCE_UNAVAILABLE',
        'Could not persist refreshed plugin credentials.',
        { status: 503, provider: input.provider },
      );
    }

    const row: unknown = await parseJsonOrNull(res, 'rotate_plugin_tokens');
    if (row === null) return { status: 'not_found' };
    return { status: 'updated', connection: mapConnectionRow(row, input.ownerId, false) };
  }

  async transitionStatus(
    input: TransitionConnectionStatusInput,
    options?: StoreRequestOptions,
  ): Promise<StoredPluginConnection | null> {
    const res = await this.callRpc(
      input.expectedTokenVersion === undefined
        ? 'kavora_transition_plugin_connection_status'
        : 'kavora_transition_plugin_status_if_version',
      {
        ...(input.expectedTokenVersion === undefined
          ? {}
          : { p_expected_token_version: input.expectedTokenVersion }),
        p_connection_id: input.connectionId,
        p_owner_id: input.ownerId,
        p_provider: input.provider,
        p_status: input.status,
        p_error_code: input.errorCode,
        p_clear_tokens: input.clearTokens,
        p_mark_verified: input.markVerified ?? false,
        p_event_type: input.eventType ?? null,
      },
      options?.signal,
    );

    if (!res.ok) {
      await logPostgrestFailure('transition_connection_status', res);
      throw new PluginConnectionError(
        'PERSISTENCE_UNAVAILABLE',
        'Could not update plugin connection status.',
        { status: 503, provider: input.provider },
      );
    }

    const row: unknown = await parseJsonOrNull(res, 'transition_connection_status');
    if (row === null) return null;
    return mapConnectionRow(row, input.ownerId, false);
  }

  async deleteConnection(
    ownerId: string,
    provider: PluginProviderId,
    connectionId?: string,
    options?: StoreRequestOptions,
  ): Promise<{ deleted: boolean; id: string | null }> {
    const res = await this.callRpc(
      'kavora_delete_plugin_connection',
      {
        p_owner_id: ownerId,
        p_provider: provider,
        p_connection_id: connectionId ?? null,
      },
      options?.signal,
    );

    if (!res.ok) {
      await logPostgrestFailure('delete_connection', res);
      throw new PluginConnectionError(
        'PERSISTENCE_UNAVAILABLE',
        'Could not delete plugin connection.',
        { status: 503, provider },
      );
    }

    const body: unknown = await parseJsonOrNull(res, 'delete_connection');
    if (!isRecord(body) || typeof body.deleted !== 'boolean') {
      throw new PluginConnectionError(
        'PERSISTENCE_UNAVAILABLE',
        'Persistence returned a malformed deletion result.',
        { status: 503, provider },
      );
    }
    return { deleted: body.deleted, id: asString(body.id) };
  }

  async recordOAuthFailure(
    ownerId: string,
    provider: PluginProviderId,
    errorCode: PluginConnectionErrorCode,
    options?: StoreRequestOptions,
  ): Promise<void> {
    const settings = getSupabaseSettings(this.env);
    if (!settings) return;
    try {
      const response = await this.request(
        `${settings.url}/rest/v1/${EVENTS_TABLE}`,
        {
          method: 'POST',
          headers: {
            apikey: settings.key,
            Authorization: `Bearer ${settings.key}`,
            'Content-Type': 'application/json',
            Prefer: 'return=minimal',
          },
          body: JSON.stringify([
            {
              owner_id: ownerId,
              provider,
              event_type: 'oauth_failed',
              error_code: errorCode,
            },
          ]),
        },
        options?.signal,
      );
      if (!response.ok) await logPostgrestFailure('record_oauth_failure', response);
    } catch (error) {
      logPersistenceFailure('audit_event_insert_failed', {
        operation: 'record_oauth_failure',
        errorName: errorName(error),
      });
      // The audit insert is best-effort and must not mask the original OAuth failure.
    }
  }
}

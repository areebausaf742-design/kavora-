import { randomBytes, randomUUID } from 'node:crypto';
import type {
  ConsumeOAuthStateResult,
  CreateOAuthStateInput,
  PluginConnectionErrorCode,
  PluginConnectionEventType,
  PluginConnectionStatus,
  PluginConnectionStore,
  PluginProviderId,
  RotatePluginTokensInput,
  StoredOAuthState,
  StoredPluginConnection,
  TransitionConnectionStatusInput,
  UpsertPluginConnectionInput,
} from '@/server/plugins/connections/types';

export const USER_A_ID = '11111111-1111-4111-8111-111111111111';
export const USER_B_ID = '22222222-2222-4222-8222-222222222222';
export const TEST_ORIGIN = 'https://kavora.example';

/** Deterministic-safe synthetic 256-bit key generated per call (never a real secret). */
export function makeTestEncryptionKeyHex(): string {
  return randomBytes(32).toString('hex');
}

export function makeTestEncryptionKeyBase64(): string {
  return randomBytes(32).toString('base64');
}

export interface RecordedAuditEvent {
  ownerId: string;
  provider: PluginProviderId;
  connectionId: string | null;
  eventType: PluginConnectionEventType;
  errorCode: PluginConnectionErrorCode | null;
  createdAt: string;
}

/**
 * Faithful in-memory test double for PluginConnectionStore that enforces the
 * exact same atomic RPC invariants as `20261206120000_plugin_connections.sql`:
 * - single-use OAuth state consumption with replay tracking
 * - browser binding hash verification inside consume
 * - per-owner active pending OAuth state cap (10)
 * - strict (owner_id, provider) uniqueness
 * - strict owner_id scoping on every query/mutation
 * - optimistic concurrency token_version compare-and-swap
 */
export class InMemoryPluginConnectionStore implements PluginConnectionStore {
  readonly connections = new Map<string, StoredPluginConnection>();
  readonly oauthStates = new Map<string, StoredOAuthState>();
  readonly events: RecordedAuditEvent[] = [];
  private readonly now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? Date.now;
  }

  private nowIso(): string {
    return new Date(this.now()).toISOString();
  }

  async createOAuthState(input: CreateOAuthStateInput): Promise<{ id: string }> {
    const nowMs = this.now();
    // Mirror RPC: purge expired states for (ownerId, provider)
    for (const [hash, row] of this.oauthStates.entries()) {
      if (
        row.ownerId === input.ownerId &&
        row.provider === input.provider &&
        row.consumedAt === null &&
        Date.parse(row.expiresAt) <= nowMs
      ) {
        this.oauthStates.delete(hash);
      }
    }

    let pendingCount = 0;
    for (const row of this.oauthStates.values()) {
      if (
        row.ownerId === input.ownerId &&
        row.consumedAt === null &&
        Date.parse(row.expiresAt) > nowMs
      ) {
        pendingCount += 1;
      }
    }
    if (pendingCount >= 10) {
      throw new Error('OAUTH_STATE_QUOTA_EXCEEDED');
    }

    const id = randomUUID();
    const createdAt = this.nowIso();
    this.oauthStates.set(input.stateHash, {
      id,
      stateHash: input.stateHash,
      ownerId: input.ownerId,
      provider: input.provider,
      browserBindingHash: input.browserBindingHash,
      codeVerifierEncrypted: input.codeVerifierEncrypted,
      redirectUri: input.redirectUri,
      requestedScopes: [...input.requestedScopes],
      returnTo: input.returnTo,
      metadata: { ...input.metadata },
      createdAt,
      expiresAt: input.expiresAt,
      consumedAt: null,
    });
    this.events.push({
      ownerId: input.ownerId,
      provider: input.provider,
      connectionId: null,
      eventType: 'oauth_started',
      errorCode: null,
      createdAt,
    });
    return { id };
  }

  async consumeOAuthState(
    stateHash: string,
    browserBindingHash: string,
  ): Promise<ConsumeOAuthStateResult> {
    const row = this.oauthStates.get(stateHash);
    if (!row) return { outcome: 'not_found' };
    if (row.browserBindingHash !== browserBindingHash) {
      return { outcome: 'binding_mismatch' };
    }
    if (row.consumedAt !== null) {
      this.events.push({
        ownerId: row.ownerId,
        provider: row.provider,
        connectionId: null,
        eventType: 'oauth_replayed',
        errorCode: 'OAUTH_STATE_REPLAYED',
        createdAt: this.nowIso(),
      });
      return { outcome: 'replayed' };
    }
    if (Date.parse(row.expiresAt) <= this.now()) {
      return { outcome: 'expired' };
    }
    row.consumedAt = this.nowIso();
    return { outcome: 'consumed', state: { ...row, requestedScopes: [...row.requestedScopes] } };
  }

  async listConnectionsByOwner(
    ownerId: string,
    provider?: PluginProviderId,
  ): Promise<StoredPluginConnection[]> {
    const result: StoredPluginConnection[] = [];
    for (const row of this.connections.values()) {
      if (row.ownerId !== ownerId) continue;
      if (provider && row.provider !== provider) continue;
      result.push({ ...row, grantedScopes: [...row.grantedScopes] });
    }
    result.sort((a, b) => a.provider.localeCompare(b.provider));
    return result;
  }

  async getConnection(
    ownerId: string,
    provider: PluginProviderId,
    connectionId?: string,
  ): Promise<StoredPluginConnection | null> {
    for (const row of this.connections.values()) {
      if (row.ownerId !== ownerId) continue;
      if (row.provider !== provider) continue;
      if (connectionId && row.id !== connectionId) continue;
      return { ...row, grantedScopes: [...row.grantedScopes] };
    }
    return null;
  }

  async upsertConnection(input: UpsertPluginConnectionInput): Promise<StoredPluginConnection> {
    const key = `${input.ownerId}:${input.provider}`;
    const existing = this.connections.get(key);
    const nowIso = this.nowIso();
    const record: StoredPluginConnection = {
      id: existing?.id ?? randomUUID(),
      ownerId: input.ownerId,
      provider: input.provider,
      providerAccountId: input.providerAccountId,
      providerAccountLabel: input.providerAccountLabel,
      providerAccountEmail: input.providerAccountEmail,
      accountMetadata: { ...input.accountMetadata },
      accessTokenEncrypted: input.accessTokenEncrypted,
      refreshTokenEncrypted: input.refreshTokenEncrypted,
      encryptionKeyId: input.encryptionKeyId,
      grantedScopes: [...input.grantedScopes],
      tokenExpiresAt: input.tokenExpiresAt,
      refreshTokenExpiresAt: input.refreshTokenExpiresAt,
      status: 'connected',
      lastErrorCode: null,
      tokenVersion: (existing?.tokenVersion ?? 0) + 1,
      connectedAt: nowIso,
      lastRefreshedAt: existing ? nowIso : null,
      lastVerifiedAt: nowIso,
      disconnectedAt: null,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };
    this.connections.set(key, record);
    this.events.push({
      ownerId: input.ownerId,
      provider: input.provider,
      connectionId: record.id,
      eventType: existing ? 'reconnected' : 'connected',
      errorCode: null,
      createdAt: nowIso,
    });
    return { ...record, grantedScopes: [...record.grantedScopes] };
  }

  async rotateTokens(
    input: RotatePluginTokensInput,
  ): Promise<
    | { status: 'updated'; connection: StoredPluginConnection }
    | { status: 'conflict' }
    | { status: 'not_found' }
  > {
    const key = `${input.ownerId}:${input.provider}`;
    const existing = this.connections.get(key);
    if (!existing || existing.id !== input.connectionId) {
      return { status: 'not_found' };
    }
    if (existing.tokenVersion !== input.expectedTokenVersion) {
      return { status: 'conflict' };
    }
    const nowIso = this.nowIso();
    const updated: StoredPluginConnection = {
      ...existing,
      accessTokenEncrypted: input.accessTokenEncrypted,
      refreshTokenEncrypted: input.refreshTokenEncrypted,
      encryptionKeyId: input.encryptionKeyId,
      grantedScopes: input.grantedScopes ? [...input.grantedScopes] : existing.grantedScopes,
      tokenExpiresAt: input.tokenExpiresAt,
      refreshTokenExpiresAt:
        input.refreshTokenExpiresAt !== undefined
          ? input.refreshTokenExpiresAt
          : existing.refreshTokenExpiresAt,
      status: 'connected',
      lastErrorCode: null,
      tokenVersion: existing.tokenVersion + 1,
      lastRefreshedAt: nowIso,
      updatedAt: nowIso,
    };
    this.connections.set(key, updated);
    this.events.push({
      ownerId: input.ownerId,
      provider: input.provider,
      connectionId: updated.id,
      eventType: 'refreshed',
      errorCode: null,
      createdAt: nowIso,
    });
    return {
      status: 'updated',
      connection: { ...updated, grantedScopes: [...updated.grantedScopes] },
    };
  }

  async transitionStatus(
    input: TransitionConnectionStatusInput,
  ): Promise<StoredPluginConnection | null> {
    const key = `${input.ownerId}:${input.provider}`;
    const existing = this.connections.get(key);
    if (!existing || existing.id !== input.connectionId) return null;
    if (
      input.expectedTokenVersion !== undefined &&
      existing.tokenVersion !== input.expectedTokenVersion
    )
      return null;
    const nowIso = this.nowIso();
    const updated: StoredPluginConnection = {
      ...existing,
      status: input.status as PluginConnectionStatus,
      lastErrorCode: input.errorCode,
      accessTokenEncrypted: input.clearTokens ? null : existing.accessTokenEncrypted,
      refreshTokenEncrypted: input.clearTokens ? null : existing.refreshTokenEncrypted,
      encryptionKeyId: input.clearTokens ? null : existing.encryptionKeyId,
      lastVerifiedAt: input.markVerified ? nowIso : existing.lastVerifiedAt,
      disconnectedAt: input.status === 'disconnected' ? nowIso : existing.disconnectedAt,
      tokenVersion: existing.tokenVersion + 1,
      updatedAt: nowIso,
    };
    this.connections.set(key, updated);
    if (input.eventType) {
      this.events.push({
        ownerId: input.ownerId,
        provider: input.provider,
        connectionId: updated.id,
        eventType: input.eventType,
        errorCode: input.errorCode,
        createdAt: nowIso,
      });
    }
    return { ...updated, grantedScopes: [...updated.grantedScopes] };
  }

  async deleteConnection(
    ownerId: string,
    provider: PluginProviderId,
    connectionId?: string,
  ): Promise<{ deleted: boolean; id: string | null }> {
    const key = `${ownerId}:${provider}`;
    const existing = this.connections.get(key);
    if (!existing || (connectionId && existing.id !== connectionId)) {
      return { deleted: false, id: null };
    }
    this.connections.delete(key);
    for (const [hash, state] of this.oauthStates.entries()) {
      if (state.ownerId === ownerId && state.provider === provider && state.consumedAt === null) {
        this.oauthStates.delete(hash);
      }
    }
    this.events.push({
      ownerId,
      provider,
      connectionId: null,
      eventType: 'disconnected',
      errorCode: null,
      createdAt: this.nowIso(),
    });
    return { deleted: true, id: existing.id };
  }

  async recordOAuthFailure(
    ownerId: string,
    provider: PluginProviderId,
    errorCode: PluginConnectionErrorCode,
  ): Promise<void> {
    this.events.push({
      ownerId,
      provider,
      connectionId: null,
      eventType: 'oauth_failed',
      errorCode,
      createdAt: this.nowIso(),
    });
  }
}

export function extractCookiePair(setCookieHeader: string | null, cookieName: string): string {
  if (!setCookieHeader) throw new Error(`Missing Set-Cookie header for ${cookieName}`);
  const match = new RegExp(`${cookieName}=([^;]+)`).exec(setCookieHeader);
  if (!match) throw new Error(`Cookie ${cookieName} not found in Set-Cookie`);
  return `${cookieName}=${match[1]}`;
}

export function fullProviderTestEnv(encryptionKey: string): Record<string, string> {
  return {
    NODE_ENV: 'test',
    NEXT_PUBLIC_SUPABASE_URL: 'https://proj-test.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key-not-real',
    KAVORA_PLUGIN_ENCRYPTION_KEY: encryptionKey,
    KAVORA_PLUGIN_OAUTH_BASE_URL: TEST_ORIGIN,
    KAVORA_SERVER_PROVIDERS: 'on',
    KAVORA_PLUGIN_GITHUB_CLIENT_ID: 'gh-test-client-id',
    KAVORA_PLUGIN_GITHUB_CLIENT_SECRET: 'gh-test-client-secret-canary',
    KAVORA_PLUGIN_GITHUB_APP_TYPE: 'github_app',
    KAVORA_PLUGIN_SUPABASE_CLIENT_ID: 'sb-test-client-id',
    KAVORA_PLUGIN_SUPABASE_CLIENT_SECRET: 'sb-test-client-secret-canary',
    KAVORA_PLUGIN_VERCEL_CLIENT_ID: 'vc-test-client-id',
    KAVORA_PLUGIN_VERCEL_CLIENT_SECRET: 'vc-test-client-secret-canary',
    KAVORA_PLUGIN_LINEAR_CLIENT_ID: 'ln-test-client-id',
    KAVORA_PLUGIN_LINEAR_CLIENT_SECRET: 'ln-test-client-secret-canary',
    KAVORA_PLUGIN_FIGMA_CLIENT_ID: 'fg-test-client-id',
    KAVORA_PLUGIN_FIGMA_CLIENT_SECRET: 'fg-test-client-secret-canary',
  };
}

/**
 * Plugin tool registry.
 *
 * Holds, per owner, the *actually discovered* tool descriptors for each usable
 * connection. This is the only source of truth for what the router is allowed to
 * select and what the runtime is allowed to execute. Nothing outside the registry
 * (model output included) can introduce a tool.
 *
 * Cache isolation: the cache key is `${ownerId}\u0000${connectionId}\u0000${providerId}`.
 * There is no cross-owner sharing, no global "last tool list" and no key that
 * omits the owner, so one account can never read another account's tool set.
 */
import type {
  PluginAdapterTool,
  PluginConnectionSummary,
  PluginProviderAdapter,
  PluginProviderDto,
  PluginToolRegistryView,
  ProviderId,
  ServerConnectionIdentity,
  StructuredPluginError,
} from '@/server/plugins/contracts';
import { PROVIDER_IDS, USABLE_CONNECTION_STATES } from '@/features/plugins/contracts';
import { classifyRisk } from './risk';

/** Discovery results are cached for a bounded window per owner+connection. */
export const TOOL_DISCOVERY_TTL_MS = 60_000;
/** Never cache more than this many connections per owner. */
export const MAX_CACHED_CONNECTIONS_PER_OWNER = 16;

export interface ProviderCatalogEntry {
  providerId: ProviderId;
  displayName: string;
  category: PluginProviderDto['category'];
  transport: PluginProviderDto['transport'];
  authKind: PluginProviderDto['authKind'];
  capabilities: readonly PluginProviderDto['capabilities'][number][];
  defaultScopes: readonly string[];
}

/**
 * Static catalog. Adapter registration decides `adapterAvailable`; transports are
 * per-provider engineering decisions (GitHub/Supabase → direct official API,
 * generic MCP → MCP), not a blanket assumption.
 */
export const PROVIDER_CATALOG: readonly ProviderCatalogEntry[] = [
  {
    providerId: 'github',
    displayName: 'GitHub',
    category: 'code',
    transport: 'direct-api',
    authKind: 'oauth',
    capabilities: [
      'repo.read',
      'repo.write',
      'code.search',
      'issues.read',
      'issues.write',
      'pull-request.read',
      'pull-request.write',
    ],
    defaultScopes: ['repo:read', 'issues:read'],
  },
  {
    providerId: 'supabase',
    displayName: 'Supabase',
    category: 'database',
    transport: 'direct-api',
    authKind: 'api-token',
    capabilities: ['db.read', 'db.write', 'db.migrate'],
    defaultScopes: ['database:read'],
  },
  {
    providerId: 'linear',
    displayName: 'Linear',
    category: 'issues',
    transport: 'direct-api',
    authKind: 'oauth',
    capabilities: ['issues.read', 'issues.write'],
    defaultScopes: ['issues:read'],
  },
  {
    providerId: 'notion',
    displayName: 'Notion',
    category: 'docs',
    transport: 'direct-api',
    authKind: 'oauth',
    capabilities: ['docs.read', 'docs.write'],
    defaultScopes: ['docs:read'],
  },
  {
    providerId: 'vercel',
    displayName: 'Vercel',
    category: 'deploy',
    transport: 'direct-api',
    authKind: 'api-token',
    capabilities: ['deploy.read', 'deploy.write'],
    defaultScopes: ['deployments:read'],
  },
  {
    providerId: 'figma',
    displayName: 'Figma',
    category: 'design',
    transport: 'direct-api',
    authKind: 'api-token',
    capabilities: ['design.read'],
    defaultScopes: ['files:read'],
  },
  {
    providerId: 'slack',
    displayName: 'Slack',
    category: 'chat',
    transport: 'direct-api',
    authKind: 'oauth',
    capabilities: ['chat.post'],
    defaultScopes: ['chat:write'],
  },
  {
    providerId: 'generic-mcp',
    displayName: 'Custom MCP server',
    category: 'docs',
    transport: 'mcp',
    authKind: 'service-connection',
    capabilities: [],
    defaultScopes: [],
  },
];

export function getCatalogEntry(providerId: ProviderId): ProviderCatalogEntry | undefined {
  return PROVIDER_CATALOG.find((entry) => entry.providerId === providerId);
}

export function isProviderId(value: unknown): value is ProviderId {
  return typeof value === 'string' && (PROVIDER_IDS as readonly string[]).includes(value);
}

interface CacheEntry {
  view: PluginToolRegistryView;
  expiresAt: number;
  /** Monotonic sequence for bounded LRU eviction inside one owner bucket. */
  touchedAt: number;
}

interface OwnerBucket {
  entries: Map<string, CacheEntry>;
}

function cacheKey(ownerId: string, connectionId: string): string {
  // The owner is part of the key material AND the bucket; a cache key built from
  // a connection id alone would be a cross-account leak waiting to happen.
  return `${ownerId}\u0000${connectionId}`;
}

export interface RegistryDiscoveryInput {
  ownerId: string;
  connection: ServerConnectionIdentity;
  adapter: PluginProviderAdapter;
  signal?: AbortSignal;
  /** Trust a fresh cached view instead of calling the adapter. */
  allowCache?: boolean;
  now?: number;
}

export type RegistryDiscoveryResult =
  | { ok: true; view: PluginToolRegistryView }
  | { ok: false; error: StructuredPluginError };

function normalizeTool(
  providerId: ProviderId,
  tool: PluginAdapterTool,
): PluginAdapterTool {
  const capabilities = [...new Set(tool.capabilities)];
  const riskClass = classifyRisk({
    toolName: tool.toolName,
    declaredRisk: tool.riskClass,
    capabilities,
    readOnly: tool.readOnly,
  });
  return {
    ...tool,
    providerId,
    capabilities,
    riskClass,
    requiresApproval: riskClass !== 'read',
    readOnly: riskClass === 'read',
    inputSchema: {
      type: 'object',
      properties: tool.inputSchema?.properties ?? {},
      required: tool.inputSchema?.required ?? [],
      additionalProperties: tool.inputSchema?.additionalProperties ?? false,
    },
  };
}

export class PluginToolRegistry {
  private buckets = new Map<string, OwnerBucket>();
  private clock: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.clock = options.now ?? (() => Date.now());
  }

  /** Provider DTOs, with `adapterAvailable` resolved from the adapter map. */
  listProviders(adapters: ReadonlyMap<ProviderId, PluginProviderAdapter>): PluginProviderDto[] {
    return PROVIDER_CATALOG.map((entry) => ({
      providerId: entry.providerId,
      displayName: entry.displayName,
      category: entry.category,
      transport: entry.transport,
      authKind: entry.authKind,
      capabilities: entry.capabilities,
      defaultScopes: entry.defaultScopes,
      adapterAvailable: adapters.get(entry.providerId)?.isAvailable() === true,
    }));
  }

  /** Drop every cached view for an owner (connection revoked, logout, test). */
  invalidateOwner(ownerId: string): void {
    this.buckets.delete(ownerId);
  }

  /** Drop one cached view. */
  invalidateConnection(ownerId: string, connectionId: string): void {
    this.buckets.get(ownerId)?.entries.delete(cacheKey(ownerId, connectionId));
  }

  /** Test/introspection helper: number of cached connections for an owner. */
  cachedConnectionCount(ownerId: string): number {
    return this.buckets.get(ownerId)?.entries.size ?? 0;
  }

  /** Peek without invoking the adapter (used by tests and diagnostics). */
  peek(ownerId: string, connectionId: string): PluginToolRegistryView | undefined {
    const entry = this.buckets.get(ownerId)?.entries.get(cacheKey(ownerId, connectionId));
    if (!entry || entry.expiresAt <= this.clock()) return undefined;
    return entry.view;
  }

  /**
   * Discover tools for a connection, or serve a fresh cached view.
   *
   * Ownership is re-asserted here even though the caller validated it: the
   * registry refuses to cache or expose a view whose connection belongs to a
   * different owner than the bucket.
   */
  async discover(input: RegistryDiscoveryInput): Promise<RegistryDiscoveryResult> {
    const { ownerId, connection, adapter, signal } = input;
    if (connection.ownerId !== ownerId) {
      return {
        ok: false,
        error: {
          code: 'OWNER_MISMATCH',
          message: 'Connection does not belong to the authenticated owner.',
          providerId: connection.providerId,
          retryable: false,
        },
      };
    }
    if (!USABLE_CONNECTION_STATES.has(connection.state)) {
      return {
        ok: false,
        error: {
          code: 'CONNECTION_NOT_USABLE',
          message: 'Connection is not in a usable state.',
          providerId: connection.providerId,
          retryable: false,
        },
      };
    }

    const key = cacheKey(ownerId, connection.connectionId);
    const bucket = this.buckets.get(ownerId);
    const cached = bucket?.entries.get(key);
    const now = this.clock();
    if (input.allowCache !== false && cached && cached.expiresAt > now) {
      cached.touchedAt = now;
      return { ok: true, view: { ...cached.view, fromCache: true } };
    }

    let discovered: readonly PluginAdapterTool[];
    try {
      discovered = await adapter.discoverTools({
        connection,
        signal,
        allowCache: input.allowCache ?? true,
      });
    } catch {
      return {
        ok: false,
        error: {
          code: 'TOOL_EXECUTION_FAILED',
          message: 'Tool discovery failed for this connection.',
          providerId: connection.providerId,
          retryable: true,
        },
      };
    }

    const seen = new Set<string>();
    const tools: PluginAdapterTool[] = [];
    for (const tool of discovered ?? []) {
      if (!tool || typeof tool.toolName !== 'string' || !tool.toolName.trim()) continue;
      if (seen.has(tool.toolName)) continue;
      seen.add(tool.toolName);
      tools.push(normalizeTool(connection.providerId, tool));
    }

    const view: PluginToolRegistryView = {
      provider: {
        providerId: connection.providerId,
        displayName: getCatalogEntry(connection.providerId)?.displayName ?? connection.providerId,
        category: getCatalogEntry(connection.providerId)?.category ?? 'docs',
        transport: getCatalogEntry(connection.providerId)?.transport ?? 'direct-api',
        authKind: getCatalogEntry(connection.providerId)?.authKind ?? 'oauth',
        capabilities: getCatalogEntry(connection.providerId)?.capabilities ?? [],
        defaultScopes: getCatalogEntry(connection.providerId)?.defaultScopes ?? [],
        adapterAvailable: adapter.isAvailable(),
      },
      connectionId: connection.connectionId,
      tools,
      discoveredAt: now,
      fromCache: false,
    };

    this.store(ownerId, connection.connectionId, view, now);
    return { ok: true, view };
  }

  private store(
    ownerId: string,
    connectionId: string,
    view: PluginToolRegistryView,
    now: number,
  ): void {
    let bucket = this.buckets.get(ownerId);
    if (!bucket) {
      bucket = { entries: new Map() };
      this.buckets.set(ownerId, bucket);
    }
    bucket.entries.set(cacheKey(ownerId, connectionId), {
      view,
      expiresAt: now + TOOL_DISCOVERY_TTL_MS,
      touchedAt: now,
    });
    while (bucket.entries.size > MAX_CACHED_CONNECTIONS_PER_OWNER) {
      let oldestKey: string | undefined;
      let oldestTouch = Number.POSITIVE_INFINITY;
      for (const [key, entry] of bucket.entries) {
        if (entry.touchedAt < oldestTouch) {
          oldestTouch = entry.touchedAt;
          oldestKey = key;
        }
      }
      if (!oldestKey) break;
      bucket.entries.delete(oldestKey);
    }
  }
}

/** Build the settings-facing summaries from identities, grouped per provider. */
export function summarizeConnections(
  identities: readonly ServerConnectionIdentity[],
  toDto: (identity: ServerConnectionIdentity) => PluginConnectionSummary['connections'][number],
): PluginConnectionSummary[] {
  const byProvider = new Map<ProviderId, PluginConnectionSummary['connections'][number][]>();
  for (const identity of identities) {
    const list = byProvider.get(identity.providerId) ?? [];
    list.push(toDto(identity));
    byProvider.set(identity.providerId, list);
  }
  return PROVIDER_IDS.filter((providerId) => byProvider.has(providerId)).map((providerId) => {
    const connections = byProvider.get(providerId)!;
    const connectedCount = connections.filter((c) => USABLE_CONNECTION_STATES.has(c.state)).length;
    return {
      providerId,
      state: connections.some((c) => USABLE_CONNECTION_STATES.has(c.state))
        ? 'connected'
        : (connections[0]?.state ?? 'disconnected'),
      connectedCount,
      connections,
    };
  });
}

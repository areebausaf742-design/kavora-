/**
 * MCP client sessions.
 *
 * Wraps the official `@modelcontextprotocol/sdk` client + Streamable HTTP
 * transport with the lifecycle the runtime needs:
 *
 *  - one pooled session per (owner, connection, endpoint),
 *  - authorization supplied as a bearer header per session (never a URL query),
 *  - tool discovery normalized to {@link PluginAdapterTool} (preserving MCP
 *    `annotations.readOnlyHint` / `destructiveHint` so risk classification can use
 *    the provider's own hints),
 *  - invocation with cancellation, per-request timeouts and schema-checked args,
 *  - safe shutdown: `close()` is idempotent, sessions are reaped when idle, and a
 *    broken session is evicted rather than reused.
 *
 * Connections are keyed by owner. A session created for one owner is never
 * reachable from another owner's lookup path.
 */
import { AI_TIMEOUTS, createTimeoutSignal } from '@/lib/ai/timeouts';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type {
  PluginAdapterTool,
  PluginJsonSchema,
  PluginToolInputSchema,
  ProviderId,
  StructuredPluginError,
} from '@/server/plugins/contracts';
import { toPlainJson } from '@/server/plugins/registry/schema';
import { traceError } from '@/server/plugins/runtime/tracing';
import { createPinnedMcpFetch, type DnsLookupFn } from './endpoint-policy';

/** Idle sessions are closed after this long. */
export const MCP_IDLE_EVICTION_MS = 5 * 60_000;
/** Hard ceiling on pooled sessions process-wide. */
export const MCP_MAX_SESSIONS = 128;
/** Default per-request timeout for discovery/listing. */
export const MCP_REQUEST_TIMEOUT_MS = AI_TIMEOUTS.tools.mcpRequest;
/** Maximum pages followed when listing tools (each page is bounded). */
export const MCP_MAX_TOOL_PAGES = 10;

export const MCP_CLIENT_INFO = { name: 'kavora-plugin-runtime', version: '1.0.0' } as const;

export interface McpSessionKey {
  ownerId: string;
  connectionId: string;
  endpoint: string;
}

export interface McpSessionDeps {
  /** Creates the SDK client. Injectable so tests use a fake transport. */
  createClient?: () => McpClientLike;
  /** Creates the transport for an endpoint + bearer token. */
  createTransport?: (url: URL, init: RequestInit) => McpTransportLike;
  /** Injectable DNS lookup for rebinding protection (tests). */
  lookup?: DnsLookupFn;
  /** Underlying fetch for the pinned transport fetch (tests). */
  fetchImpl?: typeof fetch;
  /** DNS lookup deadline. Defaults to 5 s. */
  dnsTimeoutMs?: number;
  /** Max MCP response size in bytes. Defaults to 5 MB. */
  maxResponseBytes?: number;
  requestTimeoutMs?: number;
  now?: () => number;
}

/** Minimal surface of the SDK `Client` the session uses. */
export interface McpClientLike {
  connect(transport: McpTransportLike, options?: { signal?: AbortSignal }): Promise<void>;
  listTools(
    params?: Record<string, unknown>,
    options?: { signal?: AbortSignal; timeout?: number },
  ): Promise<{
    tools: readonly {
      name: string;
      description?: string;
      title?: string;
      inputSchema?: {
        type?: string;
        properties?: Record<string, unknown>;
        required?: string[];
      };
      annotations?: {
        title?: string;
        readOnlyHint?: boolean;
        destructiveHint?: boolean;
        idempotentHint?: boolean;
        openWorldHint?: boolean;
      };
    }[];
    nextCursor?: string;
  }>;
  callTool(
    params: { name: string; arguments?: Record<string, unknown> },
    resultSchema?: unknown,
    options?: { signal?: AbortSignal; timeout?: number },
  ): Promise<{
    content?: readonly unknown[];
    structuredContent?: unknown;
    isError?: boolean;
  }>;
  close(): Promise<void>;
}

export interface McpTransportLike {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  close(): Promise<void>;
  sessionId?: string;
}

interface PooledSession {
  key: string;
  ownerId: string;
  connectionId: string;
  providerId: ProviderId;
  client: McpClientLike;
  transport: McpTransportLike;
  createdAt: number;
  lastUsedAt: number;
  closed: boolean;
}

function keyOf(key: McpSessionKey): string {
  return `${key.ownerId}\u0000${key.connectionId}\u0000${key.endpoint}`;
}

const defaultCreateClient = (): McpClientLike =>
  new Client(MCP_CLIENT_INFO, { capabilities: {} }) as unknown as McpClientLike;

function defaultCreateTransport(
  url: URL,
  init: RequestInit,
  deps: McpSessionDeps,
): McpTransportLike {
  const pinnedFetch = createPinnedMcpFetch({
    endpointUrl: url,
    lookup: deps.lookup,
    fetchImpl: deps.fetchImpl,
    timeoutMs: deps.dnsTimeoutMs,
    maxResponseBytes: deps.maxResponseBytes,
    requestTimeoutMs: deps.requestTimeoutMs,
  });
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: init,
    fetch: pinnedFetch,
    // The fetch wrapper is stricter than the SDK: NO redirects, even to the
    // same origin. It also prevents SDK auth discovery from leaving the origin.
    redirectPolicy: 'same-origin',
    reconnectionOptions: {
      maxReconnectionDelay: 10_000,
      initialReconnectionDelay: 500,
      reconnectionDelayGrowFactor: 1.5,
      maxRetries: 1,
    },
  });
  const close = transport.close.bind(transport);
  transport.close = async () => {
    try {
      await close();
    } finally {
      await pinnedFetch.close();
    }
  };
  return transport as unknown as McpTransportLike;
}

function mcpTypeToSchema(value: Record<string, unknown>, depth = 0): PluginJsonSchema {
  if (depth > 4) return { type: 'string', description: 'Nested schema omitted.' };
  const rawType = typeof value.type === 'string' ? value.type : 'string';
  const type = (
    ['string', 'number', 'integer', 'boolean', 'array', 'object'].includes(rawType)
      ? rawType
      : 'string'
  ) as PluginJsonSchema['type'];
  const description = typeof value.description === 'string' ? value.description.slice(0, 300) : '';
  const schema: PluginJsonSchema = { type, description };
  if (Array.isArray(value.enum)) {
    const allowed = value.enum.filter(
      (entry): entry is string | number => typeof entry === 'string' || typeof entry === 'number',
    );
    if (allowed.length > 0 && allowed.length <= 64) schema.enum = allowed;
  }
  if (typeof value.minLength === 'number') schema.minLength = value.minLength;
  if (typeof value.maxLength === 'number') schema.maxLength = value.maxLength;
  if (typeof value.minimum === 'number') schema.minimum = value.minimum;
  if (typeof value.maximum === 'number') schema.maximum = value.maximum;
  if (typeof value.pattern === 'string' && value.pattern.length <= 200)
    schema.pattern = value.pattern;
  if (type === 'array') {
    schema.items =
      value.items && typeof value.items === 'object'
        ? mcpTypeToSchema(value.items as Record<string, unknown>, depth + 1)
        : { type: 'string' };
    if (typeof value.minItems === 'number') schema.minItems = value.minItems;
    if (typeof value.maxItems === 'number') schema.maxItems = value.maxItems;
  }
  if (type === 'object' && value.properties && typeof value.properties === 'object') {
    const properties: Record<string, PluginJsonSchema> = {};
    for (const [name, child] of Object.entries(value.properties as Record<string, unknown>).slice(
      0,
      64,
    )) {
      if (!child || typeof child !== 'object') continue;
      properties[name] = mcpTypeToSchema(child as Record<string, unknown>, depth + 1);
    }
    schema.properties = properties;
    if (Array.isArray(value.required)) {
      schema.required = value.required.filter(
        (entry): entry is string => typeof entry === 'string',
      );
    }
    schema.additionalProperties = value.additionalProperties === true;
  }
  return schema;
}

/** Normalize an MCP `Tool` into our adapter descriptor. */
export function toAdapterTool(
  providerId: ProviderId,
  remote: {
    name: string;
    title?: string;
    description?: string;
    inputSchema?: { type?: string; properties?: Record<string, unknown>; required?: string[] };
    annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean };
  },
  defaults: {
    riskClass: PluginAdapterTool['riskClass'];
    capabilities: PluginAdapterTool['capabilities'];
  },
): PluginAdapterTool {
  const properties: Record<string, PluginJsonSchema> = {};
  for (const [name, child] of Object.entries(remote.inputSchema?.properties ?? {}).slice(0, 64)) {
    if (!child || typeof child !== 'object') continue;
    properties[name] = mcpTypeToSchema(child as Record<string, unknown>);
  }
  const inputSchema: PluginToolInputSchema = {
    type: 'object',
    properties,
    required: Array.isArray(remote.inputSchema?.required)
      ? remote.inputSchema.required.filter((entry): entry is string => typeof entry === 'string')
      : [],
    additionalProperties: false,
  };
  const label = remote.title ?? remote.annotations?.title ?? remote.name;
  return {
    providerId,
    toolName: remote.name,
    label: String(label).slice(0, 80),
    description: String(remote.description ?? '').slice(0, 500),
    riskClass: defaults.riskClass,
    capabilities: defaults.capabilities,
    requiresApproval: defaults.riskClass !== 'read',
    readOnly: remote.annotations?.readOnlyHint === true && defaults.riskClass === 'read',
    inputSchema,
    // Note: `destructiveHint` travels via annotations into risk classification.
    ...(remote.annotations?.destructiveHint === true
      ? { riskClass: 'destructive' as const, requiresApproval: true, readOnly: false }
      : {}),
  };
}

export class McpSessionPool {
  private sessions = new Map<string, PooledSession>();
  private now: () => number;
  private deps: McpSessionDeps;

  constructor(deps: McpSessionDeps = {}) {
    this.deps = deps;
    this.now = deps.now ?? (() => Date.now());
  }

  get size(): number {
    return this.sessions.size;
  }

  /** Number of pooled sessions owned by a given owner (cache-isolation tests). */
  sizeForOwner(ownerId: string): number {
    let count = 0;
    for (const session of this.sessions.values()) if (session.ownerId === ownerId) count++;
    return count;
  }

  private evictIdle(): void {
    const now = this.now();
    for (const [key, session] of this.sessions) {
      if (!session.closed && now - session.lastUsedAt > MCP_IDLE_EVICTION_MS) {
        void this.closeSession(session);
        this.sessions.delete(key);
      }
    }
  }

  private async closeSession(session: PooledSession): Promise<void> {
    if (session.closed) return;
    session.closed = true;
    try {
      await session.client.close();
    } catch {
      // Closing a dead session is not an error worth surfacing.
    }
    try {
      await session.transport.close();
    } catch {
      // Same.
    }
  }

  /** Get or create the session for a key. */
  async acquire(input: {
    key: McpSessionKey;
    providerId: ProviderId;
    endpointUrl: URL;
    /** Bearer token. Sent as a header only. */
    accessToken?: string;
    extraHeaders?: Readonly<Record<string, string>>;
    signal?: AbortSignal;
  }): Promise<{ ok: true; session: PooledSession } | { ok: false; error: StructuredPluginError }> {
    this.evictIdle();
    const key = keyOf(input.key);
    const existing = this.sessions.get(key);
    if (existing && !existing.closed) {
      existing.lastUsedAt = this.now();
      return { ok: true, session: existing };
    }
    if (existing) this.sessions.delete(key);

    if (this.sessions.size >= MCP_MAX_SESSIONS) {
      // Evict the least recently used *idle* session; refuse if none is idle.
      let lruKey: string | undefined;
      let lruUsed = Number.POSITIVE_INFINITY;
      for (const [candidateKey, session] of this.sessions) {
        if (session.closed) {
          lruKey = candidateKey;
          break;
        }
        if (session.lastUsedAt < lruUsed) {
          lruUsed = session.lastUsedAt;
          lruKey = candidateKey;
        }
      }
      const victim = lruKey ? this.sessions.get(lruKey) : undefined;
      if (victim) {
        await this.closeSession(victim);
        this.sessions.delete(lruKey!);
      } else {
        return {
          ok: false,
          error: traceError('PROVIDER_UNAVAILABLE', 'Too many active MCP sessions.', {
            providerId: input.providerId,
            retryable: true,
          }),
        };
      }
    }

    const headers: Record<string, string> = {
      accept: 'application/json, text/event-stream',
      ...(input.accessToken ? { authorization: `Bearer ${input.accessToken}` } : {}),
      ...(input.extraHeaders ?? {}),
    };
    const init: RequestInit = {
      headers,
      redirect: 'error',
      credentials: 'omit',
    };

    const createClient = this.deps.createClient ?? defaultCreateClient;
    const createTransport =
      this.deps.createTransport ?? ((url, init) => defaultCreateTransport(url, init, this.deps));

    let client: McpClientLike;
    let transport: McpTransportLike;
    try {
      client = createClient();
      transport = createTransport(input.endpointUrl, init);
    } catch {
      return {
        ok: false,
        error: traceError('MCP_TRANSPORT_ERROR', 'Could not create the MCP transport.', {
          providerId: input.providerId,
        }),
      };
    }

    try {
      const requestTimeoutMs = this.deps.requestTimeoutMs ?? MCP_REQUEST_TIMEOUT_MS;
      const deadline = createTimeoutSignal('plugins.mcp-session', requestTimeoutMs);
      await client.connect(transport, {
        signal: input.signal ? AbortSignal.any([input.signal, deadline]) : deadline,
      });
    } catch (error) {
      try {
        await client.close();
      } catch {
        /* Failed initialization may leave a partial client. */
      }
      try {
        await transport.close();
      } catch {
        // ignore
      }
      const message = error instanceof Error ? error.message : '';
      const authFailure = /40[13]|unauthor|forbidden/i.test(message);
      return {
        ok: false,
        error: traceError(
          authFailure ? 'PROVIDER_AUTH' : 'MCP_TRANSPORT_ERROR',
          authFailure
            ? 'The MCP server rejected the connection credentials.'
            : 'The MCP server could not be reached.',
          { providerId: input.providerId, retryable: !authFailure },
        ),
      };
    }

    const session: PooledSession = {
      key,
      ownerId: input.key.ownerId,
      connectionId: input.key.connectionId,
      providerId: input.providerId,
      client,
      transport,
      createdAt: this.now(),
      lastUsedAt: this.now(),
      closed: false,
    };
    const onclose = transport.onclose;
    const onerror = transport.onerror;
    const evict = () => {
      if (this.sessions.get(key) === session) this.sessions.delete(key);
      void this.closeSession(session);
    };
    transport.onclose = () => {
      try {
        onclose?.();
      } finally {
        evict();
      }
    };
    transport.onerror = (error) => {
      try {
        onerror?.(error);
      } finally {
        evict();
      }
    };
    this.sessions.set(key, session);
    return { ok: true, session };
  }

  /**
   * List tools from a session, following a bounded number of pages.
   *
   * `defaults` is a function of the remote tool name so a caller can classify
   * each tool (capabilities/risk) before the descriptor is built — the MCP
   * `destructiveHint` annotations are applied during that single pass.
   */
  async listTools(
    session: PooledSession,
    defaults: (toolName: string) => {
      riskClass: PluginAdapterTool['riskClass'];
      capabilities: PluginAdapterTool['capabilities'];
    },
    signal?: AbortSignal,
  ): Promise<
    { ok: true; tools: PluginAdapterTool[] } | { ok: false; error: StructuredPluginError }
  > {
    const tools: PluginAdapterTool[] = [];
    let cursor: string | undefined;
    try {
      for (let page = 0; page < MCP_MAX_TOOL_PAGES; page++) {
        const result = await session.client.listTools(cursor ? { cursor } : undefined, {
          signal,
          timeout: MCP_REQUEST_TIMEOUT_MS,
        });
        for (const remote of result.tools ?? []) {
          if (typeof remote.name !== 'string' || !remote.name.trim()) continue;
          tools.push(toAdapterTool(session.providerId, remote, defaults(remote.name)));
        }
        cursor = result.nextCursor;
        if (!cursor) break;
      }
      return { ok: true, tools };
    } catch {
      this.sessions.delete(session.key);
      await this.closeSession(session);
      const code = signal?.aborted ? 'CANCELLED' : 'MCP_PROTOCOL_ERROR';
      return {
        ok: false,
        error: traceError(
          code,
          signal?.aborted
            ? 'Tool discovery was cancelled.'
            : 'The MCP server did not return a valid tool list.',
          { providerId: session.providerId, retryable: !signal?.aborted },
        ),
      };
    }
  }

  /** Invoke a tool on a session. Provider errors come back as values. */
  async callTool(
    session: PooledSession,
    toolName: string,
    args: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<
    { ok: true; text: string; data: unknown } | { ok: false; error: StructuredPluginError }
  > {
    try {
      const result = await session.client.callTool(
        { name: toolName, arguments: { ...args } },
        undefined,
        { signal, timeout: MCP_REQUEST_TIMEOUT_MS },
      );
      const textParts: string[] = [];
      for (const item of result.content ?? []) {
        if (item && typeof item === 'object' && (item as { type?: string }).type === 'text') {
          const text = (item as { text?: unknown }).text;
          if (typeof text === 'string') textParts.push(text);
        }
      }
      const text = textParts.join('\n');
      let data: unknown = result.structuredContent;
      if (data === undefined) {
        // MCP servers commonly return JSON in a text content block. Parsing is
        // safe: the value is untrusted data and goes through `toPlainJson`.
        try {
          data = text ? JSON.parse(text) : text;
        } catch {
          data = text;
        }
      }
      if (result.isError) {
        return {
          ok: false,
          error: traceError('TOOL_EXECUTION_FAILED', 'The MCP tool reported an error.', {
            providerId: session.providerId,
            toolName,
          }),
        };
      }
      return { ok: true, text, data: toPlainJson(data) };
    } catch (error) {
      this.sessions.delete(session.key);
      await this.closeSession(session);
      if (signal?.aborted) {
        return {
          ok: false,
          error: traceError('CANCELLED', 'The tool call was cancelled.', {
            providerId: session.providerId,
            toolName,
          }),
        };
      }
      const message = error instanceof Error ? error.message : '';
      const timedOut = /timeout|timed out|aborted/i.test(message);
      return {
        ok: false,
        error: traceError(
          timedOut ? 'TIMEOUT' : 'MCP_PROTOCOL_ERROR',
          timedOut ? 'The MCP tool call timed out.' : 'The MCP tool call failed.',
          { providerId: session.providerId, toolName, retryable: true },
        ),
      };
    }
  }

  /** Close every session (idempotent, never throws). */
  async shutdown(): Promise<void> {
    const sessions = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.all(
      sessions.map(async (session) => {
        try {
          await this.closeSession(session);
        } catch {
          // ignore
        }
      }),
    );
  }

  /** Close the sessions for one connection (revocation, logout). */
  async releaseConnection(ownerId: string, connectionId: string): Promise<void> {
    for (const [key, session] of this.sessions) {
      if (session.ownerId === ownerId && session.connectionId === connectionId) {
        await this.closeSession(session);
        this.sessions.delete(key);
      }
    }
  }
}

/**
 * Generic MCP provider adapter.
 *
 * Implements the frozen {@link PluginProviderAdapter} over an MCP server reached
 * with Streamable HTTP. This is the "escape hatch" provider: it is only usable
 * for endpoints the deployment explicitly allowlists, and it is never pointed at
 * an arbitrary user-supplied URL without validation.
 *
 * Security properties:
 *  - endpoints pass `validateMcpEndpoint` before any connection attempt,
 *  - bearer tokens travel in headers, never the URL,
 *  - sessions are pooled per (owner, connection, endpoint) and closed on shutdown,
 *  - tool risk is derived from MCP annotations + capability defaults, and any
 *    unknown tool is classified `write` (fail-safe) rather than `read`,
 *  - discovery results are normalized to the shared descriptor.
 */
import type {
  AdapterCredential,
  AdapterDiscoverToolsInput,
  AdapterInvokeInput,
  AdapterInvokeOutput,
  AdapterListConnectionsInput,
  PluginAdapterTool,
  PluginProviderAdapter,
  ServerConnectionIdentity,
  StructuredPluginError,
} from '@/server/plugins/contracts';
import { validateMcpEndpoint, endpointKey } from './endpoint-policy';
import { McpSessionPool, type McpSessionDeps } from './session';
import { traceError } from '@/server/plugins/runtime/tracing';

/** Default capability set assumed for an unknown generic MCP tool. */
const DEFAULT_CAPABILITIES: PluginAdapterTool['capabilities'] = [];

export interface GenericMcpAdapterOptions {
  /** Endpoint allowlist. Required in production; empty disables the adapter. */
  allowedEndpoints: readonly string[];
  /** Identity verification: map a connection to its stored endpoint. */
  endpointForConnection: (connection: ServerConnectionIdentity) => string | undefined;
  /**
   * Resolve the bearer token for a connection. Kept as a callback so this module
   * never stores or logs credentials.
   */
  tokenForConnection?: (
    connection: ServerConnectionIdentity,
    signal?: AbortSignal,
  ) => Promise<string | undefined>;
  sessionDeps?: McpSessionDeps;
  pool?: McpSessionPool;
  /** Maps discovered tool names to capabilities/risk. Defaults to fail-safe. */
  classifyTool?: (toolName: string) => {
    riskClass?: PluginAdapterTool['riskClass'];
    capabilities?: PluginAdapterTool['capabilities'];
  };
}

export class GenericMcpAdapter implements PluginProviderAdapter {
  readonly providerId = 'generic-mcp' as const;
  private pool: McpSessionPool;
  private options: GenericMcpAdapterOptions;

  constructor(options: GenericMcpAdapterOptions) {
    this.options = options;
    this.pool = options.pool ?? new McpSessionPool(options.sessionDeps);
  }

  isAvailable(): boolean {
    return this.options.allowedEndpoints.length > 0;
  }

  private endpointFor(connection: ServerConnectionIdentity): URL | StructuredPluginError {
    const raw = this.options.endpointForConnection(connection);
    const decision = validateMcpEndpoint(raw, { allowlist: this.options.allowedEndpoints });
    if (!decision.ok) {
      return traceError('MCP_ENDPOINT_REJECTED', decision.message, {
        providerId: this.providerId,
        details: { reason: decision.reason },
      });
    }
    return decision.url;
  }

  async verifyConnection(input: {
    connection: ServerConnectionIdentity;
    credential: AdapterCredential;
    signal?: AbortSignal;
  }): Promise<
    { ok: true; grantedScopes: readonly string[] } | { ok: false; error: StructuredPluginError }
  > {
    const url = this.endpointFor(input.connection);
    if (!(url instanceof URL)) return { ok: false, error: url };
    const acquired = await this.pool.acquire({
      key: {
        ownerId: input.connection.ownerId,
        connectionId: input.connection.connectionId,
        endpoint: endpointKey(url),
      },
      providerId: this.providerId,
      endpointUrl: url,
      accessToken: input.credential.accessToken,
      signal: input.signal,
    });
    if (!acquired.ok) return acquired;
    // A successful MCP initialize is the verification: the server accepted the
    // session. Scopes are the connection's stored scopes; MCP does not report them.
    return { ok: true, grantedScopes: input.connection.grantedScopes };
  }

  async listConnections(
    input: AdapterListConnectionsInput,
  ): Promise<readonly ServerConnectionIdentity[]> {
    void input;
    // Connection persistence belongs to Agent 2. The runtime supplies identities
    // through its own `listConnections` hook when this returns nothing.
    return [];
  }

  async discoverTools(input: AdapterDiscoverToolsInput): Promise<readonly PluginAdapterTool[]> {
    const url = this.endpointFor(input.connection);
    if (!(url instanceof URL)) return [];
    const token = this.options.tokenForConnection
      ? await this.options.tokenForConnection(input.connection, input.signal)
      : undefined;
    const acquired = await this.pool.acquire({
      key: {
        ownerId: input.connection.ownerId,
        connectionId: input.connection.connectionId,
        endpoint: endpointKey(url),
      },
      providerId: this.providerId,
      endpointUrl: url,
      accessToken: token,
      signal: input.signal,
    });
    if (!acquired.ok) return [];

    const defaultsFor = (toolName: string) => {
      const classified = this.options.classifyTool?.(toolName);
      return {
        // Fail-safe: an unclassified tool is a write, which requires approval.
        riskClass: classified?.riskClass ?? ('write' as const),
        capabilities: classified?.capabilities ?? DEFAULT_CAPABILITIES,
      };
    };

    // The classifier runs per remote tool inside the pool so MCP annotations are
    // applied during the single normalization pass.
    const listed = await this.pool.listTools(acquired.session, defaultsFor, input.signal);
    if (!listed.ok) return [];
    return listed.tools;
  }

  async invoke(
    input: AdapterInvokeInput,
  ): Promise<{ ok: true; output: AdapterInvokeOutput } | { ok: false; error: StructuredPluginError }> {
    const url = this.endpointFor(input.connection);
    if (!(url instanceof URL)) return { ok: false, error: url };
    const acquired = await this.pool.acquire({
      key: {
        ownerId: input.connection.ownerId,
        connectionId: input.connection.connectionId,
        endpoint: endpointKey(url),
      },
      providerId: this.providerId,
      endpointUrl: url,
      accessToken: input.credential.accessToken,
      signal: input.signal,
    });
    if (!acquired.ok) return acquired;

    const called = await this.pool.callTool(
      acquired.session,
      input.toolName,
      input.args,
      input.signal,
    );
    if (!called.ok) return { ok: false, error: called.error };
    return { ok: true, output: { data: called.data } };
  }

  async dispose(): Promise<void> {
    await this.pool.shutdown();
  }

  /** Test/diagnostics hook. */
  get sessionPool(): McpSessionPool {
    return this.pool;
  }
}

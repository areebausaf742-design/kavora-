/**
 * Test fixtures for the plugin runtime.
 *
 * `FakeAdapter` implements the frozen {@link PluginProviderAdapter} contract and
 * records every call, so tests assert on *observed* behaviour (concurrency,
 * attempts, cancellation) instead of on internal bookkeeping.
 */
import type {
  AdapterCredential,
  AdapterDiscoverToolsInput,
  AdapterInvokeInput,
  AdapterInvokeOutput,
  AdapterListConnectionsInput,
  PluginAdapterTool,
  PluginProviderAdapter,
  PluginToolInputSchema,
  ProviderId,
  ServerConnectionIdentity,
  StructuredPluginError,
} from '@/server/plugins/contracts';

export const OWNER_A = 'owner-aaaaaaaa-1111-2222-3333-444444444444';
export const OWNER_B = 'owner-bbbbbbbb-1111-2222-3333-444444444444';

export function connection(
  overrides: Partial<ServerConnectionIdentity> & { connectionId: string },
): ServerConnectionIdentity {
  return {
    providerId: 'github',
    ownerId: OWNER_A,
    state: 'connected',
    credentialHandle: `cred-${overrides.connectionId}`,
    grantedScopes: ['repo', 'repo:read', 'issues:read', 'code:read'],
    accountLabel: 'acme',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  } as ServerConnectionIdentity;
}

export function tool(
  overrides: Partial<PluginAdapterTool> & { toolName: string },
): PluginAdapterTool {
  const riskClass = overrides.riskClass ?? 'read';
  return {
    providerId: 'github',
    label: overrides.toolName,
    description: '',
    riskClass,
    capabilities: ['repo.read'],
    requiresApproval: riskClass !== 'read',
    readOnly: riskClass === 'read',
    inputSchema: { type: 'object', properties: {}, required: [] },
    ...overrides,
  } as PluginAdapterTool;
}

export function schema(
  properties: Record<string, PluginToolInputSchema['properties'][string]>,
  required: string[] = [],
): PluginToolInputSchema {
  return { type: 'object', properties, required, additionalProperties: false };
}

export interface InvokeRecord {
  toolName: string;
  args: Record<string, unknown>;
  ownerId: string;
  startedAt: number;
  endedAt?: number;
  attempt: number;
}

export interface FakeAdapterOptions {
  providerId?: ProviderId;
  connections?: ServerConnectionIdentity[];
  tools?: PluginAdapterTool[];
  /** Deterministic per-call latency. */
  latencyMs?: number;
  /** Replace the default echo behaviour. */
  onInvoke?: (
    input: AdapterInvokeInput,
    attempt: number,
  ) => Promise<
    { ok: true; output: AdapterInvokeOutput } | { ok: false; error: StructuredPluginError }
  >;
  /** Throw instead of returning an error result. */
  throwOnInvoke?: boolean;
  discoverLatencyMs?: number;
  available?: boolean;
  grantedScopes?: string[];
}

export class FakeAdapter implements PluginProviderAdapter {
  readonly providerId: ProviderId;
  readonly invocations: InvokeRecord[] = [];
  private attemptCounter = new Map<string, number>();
  private options: FakeAdapterOptions;
  private active = 0;
  peakConcurrency = 0;
  discoverCalls = 0;
  disposed = 0;
  currentConcurrency = 0;

  constructor(options: FakeAdapterOptions = {}) {
    this.providerId = options.providerId ?? 'github';
    this.options = options;
  }

  isAvailable(): boolean {
    return this.options.available !== false;
  }

  async verifyConnection(): Promise<
    { ok: true; grantedScopes: readonly string[] } | { ok: false; error: StructuredPluginError }
  > {
    return { ok: true, grantedScopes: this.options.grantedScopes ?? ['repo', 'repo:read'] };
  }

  async listConnections(
    input: AdapterListConnectionsInput,
  ): Promise<readonly ServerConnectionIdentity[]> {
    void input;
    return this.options.connections ?? [];
  }

  async discoverTools(input: AdapterDiscoverToolsInput): Promise<readonly PluginAdapterTool[]> {
    this.discoverCalls++;
    if (this.options.discoverLatencyMs) {
      await new Promise((resolve) => setTimeout(resolve, this.options.discoverLatencyMs));
    }
    input.signal?.throwIfAborted();
    return (this.options.tools ?? []).map((entry) => ({ ...entry, providerId: this.providerId }));
  }

  async invoke(
    input: AdapterInvokeInput,
  ): Promise<{ ok: true; output: AdapterInvokeOutput } | { ok: false; error: StructuredPluginError }> {
    const key = input.toolName;
    const attempt = (this.attemptCounter.get(key) ?? 0) + 1;
    this.attemptCounter.set(key, attempt);
    const record: InvokeRecord = {
      toolName: input.toolName,
      args: { ...input.args },
      ownerId: input.connection.ownerId,
      startedAt: Date.now(),
      attempt,
    };
    this.invocations.push(record);
    this.active++;
    this.currentConcurrency = this.active;
    this.peakConcurrency = Math.max(this.peakConcurrency, this.active);

    try {
      if (this.options.latencyMs) {
        await new Promise((resolve) => setTimeout(resolve, this.options.latencyMs));
      }
      input.signal?.throwIfAborted();
      if (this.options.throwOnInvoke) throw new Error('boom');
      if (this.options.onInvoke) return await this.options.onInvoke(input, attempt);
      return { ok: true, output: { data: { echo: input.toolName, args: input.args } } };
    } finally {
      this.active--;
      record.endedAt = Date.now();
    }
  }

  /** Optional additive credential hook used by the runtime factory. */
  async resolveCredential(): Promise<{ ok: true; credential: AdapterCredential }> {
    return { ok: true, credential: { credentialHandle: 'cred-handle', accessToken: 'tok_test' } };
  }

  async dispose(): Promise<void> {
    this.disposed++;
  }
}

/** A GitHub-shaped tool set used by most routing tests. */
export function githubTools(): PluginAdapterTool[] {
  return [
    tool({
      toolName: 'repos.get',
      label: 'Read repository',
      description: 'Read repository metadata and default branch',
      capabilities: ['repo.read'],
      inputSchema: schema(
        {
          owner: { type: 'string', description: 'Repository owner' },
          repo: { type: 'string', description: 'Repository name' },
        },
        ['owner', 'repo'],
      ),
    }),
    tool({
      toolName: 'code.search',
      label: 'Search code',
      description: 'Search code for bugs, issues and vulnerabilities',
      capabilities: ['code.search'],
      inputSchema: schema(
        {
          owner: { type: 'string', description: 'Repository owner' },
          repo: { type: 'string', description: 'Repository name' },
          query: { type: 'string', description: 'Search terms' },
        },
        ['owner', 'repo', 'query'],
      ),
    }),
    tool({
      toolName: 'issues.list',
      label: 'List issues',
      description: 'List open issues in a repository',
      capabilities: ['issues.read'],
      inputSchema: schema(
        {
          owner: { type: 'string', description: 'Repository owner' },
          repo: { type: 'string', description: 'Repository name' },
        },
        ['owner', 'repo'],
      ),
    }),
    tool({
      toolName: 'issues.create',
      label: 'Create issue',
      description: 'Create an issue in a repository',
      riskClass: 'write',
      capabilities: ['issues.write'],
      inputSchema: schema(
        {
          owner: { type: 'string', description: 'Repository owner' },
          repo: { type: 'string', description: 'Repository name' },
          title: { type: 'string', description: 'Issue title' },
        },
        ['owner', 'repo', 'title'],
      ),
    }),
    tool({
      toolName: 'pulls.list',
      label: 'List pull requests',
      description: 'List pull requests with diffs',
      capabilities: ['pull-request.read'],
      inputSchema: schema(
        {
          owner: { type: 'string', description: 'Repository owner' },
          repo: { type: 'string', description: 'Repository name' },
        },
        ['owner', 'repo'],
      ),
    }),
  ];
}

/** Findings-shaped provider output, for verification tests. */
export function findingsPayload(titles: readonly string[]) {
  return {
    items: titles.map((title, index) => ({
      title,
      detail: `Detail for ${title}`,
      severity: ['critical', 'high', 'medium', 'low'][index % 4],
      url: `https://github.com/acme/api/issues/${index + 1}`,
    })),
  };
}

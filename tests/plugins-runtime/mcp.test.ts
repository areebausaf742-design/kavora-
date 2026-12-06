/**
 * MCP layer: endpoint security policy, session lifecycle (with a fake transport),
 * tool discovery mapping, invocation, cancellation and safe shutdown.
 *
 * The official SDK is exercised only for its *types* here; the transport is
 * faked so tests are hermetic and assert on handshake/call bookkeeping rather
 * than network behaviour.
 */
import { describe, expect, it } from 'vitest';
import {
  validateMcpEndpoint,
  isBlockedHostname,
  endpointKey,
} from '@/server/plugins/mcp/endpoint-policy';
import {
  McpSessionPool,
  toAdapterTool,
  MCP_IDLE_EVICTION_MS,
  type McpClientLike,
  type McpTransportLike,
} from '@/server/plugins/mcp/session';
import { GenericMcpAdapter } from '@/server/plugins/mcp/adapter';
import { connection } from './fixtures';

const ALLOW = ['mcp.example.com'];

describe('MCP endpoint policy', () => {
  it('accepts an allowlisted https endpoint', () => {
    const decision = validateMcpEndpoint('https://mcp.example.com/v1/mcp', { allowlist: ALLOW });
    expect(decision.ok).toBe(true);
    if (decision.ok) expect(endpointKey(decision.url)).toBe('https://mcp.example.com/v1/mcp');
  });

  it.each([
    ['http://mcp.example.com/mcp', 'unsupported_scheme'],
    ['https://user:pw@mcp.example.com/mcp', 'embedded_credentials'],
    ['https://mcp.example.com/mcp?access_token=abc', 'query_not_allowed'],
    ['https://mcp.example.com/mcp#frag', 'fragment_not_allowed'],
    ['https://localhost/mcp', 'blocked_host'],
    ['https://127.0.0.1/mcp', 'blocked_host'],
    ['https://169.254.169.254/latest/meta-data', 'blocked_host'],
    ['https://10.0.0.5/mcp', 'blocked_host'],
    ['https://[::1]/mcp', 'blocked_host'],
    ['https://evil.example.org/mcp', 'host_not_allowlisted'],
    ['not-a-url', 'not_a_url'],
  ])('rejects %s with %s', (url, reason) => {
    const decision = validateMcpEndpoint(url, { allowlist: ALLOW });
    expect(decision.ok).toBe(false);
    if (!decision.ok) expect(decision.reason).toBe(reason);
  });

  it('blocks private and metadata hosts by name and range', () => {
    for (const host of [
      'localhost',
      'metadata.google.internal',
      'db.internal',
      'printer.local',
      '172.16.0.1',
      '192.168.1.1',
      '100.64.0.1',
      'fd00::1',
      'fe80::1',
      '0.0.0.0',
    ]) {
      expect(isBlockedHostname(host)).toBe(true);
    }
    expect(isBlockedHostname('api.github.com')).toBe(false);
  });

  it('never accepts a token in the URL, only as a header', () => {
    const withToken = validateMcpEndpoint('https://mcp.example.com/mcp?token=abc123', {
      allowlist: ALLOW,
    });
    expect(withToken.ok).toBe(false);
  });
});

function fakeClient(overrides: Partial<McpClientLike> = {}) {
  const state = {
    connectCalls: 0,
    closeCalls: 0,
    listed: 0,
    called: [] as { name: string; args: Record<string, unknown> }[],
    lastInit: undefined as RequestInit | undefined,
  };
  const client: McpClientLike & { state: typeof state } = {
    state,
    async connect(transport, options) {
      state.connectCalls++;
      void transport;
      void options;
    },
    async listTools() {
      state.listed++;
      return {
        tools: [
          {
            name: 'search_issues',
            description: 'Search issues',
            inputSchema: {
              type: 'object',
              properties: { query: { type: 'string', description: 'q' }, limit: { type: 'integer' } },
              required: ['query'],
            },
            annotations: { readOnlyHint: true },
          },
          {
            name: 'delete_issue',
            description: 'Delete an issue',
            inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
            annotations: { destructiveHint: true },
          },
        ],
      };
    },
    async callTool(params) {
      state.called.push({ name: params.name, args: params.arguments ?? {} });
      return {
        content: [{ type: 'text', text: JSON.stringify({ items: [{ title: 'result' }] }) }],
      };
    },
    async close() {
      state.closeCalls++;
    },
    ...overrides,
  };
  return client;
}

describe('McpSessionPool', () => {
  function pool(client: McpClientLike) {
    const transports: { url: URL; init: RequestInit }[] = [];
    const instance = new McpSessionPool({
      createClient: () => client,
      createTransport: (url, init) => {
        transports.push({ url, init });
        const transport: McpTransportLike & { closed?: boolean } = {
          sessionId: 'session-1',
          async close() {
            this.closed = true;
          },
        };
        return transport;
      },
    });
    return { instance, transports };
  }

  const key = { ownerId: 'owner-a', connectionId: 'conn-1', endpoint: 'https://mcp.example.com/mcp' };

  it('reuses a pooled session and sends the bearer token as a header', async () => {
    const client = fakeClient();
    const { instance, transports } = pool(client);
    const first = await instance.acquire({
      key,
      providerId: 'generic-mcp',
      endpointUrl: new URL(key.endpoint),
      accessToken: 'secret-token',
    });
    expect(first.ok).toBe(true);
    const second = await instance.acquire({
      key,
      providerId: 'generic-mcp',
      endpointUrl: new URL(key.endpoint),
      accessToken: 'secret-token',
    });
    expect(second.ok).toBe(true);
    expect(client.state.connectCalls).toBe(1);
    expect(transports).toHaveLength(1);
    const headers = transports[0].init.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer secret-token');
    // The token is never in the URL.
    expect(transports[0].url.toString()).not.toContain('secret-token');
    expect(transports[0].init.redirect).toBe('error');
    expect(transports[0].init.credentials).toBe('omit');
  });

  it('isolates sessions per owner', async () => {
    const client = fakeClient();
    const { instance } = pool(client);
    await instance.acquire({ key, providerId: 'generic-mcp', endpointUrl: new URL(key.endpoint) });
    await instance.acquire({
      key: { ...key, ownerId: 'owner-b' },
      providerId: 'generic-mcp',
      endpointUrl: new URL(key.endpoint),
    });
    expect(instance.size).toBe(2);
    expect(instance.sizeForOwner('owner-a')).toBe(1);
    expect(instance.sizeForOwner('owner-b')).toBe(1);
  });

  it('maps MCP tools to adapter descriptors and preserves annotations', async () => {
    const client = fakeClient();
    const { instance } = pool(client);
    const acquired = await instance.acquire({
      key,
      providerId: 'generic-mcp',
      endpointUrl: new URL(key.endpoint),
    });
    expect(acquired.ok).toBe(true);
    if (!acquired.ok) return;
    const listed = await instance.listTools(acquired.session, () => ({
      riskClass: 'read',
      capabilities: [],
    }));
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    const [search, del] = listed.tools;
    expect(search.toolName).toBe('search_issues');
    expect(search.inputSchema.properties.query).toMatchObject({ type: 'string' });
    expect(search.inputSchema.required).toEqual(['query']);
    expect(search.readOnly).toBe(true);
    expect(del.riskClass).toBe('destructive');
    expect(del.requiresApproval).toBe(true);
  });

  it('returns a structured error when the handshake fails', async () => {
    const client = fakeClient({
      connect: async () => {
        throw new Error('401 Unauthorized');
      },
    });
    const { instance } = pool(client);
    const acquired = await instance.acquire({
      key,
      providerId: 'generic-mcp',
      endpointUrl: new URL(key.endpoint),
    });
    expect(acquired.ok).toBe(false);
    if (!acquired.ok) {
      expect(acquired.error.code).toBe('PROVIDER_AUTH');
      expect(acquired.error.message).not.toContain('401');
    }
  });

  it('reports a timeout as TIMEOUT and a protocol failure as MCP_PROTOCOL_ERROR', async () => {
    const client = fakeClient();
    client.callTool = async () => {
      throw new Error('Request timed out');
    };
    const { instance } = pool(client);
    const acquired = await instance.acquire({
      key,
      providerId: 'generic-mcp',
      endpointUrl: new URL(key.endpoint),
    });
    if (!acquired.ok) throw new Error('acquire failed');
    const timeout = await instance.callTool(acquired.session, 'search_issues', {});
    expect(timeout.ok).toBe(false);
    if (!timeout.ok) expect(timeout.error.code).toBe('TIMEOUT');

    const broken = fakeClient();
    broken.listTools = async () => {
      throw new Error('bad json');
    };
    const other = pool(broken);
    const session = await other.instance.acquire({
      key,
      providerId: 'generic-mcp',
      endpointUrl: new URL(key.endpoint),
    });
    if (!session.ok) throw new Error('acquire failed');
    const listed = await other.instance.listTools(session.session, () => ({
      riskClass: 'read',
      capabilities: [],
    }));
    expect(listed.ok).toBe(false);
    if (!listed.ok) expect(listed.error.code).toBe('MCP_PROTOCOL_ERROR');
  });

  it('reports cancellation', async () => {
    const client = fakeClient();
    client.callTool = async (_params, _schema, options) => {
      if (options?.signal?.aborted) throw new Error('aborted');
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      return { content: [] };
    };
    const { instance } = pool(client);
    const acquired = await instance.acquire({
      key,
      providerId: 'generic-mcp',
      endpointUrl: new URL(key.endpoint),
    });
    if (!acquired.ok) throw new Error('acquire failed');
    const controller = new AbortController();
    controller.abort();
    const cancelled = await instance.callTool(acquired.session, 'search_issues', {}, controller.signal);
    expect(cancelled.ok).toBe(false);
    if (!cancelled.ok) expect(cancelled.error.code).toBe('CANCELLED');
  });

  it('evicts idle sessions and shuts down idempotently', async () => {
    let clock = 0;
    const client = fakeClient();
    const transports: McpTransportLike[] = [];
    const instance = new McpSessionPool({
      now: () => clock,
      createClient: () => client,
      createTransport: () => {
        const transport: McpTransportLike = { async close() {} };
        transports.push(transport);
        return transport;
      },
    });
    await instance.acquire({ key, providerId: 'generic-mcp', endpointUrl: new URL(key.endpoint) });
    expect(instance.size).toBe(1);
    clock = MCP_IDLE_EVICTION_MS + 1;
    await instance.acquire({ key, providerId: 'generic-mcp', endpointUrl: new URL(key.endpoint) });
    // The idle session was closed and a fresh connection opened.
    expect(client.state.connectCalls).toBe(2);
    await instance.shutdown();
    await instance.shutdown();
    expect(instance.size).toBe(0);
  });

  it('releases only one connection\'s sessions on revocation', async () => {
    const client = fakeClient();
    const { instance } = pool(client);
    await instance.acquire({ key, providerId: 'generic-mcp', endpointUrl: new URL(key.endpoint) });
    await instance.acquire({
      key: { ...key, connectionId: 'conn-2' },
      providerId: 'generic-mcp',
      endpointUrl: new URL(key.endpoint),
    });
    await instance.releaseConnection('owner-a', 'conn-1');
    expect(instance.size).toBe(1);
  });
});

describe('toAdapterTool', () => {
  it('drops unsupported schema constructs and clamps description length', () => {
    const descriptor = toAdapterTool('generic-mcp', {
      name: 'do_thing',
      description: 'x'.repeat(2_000),
      inputSchema: {
        type: 'object',
        properties: {
          anything: { type: 'string', oneOf: [{ type: 'string' }], format: 'email' },
        },
      },
    }, { riskClass: 'read', capabilities: [] });
    expect(descriptor.description.length).toBeLessThanOrEqual(500);
    expect(descriptor.inputSchema.properties.anything).toEqual({
      type: 'string',
      description: '',
    });
  });
});

describe('GenericMcpAdapter', () => {
  it('is unavailable with an empty allowlist and never connects', async () => {
    const adapter = new GenericMcpAdapter({
      allowedEndpoints: [],
      endpointForConnection: () => 'https://mcp.example.com/mcp',
    });
    expect(adapter.isAvailable()).toBe(false);
    const tools = await adapter.discoverTools({
      connection: connection({ connectionId: 'c1', providerId: 'generic-mcp' }),
    });
    expect(tools).toHaveLength(0);
  });

  it('rejects a non-allowlisted endpoint with MCP_ENDPOINT_REJECTED', async () => {
    const adapter = new GenericMcpAdapter({
      allowedEndpoints: ['allowed.example.com'],
      endpointForConnection: () => 'https://attacker.example.org/mcp',
    });
    const result = await adapter.invoke({
      connection: connection({ connectionId: 'c1', providerId: 'generic-mcp' }),
      credential: { credentialHandle: 'h' },
      toolName: 'search_issues',
      args: {},
      traceId: 't',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('MCP_ENDPOINT_REJECTED');
  });

  it('discovers and invokes tools through a pooled session', async () => {
    const client = fakeClient();
    const adapter = new GenericMcpAdapter({
      allowedEndpoints: ['mcp.example.com'],
      endpointForConnection: () => 'https://mcp.example.com/mcp',
      tokenForConnection: async () => 'secret-token',
      sessionDeps: {
        createClient: () => client,
        createTransport: () => ({ async close() {} }),
      },
      classifyTool: () => ({ riskClass: 'read', capabilities: [] }),
    });
    const conn = connection({ connectionId: 'c1', providerId: 'generic-mcp' });
    const tools = await adapter.discoverTools({ connection: conn });
    expect(tools.map((tool) => tool.toolName)).toEqual(['search_issues', 'delete_issue']);
    expect(tools[1].riskClass).toBe('destructive');

    const invoked = await adapter.invoke({
      connection: conn,
      credential: { credentialHandle: 'h', accessToken: 'secret-token' },
      toolName: 'search_issues',
      args: { query: 'bugs' },
      traceId: 't',
    });
    expect(invoked.ok).toBe(true);
    expect(client.state.called[0]).toEqual({ name: 'search_issues', args: { query: 'bugs' } });
    await adapter.dispose();
  });

  it('fails safe: an unclassified MCP tool requires approval', async () => {
    const client = fakeClient();
    const adapter = new GenericMcpAdapter({
      allowedEndpoints: ['mcp.example.com'],
      endpointForConnection: () => 'https://mcp.example.com/mcp',
      sessionDeps: { createClient: () => client, createTransport: () => ({ async close() {} }) },
    });
    const tools = await adapter.discoverTools({
      connection: connection({ connectionId: 'c1', providerId: 'generic-mcp' }),
    });
    expect(tools.every((tool) => tool.riskClass !== 'read')).toBe(true);
  });
});

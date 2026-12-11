// @vitest-environment node
/** Real TLS sockets + the official SDK. Only DNS answers / routing to the local
 * fixture are controlled; TLS verification, HTTP, parsing and cancellation run. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import https from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo, LookupFunction } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assertResolvableEndpoint,
  createPinnedMcpFetch,
  isBlockedIp,
  type DnsLookupFn,
} from '@/server/plugins/mcp/endpoint-policy';
import { McpSessionPool } from '@/server/plugins/mcp/session';

const PUBLIC_IP = '93.184.216.34';
const publicDns: DnsLookupFn = async () => [{ address: PUBLIC_IP, family: 4 }];
let certificate: Buffer;
let key: Buffer;
let certDir: string;
let server: https.Server;
let url: URL;
let handler: (req: IncomingMessage, res: ServerResponse) => void;
let requests: { host?: string; authorization?: string; path?: string }[];
let dialAddresses: string[];
const cleanups: (() => Promise<unknown>)[] = [];

beforeAll(() => {
  certDir = mkdtempSync(join(tmpdir(), 'kavora-mcp-tls-'));
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-keyout',
      join(certDir, 'key.pem'),
      '-out',
      join(certDir, 'cert.pem'),
      '-subj',
      '/CN=mcp.example.com',
      '-addext',
      'subjectAltName=DNS:mcp.example.com',
    ],
    { stdio: 'ignore' },
  );
  certificate = readFileSync(join(certDir, 'cert.pem'));
  key = readFileSync(join(certDir, 'key.pem'));
});
afterAll(() => rmSync(certDir, { recursive: true, force: true }));

beforeEach(async () => {
  requests = [];
  dialAddresses = [];
  handler = (_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end('{"ok":true}');
  };
  server = https.createServer({ key, cert: certificate }, (req, res) => {
    requests.push({
      host: req.headers.host,
      authorization: req.headers.authorization,
      path: req.url,
    });
    handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = new URL(`https://mcp.example.com:${(server.address() as AddressInfo).port}/mcp`);

  // Translate the checked public destination into our local TLS fixture at the
  // very last socket boundary. Preserve the production lookup callback, SNI,
  // Host header and certificate verification (never rejectUnauthorized:false).
  const realConnect = tls.connect.bind(tls);
  vi.spyOn(tls, 'connect').mockImplementation(((options: tls.ConnectionOptions) => {
    const lookup = options.lookup;
    const route: LookupFunction = (hostname, opts, callback) => {
      const deliver = () => {
        if (opts.all) callback(null, [{ address: '127.0.0.1', family: 4 }]);
        else callback(null, '127.0.0.1', 4);
      };
      if (!lookup) {
        dialAddresses.push('uncontrolled-system-dns');
        deliver();
        return;
      }
      lookup(hostname, opts, (error, address) => {
        if (error) {
          callback(error, '', 4);
          return;
        }
        const values = Array.isArray(address) ? address.map((a) => a.address) : [address];
        dialAddresses.push(...values);
        deliver();
      });
    };
    return realConnect({ ...options, ca: certificate, lookup: route });
  }) as typeof tls.connect);
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  vi.restoreAllMocks();
});

function secureFetch(options: Record<string, unknown> = {}) {
  const fetcher = createPinnedMcpFetch({ endpointUrl: url, lookup: publicDns, ...options });
  cleanups.push(async () => {
    if ('close' in fetcher) await (fetcher.close as () => Promise<void>)();
  });
  return fetcher;
}

describe('MCP resolved-address policy', () => {
  it.each([
    '::ffff:7f00:1',
    '::ffff:a00:1',
    '::ffff:169.254.169.254',
    '64:ff9b::a00:1',
    '2002:a00:1::',
    '2001::1',
    '192.0.0.1',
    '192.0.2.1',
    '198.51.100.1',
    '203.0.113.1',
  ])('blocks mapped, translation, transition and non-global addresses (%s)', (address) => {
    expect(isBlockedIp(address)).toBe(true);
  });

  it('rejects the entire answer when even one address is private', async () => {
    await expect(
      assertResolvableEndpoint(url, {
        lookup: async () => [
          { address: PUBLIC_IP, family: 4 },
          { address: '10.0.0.1', family: 4 },
        ],
      }),
    ).rejects.toMatchObject({ reason: 'blocked_resolved_ip' });
  });

  it('bounds DNS stalls and respects an already aborted request', async () => {
    const stalled: DnsLookupFn = () => new Promise(() => {});
    await expect(
      assertResolvableEndpoint(url, { lookup: stalled, timeoutMs: 25 }),
    ).rejects.toMatchObject({ reason: 'dns_failure' });
    const controller = new AbortController();
    controller.abort();
    await expect(
      assertResolvableEndpoint(url, { lookup: publicDns, signal: controller.signal }),
    ).rejects.toThrow();
  });
});

describe('MCP pinned HTTP transport over real TLS', () => {
  it('pins the validated IP at the socket, preserving Host, SNI and bearer header', async () => {
    let lookups = 0;
    const fetcher = secureFetch({
      lookup: async () => {
        lookups++;
        // An unsafe answer on any later lookup must never be used by the socket.
        return [{ address: lookups === 1 ? PUBLIC_IP : '127.0.0.1', family: 4 }];
      },
    });
    expect(
      await (await fetcher(url, { headers: { authorization: 'Bearer test-only-secret' } })).json(),
    ).toEqual({ ok: true });
    expect(lookups).toBe(1);
    expect(dialAddresses).toEqual([PUBLIC_IP]);
    expect(requests).toEqual([
      { host: url.host, authorization: 'Bearer test-only-secret', path: '/mcp' },
    ]);
  });

  it('rejects rebinding between requests before any second network request', async () => {
    let lookups = 0;
    const fetcher = secureFetch({
      lookup: async () => [{ address: ++lookups === 1 ? PUBLIC_IP : '127.0.0.1', family: 4 }],
    });
    await (await fetcher(url)).text();
    await expect(fetcher(url)).rejects.toThrow();
    expect(requests).toHaveLength(1);
  });

  it.each(['https://other.example.com/mcp', '/different-path'])(
    'never follows redirects (%s)',
    async (location) => {
      handler = (_req, res) => {
        res.writeHead(302, { location });
        res.end();
      };
      await expect(
        secureFetch()(url, { headers: { authorization: 'Bearer test-only-secret' } }),
      ).rejects.toThrow();
      expect(requests).toHaveLength(1);
    },
  );

  it('rejects SDK requests to a different origin before sending bearer headers', async () => {
    await expect(secureFetch()(new URL('https://other.example.com/mcp'))).rejects.toThrow();
    expect(requests).toHaveLength(0);
  });

  it('bounds a server that accepts a connection but never sends headers', async () => {
    handler = () => {};
    await expect(secureFetch({ requestTimeoutMs: 150 })(url)).rejects.toThrow();
    expect(requests).toHaveLength(1);
  });

  it('aborts in-flight requests and releases their sockets', async () => {
    let accepted!: () => void;
    const received = new Promise<void>((resolve) => {
      accepted = resolve;
    });
    handler = () => accepted();
    const controller = new AbortController();
    const pending = secureFetch()(url, { signal: controller.signal });
    await received;
    controller.abort();
    await expect(pending).rejects.toThrow();
  });

  it.each(['content-length', 'chunked-json', 'chunked-sse'])(
    'enforces byte budgets for %s responses',
    async (kind) => {
      handler = (_req, res) => {
        res.setHeader(
          'content-type',
          kind === 'chunked-sse' ? 'text/event-stream' : 'application/json',
        );
        if (kind === 'content-length') res.setHeader('content-length', '2048');
        else res.setHeader('transfer-encoding', 'chunked');
        res.write('x'.repeat(200));
        res.end('x'.repeat(200));
      };
      await expect(
        (async () => (await secureFetch({ maxResponseBytes: 256 })(url)).text())(),
      ).rejects.toThrow(/size budget|oversized/);
      expect(requests).toHaveLength(1);
    },
  );
});

function rpcFixture() {
  handler = (req, res) => {
    if (req.method === 'GET') {
      res.writeHead(405);
      res.end();
      return;
    }
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const message = JSON.parse(body);
      if (message.id === undefined) {
        res.writeHead(202);
        res.end();
        return;
      }
      let result: unknown;
      if (message.method === 'initialize')
        result = {
          protocolVersion: message.params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'controlled-fixture', version: '1' },
        };
      else if (message.method === 'tools/list')
        result = { tools: [{ name: 'echo', inputSchema: { type: 'object', properties: {} } }] };
      else result = { content: [{ type: 'text', text: '{"echo":true}' }] };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
    });
  };
}

describe('official MCP SDK transport integration', () => {
  it('performs initialize, discovery and invocation, then cleans up the session', async () => {
    rpcFixture();
    const pool = new McpSessionPool({ lookup: publicDns });
    cleanups.push(() => pool.shutdown());
    const acquired = await pool.acquire({
      key: { ownerId: 'a', connectionId: 'c', endpoint: url.href },
      endpointUrl: url,
      providerId: 'generic-mcp',
      accessToken: 'test-only-secret',
    });
    expect(acquired.ok).toBe(true);
    if (!acquired.ok) return;
    const tools = await pool.listTools(acquired.session, () => ({
      riskClass: 'read',
      capabilities: [],
    }));
    expect(tools.ok && tools.tools.map((tool) => tool.toolName)).toEqual(['echo']);
    expect(await pool.callTool(acquired.session, 'echo', {})).toMatchObject({
      ok: true,
      data: { echo: true },
    });
    expect(dialAddresses.length).toBeGreaterThan(0);
    expect(dialAddresses.every((address) => address === PUBLIC_IP)).toBe(true);
    expect(requests.every((request) => request.authorization === 'Bearer test-only-secret')).toBe(
      true,
    );
    await pool.releaseConnection('a', 'c');
    expect(pool.size).toBe(0);
  });

  it('evicts and closes failed sessions instead of reusing broken transports', async () => {
    rpcFixture();
    const pool = new McpSessionPool({ lookup: publicDns, maxResponseBytes: 1024 });
    cleanups.push(() => pool.shutdown());
    const input = {
      key: { ownerId: 'a', connectionId: 'c', endpoint: url.href },
      endpointUrl: url,
      providerId: 'generic-mcp' as const,
    };
    const acquired = await pool.acquire(input);
    expect(acquired.ok).toBe(true);
    if (!acquired.ok) return;
    handler = (_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end('not-json');
    };
    expect((await pool.callTool(acquired.session, 'echo', {})).ok).toBe(false);
    expect(pool.size).toBe(0);
    rpcFixture();
    expect((await pool.acquire(input)).ok).toBe(true);
  });
});

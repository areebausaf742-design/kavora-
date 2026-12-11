/**
 * MCP endpoint validation.
 *
 * A plugin runtime that will connect to a URL supplied by a user is an SSRF
 * primitive unless it is gated. Every endpoint must pass ALL of:
 *
 *  1. `https:` only (no `http:`, no `file:`, no other schemes),
 *  2. no userinfo (`user:pass@host` is a credential leak into logs and URLs),
 *  3. no query string or fragment — access tokens must never travel in a URL,
 *  4. a host that is not loopback, link-local, private, CGNAT, multicast,
 *     `.internal`, `.local`, or a cloud metadata address,
 *  5. an allowlisted host, unless the caller explicitly supplies an allowlist
 *     entry for this owner (the runtime only accepts configured endpoints).
 *
 * The syntactic check cannot stop DNS rebinding on its own, so the
 * resolver-level check in `assertResolvableEndpoint` resolves the hostname
 * and validates every returned address. The transport layer applies it
 * before connecting AND inside the pinned fetch wrapper used for every
 * request, so a hostname that flips from public to private between the
 * check and the connect (or between requests) is rejected at the point of
 * use rather than silently followed.
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';

export type EndpointRejectionReason =
  | 'not_a_url'
  | 'unsupported_scheme'
  | 'embedded_credentials'
  | 'query_not_allowed'
  | 'fragment_not_allowed'
  | 'blocked_host'
  | 'host_not_allowlisted';

export interface EndpointPolicyOptions {
  /** Hostnames the runtime is configured to talk to. */
  allowlist: readonly string[];
  /** Permit explicit IP literals (never true in production). */
  allowIpLiterals?: boolean;
}

export type EndpointDecision =
  { ok: true; url: URL } | { ok: false; reason: EndpointRejectionReason; message: string };

const BLOCKED_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.home.arpa',
  '.in-addr.arpa',
  '.test',
  '.invalid',
  '.example',
];

const BLOCKED_EXACT_HOSTS = new Set([
  'localhost',
  'metadata.google.internal',
  'metadata',
  'instance-data',
  '169.254.169.254',
  'fd00:ec2::254',
]);

// Deny special-use IPv4 ranges. IPv6 must be global unicast, excluding
// documentation and transition ranges (6to4/Teredo/NAT64 can encode private IPs).
const blockedIpv4 = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  blockedIpv4.addSubnet(address, prefix, 'ipv4');
const globalIpv6 = new BlockList();
globalIpv6.addSubnet('2000::', 3, 'ipv6');
const blockedIpv6 = new BlockList();
for (const [address, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
] as const)
  blockedIpv6.addSubnet(address, prefix, 'ipv6');

export function isBlockedHostname(hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  if (BLOCKED_EXACT_HOSTS.has(host)) return true;
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  const version = isIP(host);
  if (version !== 0) return isBlockedIp(host);
  return false;
}

/** True when a resolved IP address is in a blocked (non-public) range. */
export function isBlockedIp(address: string): boolean {
  const host = address.toLowerCase().replace(/^\[|\]$/g, '');
  const version = isIP(host);
  if (version === 4) return blockedIpv4.check(host, 'ipv4');
  if (version === 6) return !globalIpv6.check(host, 'ipv6') || blockedIpv6.check(host, 'ipv6');
  // Not a valid IP literal: treat as blocked (fail closed).
  return true;
}

/** Validate an MCP endpoint URL against the policy. Pure and synchronous. */
export function validateMcpEndpoint(
  raw: unknown,
  options: EndpointPolicyOptions,
): EndpointDecision {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, reason: 'not_a_url', message: 'Endpoint must be a non-empty URL string.' };
  }
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, reason: 'not_a_url', message: 'Endpoint is not a valid URL.' };
  }
  if (url.protocol !== 'https:') {
    return {
      ok: false,
      reason: 'unsupported_scheme',
      message: 'MCP endpoints must use https.',
    };
  }
  if (url.username || url.password) {
    return {
      ok: false,
      reason: 'embedded_credentials',
      message: 'Credentials must not appear in the endpoint URL.',
    };
  }
  if (url.search) {
    // Access tokens in query strings leak into logs, proxies and Referer headers.
    return {
      ok: false,
      reason: 'query_not_allowed',
      message: 'MCP endpoints must not carry a query string.',
    };
  }
  if (url.hash) {
    return {
      ok: false,
      reason: 'fragment_not_allowed',
      message: 'MCP endpoints must not carry a fragment.',
    };
  }
  if (isBlockedHostname(url.hostname)) {
    return {
      ok: false,
      reason: 'blocked_host',
      message: 'Endpoint resolves to a private, loopback or metadata address.',
    };
  }
  if (isIP(url.hostname.replace(/^\[|\]$/g, '')) && options.allowIpLiterals !== true) {
    return {
      ok: false,
      reason: 'blocked_host',
      message: 'IP-literal MCP endpoints are not permitted.',
    };
  }
  const allowlisted = options.allowlist.some(
    (entry) => entry.toLowerCase() === url.hostname.toLowerCase(),
  );
  if (!allowlisted) {
    return {
      ok: false,
      reason: 'host_not_allowlisted',
      message: 'Endpoint host is not in the MCP allowlist.',
    };
  }
  return { ok: true, url };
}

/** Normalized cache key for a validated endpoint (no credentials, no query). */
export function endpointKey(url: URL): string {
  return `${url.protocol}//${url.host}${url.pathname}`;
}

// ---------------------------------------------------------------------------
// DNS rebinding protection
// ---------------------------------------------------------------------------

export interface ResolvedAddress {
  address: string;
  family: number;
}

export type DnsLookupFn = (
  hostname: string,
  options: { all: true; verbatim?: boolean },
) => Promise<ResolvedAddress[]>;

const defaultLookup: DnsLookupFn = (hostname, options) =>
  dnsLookup(hostname, options) as Promise<ResolvedAddress[]>;

export class McpEndpointDnsError extends Error {
  readonly reason: 'dns_failure' | 'blocked_resolved_ip' | 'no_addresses';
  constructor(reason: 'dns_failure' | 'blocked_resolved_ip' | 'no_addresses', message: string) {
    super(message);
    this.name = 'McpEndpointDnsError';
    this.reason = reason;
  }
}

export interface AssertResolvableOptions {
  /** Injectable DNS lookup (tests). Defaults to `node:dns/promises` lookup. */
  lookup?: DnsLookupFn;
  /** Per-lookup deadline. Defaults to 5 s. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * Resolve `url`'s hostname and reject when any resolved address is blocked.
 *
 * This is the resolver-level check the syntactic policy cannot provide: an
 * allowlisted hostname that resolves to a private/loopback/metadata address
 * (DNS rebinding) is rejected here. IP literals are validated directly.
 * Throws {@link McpEndpointDnsError} on failure; never logs the hostname.
 */
export async function assertResolvableEndpoint(
  url: URL,
  options: AssertResolvableOptions = {},
): Promise<ResolvedAddress[]> {
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(hostname)) {
    if (isBlockedIp(hostname)) {
      throw new McpEndpointDnsError(
        'blocked_resolved_ip',
        'Endpoint resolves to a private, loopback or metadata address.',
      );
    }
    return [{ address: hostname, family: isIP(hostname) }];
  }
  const lookup = options.lookup ?? defaultLookup;
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : 5_000;
  let addresses: ResolvedAddress[];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    options.signal?.throwIfAborted();
    addresses = await Promise.race([
      lookup(hostname, { all: true, verbatim: true }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('DNS lookup timed out.')), timeoutMs);
        onAbort = () => reject(new Error('DNS lookup aborted.'));
        options.signal?.addEventListener('abort', onAbort, { once: true });
      }),
    ]);
  } catch {
    throw new McpEndpointDnsError('dns_failure', 'Endpoint hostname could not be resolved.');
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort) options.signal?.removeEventListener('abort', onAbort);
  }
  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new McpEndpointDnsError('no_addresses', 'Endpoint hostname resolved to no addresses.');
  }
  for (const entry of addresses) {
    if (
      !entry ||
      typeof entry.address !== 'string' ||
      isBlockedIp(entry.address) ||
      isIP(entry.address) !== entry.family
    ) {
      throw new McpEndpointDnsError(
        'blocked_resolved_ip',
        'Endpoint resolves to a private, loopback or metadata address.',
      );
    }
  }
  return addresses;
}

export interface PinnedFetchOptions extends AssertResolvableOptions {
  /** Already allowlisted endpoint. Every request is restricted to this origin. */
  endpointUrl: URL;
  /** Trusted dependency injection; never derived from provider/model input. */
  fetchImpl?: typeof fetch;
  maxResponseBytes?: number;
  /** Whole-request deadline, including streamed bodies. */
  requestTimeoutMs?: number;
}

export type PinnedMcpFetch = typeof fetch & { close(): Promise<void> };

/**
 * Resolve once per request, reject ANY unsafe answer, then supply ONLY that
 * validated immutable snapshot to the socket's lookup callback. No system DNS
 * lookup happens after validation. The original hostname remains in TLS SNI,
 * certificate verification and Host; replacing the URL with an IP would break
 * those guarantees. A fresh dispatcher per request also prevents a connection
 * established for an older DNS answer from escaping the next request's check.
 * Redirects (including same-origin), cross-origin SDK auth discovery, oversized
 * decoded bodies and stalled requests are rejected. Streams stay backpressured.
 */
export function createPinnedMcpFetch(options: PinnedFetchOptions): PinnedMcpFetch {
  // Keep fetch and Dispatcher on the same undici version; the Node-bundled
  // dispatcher protocol can differ from the explicit runtime dependency.
  const baseFetch = options.fetchImpl ?? (undiciFetch as unknown as typeof fetch);
  const origin = options.endpointUrl.origin;
  const maxBytes = positiveBudget(options.maxResponseBytes, 5 * 1024 * 1024);
  const requestTimeoutMs = positiveBudget(options.requestTimeoutMs, 20_000);
  const active = new Set<() => Promise<void>>();
  let closed = false;

  const pinned = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (closed) throw new Error('MCP transport is closed.');
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    if (
      url.protocol !== 'https:' ||
      url.origin !== origin ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      throw new Error('MCP request URL is outside the endpoint policy.');
    }
    const controller = new AbortController();
    const parent = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const signal = AbortSignal.any([
      controller.signal,
      ...(parent ? [parent] : []),
      ...(options.signal ? [options.signal] : []),
    ]);
    const timer = setTimeout(
      () => controller.abort(new DOMException('MCP request timed out.', 'TimeoutError')),
      requestTimeoutMs,
    );
    timer.unref?.();
    let agent: Agent | undefined;
    let disposed = false;
    const dispose = async () => {
      if (disposed) return;
      disposed = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      active.delete(cancel);
      await agent?.destroy().catch(() => {});
    };
    const cancel = async () => {
      controller.abort(new DOMException('MCP transport closed.', 'AbortError'));
      await dispose();
    };
    const onAbort = () => {
      void dispose();
    };
    active.add(cancel);
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      signal.throwIfAborted();
      const addresses = (
        await assertResolvableEndpoint(url, {
          lookup: options.lookup,
          timeoutMs: options.timeoutMs,
          signal,
        })
      ).map(({ address, family }) => ({ address, family }));
      signal.throwIfAborted();
      // net/tls may ask for a single answer or an array (autoSelectFamily).
      const lookup: LookupFunction = (hostname, opts, callback) => {
        if (hostname.toLowerCase() !== url.hostname.toLowerCase()) {
          callback(new Error('Unexpected MCP socket hostname.'), '', 4);
        } else if (opts.all) {
          callback(
            null,
            addresses.map((entry) => ({ ...entry })),
          );
        } else {
          const requestedFamily = opts.family;
          const selected = addresses.find(
            (entry) => !requestedFamily || entry.family === requestedFamily,
          );
          if (!selected) callback(new Error('No validated address for socket family.'), '', 4);
          else callback(null, selected.address, selected.family);
        }
      };
      agent = new Agent({ connect: { lookup, timeout: requestTimeoutMs }, maxHeaderSize: 16_384 });
      const inherited =
        input instanceof Request
          ? {
              method: input.method,
              headers: input.headers,
              body: input.body,
              duplex: 'half' as const,
            }
          : {};
      const requestInit: RequestInit & { dispatcher: Agent; duplex?: 'half' } = {
        ...inherited,
        ...init,
        signal,
        dispatcher: agent,
        redirect: 'error',
        credentials: 'omit',
      };
      const response = await baseFetch(url.href, requestInit);
      const contentLength = Number(response.headers.get('content-length'));
      if (
        (Number.isFinite(contentLength) && contentLength > maxBytes) ||
        (response.status >= 300 && response.status < 400)
      ) {
        void response.body?.cancel().catch(() => {});
        throw new Error('MCP redirect or oversized response rejected.');
      }
      if (!response.body) {
        await dispose();
        return response;
      }
      const reader = response.body.getReader();
      let bytes = 0;
      const body = new ReadableStream<Uint8Array>({
        async pull(stream) {
          try {
            const chunk = await reader.read();
            signal.throwIfAborted();
            if (chunk.done) {
              stream.close();
              await dispose();
              return;
            }
            bytes += chunk.value.byteLength;
            if (bytes > maxBytes) throw new Error('MCP response exceeded the size budget.');
            stream.enqueue(chunk.value);
          } catch (error) {
            stream.error(error);
            void reader.cancel().catch(() => {});
            await dispose();
          }
        },
        async cancel(reason) {
          void reader.cancel(reason).catch(() => {});
          await cancel();
        },
      });
      return new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    } catch (error) {
      await dispose();
      throw error;
    }
  };
  return Object.assign(pinned as typeof fetch, {
    async close() {
      closed = true;
      await Promise.all([...active].map((cancel) => cancel()));
    },
  });
}

function positiveBudget(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : fallback;
}

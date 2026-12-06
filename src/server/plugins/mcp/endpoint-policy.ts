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
 * The check is syntactic. It cannot stop DNS rebinding on its own, so the
 * resolver-level check in `assertResolvableEndpoint` (used when a provider
 * supplies a hostname rather than a literal) is applied by the transport layer
 * when it is available.
 */
import { isIP } from 'node:net';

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
  | { ok: true; url: URL }
  | { ok: false; reason: EndpointRejectionReason; message: string };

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

/** RFC1918/loopback/link-local/CGNAT/multicast/unspecified ranges. */
function isBlockedIpv4(octets: number[]): boolean {
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10/8
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local + metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
  if (a === 192 && b === 168) return true; // 192.168/16
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a >= 224) return true; // multicast + reserved
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  return false;
}

function isBlockedIpv6(host: string): boolean {
  const normalized = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (normalized === '::' || normalized === '::1') return true;
  if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) {
    return true; // link-local fe80::/10
  }
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // ULA
  if (normalized.startsWith('ff')) return true; // multicast
  // IPv4-mapped: ::ffff:10.0.0.1
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(normalized);
  if (mapped) return isBlockedIpv4(mapped[1].split('.').map(Number));
  return false;
}

export function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (BLOCKED_EXACT_HOSTS.has(host)) return true;
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  const version = isIP(host);
  if (version === 4) return isBlockedIpv4(host.split('.').map(Number));
  if (version === 6) return isBlockedIpv6(host);
  return false;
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
    return { ok: false, reason: 'fragment_not_allowed', message: 'MCP endpoints must not carry a fragment.' };
  }
  if (isBlockedHostname(url.hostname)) {
    return {
      ok: false,
      reason: 'blocked_host',
      message: 'Endpoint resolves to a private, loopback or metadata address.',
    };
  }
  if (isIP(url.hostname) && options.allowIpLiterals !== true) {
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

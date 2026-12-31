/**
 * Cross-site request-forgery guard for JSON API routes.
 *
 * Guest workspace storage uses a signed owner cookie. Plugin credentials use
 * verified bearer auth; deployment/provider keys stay on the server. Requiring
 * a matching Origin prevents cross-site pages from spending server quota.
 *
 * - Origin must match the actual request, trusted reverse-proxy metadata, or
 *   an exact configured KAVORA_TRUSTED_ORIGINS entry.
 * - Missing Origin is rejected in production unless KAVORA_ALLOW_NO_ORIGIN is
 *   explicitly true for trusted non-browser API clients. Dev/test accepts it.
 * - The edge proxy MUST overwrite untrusted forwarded host/protocol headers.
 *   Application parsing cannot authenticate arbitrary client-supplied metadata.
 */

export const TRUSTED_ORIGINS_ENV_VAR = 'KAVORA_TRUSTED_ORIGINS';
/** When set to 'true' in production, allows requests with no Origin header
 *  (trusted non-browser clients). Unset in production rejects origin-less
 *  requests with 403. Ignored in development. */
export const ALLOW_NO_ORIGIN_ENV_VAR = 'KAVORA_ALLOW_NO_ORIGIN';

function parseOriginList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

/**
 * The request's own origin.
 *
 * `request.url` is NOT reliable behind a proxy: Vercel terminates TLS and
 * forwards the request with an internal origin (it was observed arriving as
 * `http://localhost:3000` in production), while the browser's `Origin` is the
 * public `https://<deployment>` origin. Comparing against `request.url` alone
 * rejected legitimate same-origin requests, so the forwarded/host headers are
 * consulted first and both the scheme and the host are matched.
 */
export function forwardedOrigins(request: Request): string[] {
  const origins = new Set<string>();
  try {
    origins.add(new URL(request.url).origin);
  } catch {
    /* Unparseable URL: fall through to the headers. */
  }
  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  const host = forwardedHost || request.headers.get('host')?.split(',')[0]?.trim();
  const forwardedProto = (
    request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() ||
    (request.url.startsWith('https:') ? 'https' : 'http')
  )
    .toLowerCase()
    .replace(/:$/, '');
  // Reject malformed metadata, never delete characters and reinterpret it as
  // a different host. Only a trusted edge proxy may supply these headers.
  if (
    host &&
    /^[A-Za-z0-9.:[\]-]+$/.test(host) &&
    !host.includes('..') &&
    (forwardedProto === 'https' || forwardedProto === 'http')
  ) {
    try {
      const parsed = new URL(`${forwardedProto}://${host}`);
      if (
        parsed.hostname &&
        !parsed.username &&
        !parsed.password &&
        parsed.pathname === '/' &&
        !parsed.search &&
        !parsed.hash
      ) {
        origins.add(parsed.origin);
        // Preserve support for TLS-terminating proxies reporting internal HTTP.
        origins.add(`https://${parsed.host}`);
        origins.add(`http://${parsed.host}`);
      }
    } catch {
      /* Invalid host/port: use only the actual request URL origin. */
    }
  }
  return [...origins];
}

export interface OriginCheckOptions {
  /** Environment source (tests). Defaults to `process.env`. */
  env?: Record<string, string | undefined>;
}

/** True when the request may proceed (same-origin or origin-less). */
export function isSameOriginRequest(request: Request, options: OriginCheckOptions = {}): boolean {
  const origin = request.headers.get('origin');
  if (!origin) {
    // No Origin header: non-browser clients and same-origin form posts send
    // none. In production, reject unless KAVORA_ALLOW_NO_ORIGIN is explicitly
    // 'true' (trusted non-browser clients only). Development always allows it
    // so local tools and tests keep working.
    if (process.env.NODE_ENV === 'production') {
      const env = options.env ?? process.env;
      return env[ALLOW_NO_ORIGIN_ENV_VAR] === 'true';
    }
    return true;
  }
  const env = options.env ?? process.env;
  const normalized = origin.trim().replace(/\/+$/, '');
  if (forwardedOrigins(request).includes(normalized)) return true;
  const trusted = parseOriginList(env[TRUSTED_ORIGINS_ENV_VAR]);
  return trusted.includes(normalized);
}

/**
 * True only when a caller explicitly named another origin. Browsers always send
 * `Origin` on cross-site POST/DELETE, so this still blocks cross-site pages from
 * spending server quota, while origin-less non-browser clients (which carry no
 * ambient cookies) are left to the route's own authentication and keep its typed
 * fail-closed responses.
 */
export function isCrossOriginBrowserRequest(
  request: Request,
  options: OriginCheckOptions = {},
): boolean {
  return request.headers.get('origin') !== null && !isSameOriginRequest(request, options);
}

/** Standard 403 for a cross-site attempt; reveals nothing about the server. */
export function crossOriginRejectionResponse(): Response {
  return Response.json(
    {
      error: {
        code: 'CROSS_ORIGIN_REJECTED',
        message: 'This request was rejected because it came from another site.',
      },
    },
    { status: 403, headers: { 'Cache-Control': 'no-store' } },
  );
}

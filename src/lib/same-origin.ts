/**
 * Cross-site request-forgery guard for JSON API routes.
 *
 * Kavora authenticates with a `SameSite=Lax` cookie and keeps provider keys in
 * the browser, so a cross-site request would arrive without credentials. That
 * makes the classic CSRF impact low, but nothing stopped a third-party page
 * from POSTing to the API and spending the deployment's server-side provider
 * quota. Browsers always send `Origin` on cross-origin POST/PATCH/DELETE, so a
 * mismatch is a definitive cross-site signal.
 *
 * Policy (deliberately non-strict on absence):
 * - No `Origin` header -> allowed. Non-browser clients, same-origin form posts
 *   from older browsers, and the server-to-server tests send none, and there is
 *   no credential to steal.
 * - `Origin` equals the request's own origin -> allowed.
 * - `Origin` equals an explicitly configured extra origin (`KAVORA_TRUSTED_ORIGINS`,
 *   comma-separated, exact match) -> allowed, for a custom domain that shares
 *   the deployment without sharing the request host.
 * - Anything else -> rejected, and the route answers 403.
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
  const forwardedProto =
    request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().replace(':', '') ||
    (request.url.startsWith('https:') ? 'https' : 'http');
  if (host) {
    const safeHost = host.replace(/[^A-Za-z0-9.:\-\[\]]/g, '');
    if (safeHost) {
      origins.add(`${forwardedProto}://${safeHost}`);
      // A proxy may report http while the public origin is https; both are the
      // same site, so accept either scheme for the same host.
      origins.add(`https://${safeHost}`);
      origins.add(`http://${safeHost}`);
    }
  }
  return [...origins];
}

export interface OriginCheckOptions {
  /** Environment source (tests). Defaults to `process.env`. */
  env?: Record<string, string | undefined>;
}

/** True when the request may proceed (same-origin or origin-less). */
export function isSameOriginRequest(
  request: Request,
  options: OriginCheckOptions = {},
): boolean {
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

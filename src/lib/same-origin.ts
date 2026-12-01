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

function parseOriginList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

/** The request's own origin, derived from the URL the platform handed us. */
function requestOrigin(request: Request): string | null {
  try {
    return new URL(request.url).origin;
  } catch {
    return null;
  }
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
  if (!origin) return true;
  const env = options.env ?? process.env;
  const own = requestOrigin(request);
  const normalized = origin.trim().replace(/\/+$/, '');
  if (own && normalized === own) return true;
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

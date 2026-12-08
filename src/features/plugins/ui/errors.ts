import { PluginApiError } from './api';

/**
 * Turn a connection failure into copy a user can act on.
 *
 * The server's messages are already safe and sanitized; this only appends a
 * concrete next step for the failure codes whose meaning is not obvious (for
 * example `PROVIDER_NOT_CONFIGURED` is a deployment problem, not a user one).
 * Never include tokens, cookies, or anything the caller passed in.
 */
const CODE_HINTS: Record<string, string> = {
  PROVIDER_NOT_CONFIGURED:
    'This deployment is missing the provider credentials. Ask a workspace administrator to configure them.',
  PROVIDER_NOT_IMPLEMENTED:
    'This provider is not available yet. It will appear here once it is configured.',
  AUTH_UNAVAILABLE:
    'Account verification is not configured on this deployment. Sign-in cannot be used yet.',
  UNAUTHENTICATED: 'Sign in with a verified account and try again.',
  ACCOUNT_MISMATCH: 'Sign in with the account that started this connection.',
  ENCRYPTION_UNAVAILABLE:
    'Secure credential storage is not configured. Connections cannot be saved until it is.',
  PERSISTENCE_UNAVAILABLE:
    'Secure connection storage is not reachable right now. Please try again shortly.',
  SERVER_PROVIDERS_DISABLED:
    'Provider connections are turned off for this workspace by an administrator.',
  RATE_LIMITED: 'Too many attempts. Wait a moment, then try again.',
  RATE_LIMIT_BACKEND_UNAVAILABLE:
    'Connection attempts are temporarily limited. Please try again shortly.',
  CONNECTION_REVOKED: 'This access token was rejected. Create a new token and try again.',
  IDENTITY_VERIFICATION_FAILED:
    'The provider could not confirm this token. Check that it is active and has the required permissions.',
  PROVIDER_UNAVAILABLE: 'The provider is not responding right now. Please try again shortly.',
  REFRESH_UNSUPPORTED: 'This connection cannot be refreshed. Reconnect it to continue.',
  OAUTH_STATE_EXPIRED: 'The authorization request expired. Start the connection again.',
};

/** Safe, actionable message for any connection failure. */
export function describePluginError(error: unknown, fallback: string): string {
  if (!error || typeof error !== 'object') return fallback;
  const message = 'message' in error && typeof error.message === 'string' ? error.message : '';
  const code = 'code' in error && typeof error.code === 'string' ? error.code : null;
  const hint = code ? CODE_HINTS[code] : undefined;

  const base = message.trim() || fallback;
  if (!hint) return base;
  // Avoid duplicating the hint when the server message already says it.
  return base.includes(hint) ? base : `${base} ${hint}`;
}

/** True when the failure means the browser has no usable verified session. */
export function isAuthFailure(error: unknown): boolean {
  if (error instanceof PluginApiError) return error.status === 401 || error.status === 403;
  if (!error || typeof error !== 'object') return false;
  const { status, code } = error as { status?: unknown; code?: unknown };
  return status === 401 || status === 403 || code === 'UNAUTHENTICATED';
}

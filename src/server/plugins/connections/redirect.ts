/**
 * Authoritative OAuth redirect URI resolution, exact callback URI validation,
 * and open-redirect-proof `returnTo` path sanitization.
 */

import { forwardedOrigins } from '@/lib/same-origin';
import { safeEqualString } from './crypto';
import { PluginConnectionError } from './errors';
import type { EnvSource, PluginProviderId } from './types';

export const OAUTH_BASE_URL_ENV = 'KAVORA_PLUGIN_OAUTH_BASE_URL';
export const CANONICAL_TOOLS_PATH = '/api/tools';
export const CALLBACK_ACTION = 'plugin.connection.callback';

const PROVIDER_REDIRECT_ENV_KEYS: Record<PluginProviderId, string> = {
  github: 'KAVORA_PLUGIN_GITHUB_REDIRECT_URI',
  supabase: 'KAVORA_PLUGIN_SUPABASE_REDIRECT_URI',
  vercel: 'KAVORA_PLUGIN_VERCEL_REDIRECT_URI',
  linear: 'KAVORA_PLUGIN_LINEAR_REDIRECT_URI',
  figma: 'KAVORA_PLUGIN_FIGMA_REDIRECT_URI',
};

/** Standard query parameters appended by OAuth 2.0 / OIDC providers on callback. */
const PROVIDER_CALLBACK_PARAMS = new Set([
  'code',
  'state',
  'error',
  'error_description',
  'error_uri',
  'iss',
  'scope',
  'setup_action',
  'installation_id',
  'session_state',
]);

const CALLBACK_OUTCOME_PARAMS = ['plugin_oauth', 'provider', 'connectionId', 'error'] as const;

function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

function validateRedirectUrlObject(parsed: URL, isProduction: boolean): void {
  if (parsed.username || parsed.password) {
    throw new PluginConnectionError(
      'INVALID_REDIRECT_URI',
      'OAuth redirect URI must not contain credentials.',
      { status: 400 },
    );
  }
  if (parsed.hash) {
    throw new PluginConnectionError(
      'INVALID_REDIRECT_URI',
      'OAuth redirect URI must not contain a URL fragment.',
      { status: 400 },
    );
  }
  if (parsed.protocol !== 'https:') {
    if (isProduction || parsed.protocol !== 'http:' || !isLoopbackHost(parsed.hostname)) {
      throw new PluginConnectionError(
        'INVALID_REDIRECT_URI',
        'OAuth redirect URI must use HTTPS (loopback HTTP is permitted only outside production).',
        { status: 400 },
      );
    }
  }
  if (parsed.pathname !== CANONICAL_TOOLS_PATH) {
    throw new PluginConnectionError(
      'INVALID_REDIRECT_URI',
      'OAuth redirect URI path must target /api/tools.',
      { status: 400 },
    );
  }
}

function parseConfiguredOrigin(raw: string | undefined, isProduction: boolean): string | null {
  const trimmed = typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : '';
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password || parsed.hash) return null;
    if (parsed.protocol === 'https:') return parsed.origin;
    if (!isProduction && parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname)) {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Resolve the single authoritative callback redirect URI for `provider`.
 * Never trusts client-supplied redirect URIs.
 */
export function resolveExpectedRedirectUri(
  provider: PluginProviderId,
  request: Request,
  env: EnvSource = process.env,
): string {
  const isProduction = env.NODE_ENV === 'production';
  const overrideRaw = env[PROVIDER_REDIRECT_ENV_KEYS[provider]]?.trim();
  if (overrideRaw) {
    let parsed: URL;
    try {
      parsed = new URL(overrideRaw);
    } catch {
      throw new PluginConnectionError(
        'INVALID_REDIRECT_URI',
        'Configured provider OAuth redirect URI is invalid.',
        { status: 503, provider },
      );
    }
    validateRedirectUrlObject(parsed, isProduction);
    return overrideRaw;
  }

  const configuredOrigin =
    parseConfiguredOrigin(env[OAUTH_BASE_URL_ENV], isProduction) ??
    parseConfiguredOrigin(env.NEXT_PUBLIC_SITE_URL, isProduction);

  if (configuredOrigin) {
    return `${configuredOrigin}${CANONICAL_TOOLS_PATH}?action=${CALLBACK_ACTION}&provider=${provider}`;
  }

  // Fallback to verified request origin (preferring https) when no explicit base URL is set.
  const candidates = forwardedOrigins(request);
  const preferred =
    candidates.find((origin) => {
      try {
        return new URL(origin).protocol === 'https:';
      } catch {
        return false;
      }
    }) ??
    (!isProduction
      ? candidates.find((origin) => {
          try {
            const parsed = new URL(origin);
            return parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname);
          } catch {
            return false;
          }
        })
      : undefined);

  if (!preferred) {
    throw new PluginConnectionError(
      'INVALID_REDIRECT_URI',
      'Unable to determine a secure HTTPS OAuth redirect URI. Configure KAVORA_PLUGIN_OAUTH_BASE_URL.',
      { status: 503, provider },
    );
  }

  return `${preferred}${CANONICAL_TOOLS_PATH}?action=${CALLBACK_ACTION}&provider=${provider}`;
}

/** Enforce byte-for-byte exact redirect URI equality when the client echoes one. */
export function validateClientRedirectUri(
  clientUri: string | undefined,
  expectedUri: string,
  provider?: PluginProviderId,
): void {
  if (clientUri === undefined) return;
  if (!safeEqualString(clientUri, expectedUri)) {
    throw new PluginConnectionError(
      'INVALID_REDIRECT_URI',
      'Requested redirectUri does not match the registered server callback URI.',
      { status: 400, provider },
    );
  }
}

/**
 * Reconstruct the base callback URI received by `GET /api/tools`, accounting
 * for reverse-proxy forwarded host/proto headers and stripping only the
 * standard query parameters appended by OAuth providers.
 */
export function reconstructCallbackUriCandidates(request: Request): string[] {
  let reqUrl: URL;
  try {
    reqUrl = new URL(request.url);
  } catch {
    return [];
  }

  const keptParams = new URLSearchParams();
  for (const [key, value] of reqUrl.searchParams.entries()) {
    if (!PROVIDER_CALLBACK_PARAMS.has(key)) {
      keptParams.append(key, value);
    }
  }
  const query = keptParams.toString();
  const suffix = `${reqUrl.pathname}${query ? `?${query}` : ''}`;

  const origins = forwardedOrigins(request);
  const results = new Set<string>();
  for (const origin of origins) {
    results.add(`${origin}${suffix}`);
  }
  results.add(`${reqUrl.origin}${suffix}`);
  return [...results];
}

export function verifyCallbackMatchesStoredRedirectUri(
  request: Request,
  expectedRedirectUri: string,
  provider: PluginProviderId,
): void {
  const candidates = reconstructCallbackUriCandidates(request);
  const matched = candidates.some((candidate) => safeEqualString(candidate, expectedRedirectUri));
  if (!matched) {
    throw new PluginConnectionError(
      'INVALID_REDIRECT_URI',
      'OAuth callback URL does not match the authorization request redirect URI.',
      { status: 400, provider },
    );
  }
}

/**
 * Strictly validate an optional post-callback `returnTo` path.
 * Only relative same-origin paths beginning with a single `/` are permitted.
 * Blocks absolute URLs, protocol-relative URLs (`//evil.com`), backslashes
 * (`/\evil.com`), control chars / CRLF injection, encoded CRLF (`%0d`/`%0a`),
 * and `javascript:`/`data:` schemes.
 */
export function validateReturnToPath(raw: string | undefined): string {
  if (raw === undefined) return '/';
  if (typeof raw !== 'string') {
    throw new PluginConnectionError(
      'INVALID_REDIRECT_URI',
      'returnTo must be a relative path starting with "/".',
      { status: 400 },
    );
  }
  if (raw.length === 0 || raw.length > 256) {
    throw new PluginConnectionError(
      'INVALID_REDIRECT_URI',
      'returnTo must be between 1 and 256 characters.',
      { status: 400 },
    );
  }
  if (
    !raw.startsWith('/') ||
    raw.startsWith('//') ||
    raw.includes('\\') ||
    /[\u0000-\u001f\u007f]/.test(raw) ||
    /%0[ad]/i.test(raw)
  ) {
    throw new PluginConnectionError(
      'INVALID_REDIRECT_URI',
      'returnTo must be a safe same-origin relative path.',
      { status: 400 },
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(raw, 'https://kavora.invalid');
  } catch {
    throw new PluginConnectionError(
      'INVALID_REDIRECT_URI',
      'returnTo could not be parsed as a relative path.',
      { status: 400 },
    );
  }

  if (parsed.origin !== 'https://kavora.invalid' || !parsed.pathname.startsWith('/')) {
    throw new PluginConnectionError(
      'INVALID_REDIRECT_URI',
      'returnTo must remain on the same origin.',
      { status: 400 },
    );
  }
  if (parsed.pathname.startsWith('//') || parsed.username || parsed.password) {
    throw new PluginConnectionError(
      'INVALID_REDIRECT_URI',
      'returnTo must be a safe same-origin relative path.',
      { status: 400 },
    );
  }

  return `${parsed.pathname}${parsed.search}`;
}

/** Append safe, credential-free OAuth callback outcome parameters to `returnTo`. */
export function buildCallbackRedirectLocation(
  returnTo: string,
  outcome:
    | { status: 'connected'; provider: PluginProviderId; connectionId: string }
    | { status: 'error'; error: string; provider?: PluginProviderId },
): string {
  const safePath = (() => {
    try {
      return validateReturnToPath(returnTo);
    } catch {
      return '/';
    }
  })();

  const parsed = new URL(safePath, 'https://kavora.invalid');
  for (const key of CALLBACK_OUTCOME_PARAMS) {
    parsed.searchParams.delete(key);
  }

  if (outcome.status === 'connected') {
    parsed.searchParams.set('plugin_oauth', 'connected');
    parsed.searchParams.set('provider', outcome.provider);
    parsed.searchParams.set('connectionId', outcome.connectionId);
  } else {
    parsed.searchParams.set('plugin_oauth', 'error');
    if (outcome.provider) {
      parsed.searchParams.set('provider', outcome.provider);
    }
    parsed.searchParams.set('error', outcome.error);
  }

  return `${parsed.pathname}${parsed.search}`;
}

export function getProviderRedirectEnvKey(provider: PluginProviderId): string {
  return PROVIDER_REDIRECT_ENV_KEYS[provider];
}

/**
 * Hardened server-side HTTP utilities for OAuth 2.0 provider adapters.
 *
 * Security invariants:
 * - Hardcoded HTTPS host allowlist (blocks SSRF / accidental HTTP downgrade).
 * - `redirect: 'error'` so Authorization headers and tokens never follow redirects.
 * - `cache: 'no-store'` on every request.
 * - Bounded 10 s timeout combined with caller `AbortSignal`.
 * - Bounded 256 KB response body read before JSON parsing.
 * - Static, credential-free error mapping — raw upstream bodies, headers,
 *   client secrets, and tokens NEVER appear in thrown errors.
 */

import { isAbortError, PluginConnectionError } from '../connections/errors';
import type { PluginProviderId } from '../connections/types';

export const PROVIDER_HTTP_TIMEOUT_MS = 10_000;
const MAX_PROVIDER_RESPONSE_BYTES = 256_000;

const ALLOWED_PROVIDER_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'api.supabase.com',
  'vercel.com',
  'api.vercel.com',
  'linear.app',
  'api.linear.app',
  'www.figma.com',
  'api.figma.com',
]);

export function assertAllowedProviderUrl(url: string, provider: PluginProviderId): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new PluginConnectionError('INTERNAL_ERROR', 'Invalid provider endpoint URL.', {
      status: 500,
      provider,
    });
  }
  if (parsed.protocol !== 'https:' || !ALLOWED_PROVIDER_HOSTS.has(parsed.hostname)) {
    throw new PluginConnectionError('INTERNAL_ERROR', 'Disallowed provider endpoint host.', {
      status: 500,
      provider,
    });
  }
  return parsed;
}

export function buildBasicAuthHeader(
  clientId: string,
  clientSecret: string,
  provider: PluginProviderId,
): string {
  if (
    !clientId ||
    !clientSecret ||
    clientId.includes(':') ||
    /[\r\n]/.test(clientId) ||
    /[\r\n]/.test(clientSecret)
  ) {
    throw new PluginConnectionError(
      'PROVIDER_NOT_CONFIGURED',
      `OAuth client credentials for ${provider} are invalid or incomplete.`,
      { status: 503, provider },
    );
  }
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`, 'utf8').toString('base64')}`;
}

export function requireClientCredentials(
  provider: PluginProviderId,
  clientId: string | undefined,
  clientSecret: string | undefined,
): { clientId: string; clientSecret: string } {
  const id = typeof clientId === 'string' ? clientId.trim() : '';
  const secret = typeof clientSecret === 'string' ? clientSecret.trim() : '';
  if (!id || !secret) {
    throw new PluginConnectionError(
      'PROVIDER_NOT_CONFIGURED',
      `OAuth credentials for ${provider} are not configured on this deployment.`,
      { status: 503, provider },
    );
  }
  return { clientId: id, clientSecret: secret };
}

function buildSignal(parent?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(PROVIDER_HTTP_TIMEOUT_MS);
  return parent ? AbortSignal.any([parent, timeout]) : timeout;
}

async function readBoundedText(response: Response, provider: PluginProviderId): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_PROVIDER_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new PluginConnectionError(
          'PROVIDER_UNAVAILABLE',
          'Upstream OAuth provider returned an unexpectedly large response.',
          { status: 502, provider },
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const decoder = new TextDecoder();
  return chunks.map((chunk) => decoder.decode(chunk, { stream: true })).join('') + decoder.decode();
}

export interface ProviderFetchResult {
  status: number;
  ok: boolean;
  json: unknown;
}

export async function providerFetchJson(params: {
  provider: PluginProviderId;
  url: string;
  method?: 'GET' | 'POST' | 'DELETE';
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  allowEmptyBody?: boolean;
}): Promise<ProviderFetchResult> {
  assertAllowedProviderUrl(params.url, params.provider);
  const fetchFn = params.fetchImpl ?? globalThis.fetch;

  let response: Response;
  try {
    response = await fetchFn(params.url, {
      method: params.method ?? 'GET',
      headers: {
        'User-Agent': 'Kavora-Plugin-Connections/1.0',
        ...params.headers,
      },
      ...(params.body !== undefined ? { body: params.body } : {}),
      cache: 'no-store',
      redirect: 'error',
      signal: buildSignal(params.signal),
    });
  } catch (error) {
    if (params.signal?.aborted) {
      throw new PluginConnectionError('REQUEST_ABORTED', 'Request was cancelled.', {
        status: 499,
        provider: params.provider,
      });
    }
    if (isAbortError(error)) {
      throw new PluginConnectionError(
        'PROVIDER_UNAVAILABLE',
        'Upstream OAuth provider request timed out.',
        { status: 502, provider: params.provider },
      );
    }
    throw new PluginConnectionError(
      'PROVIDER_UNAVAILABLE',
      'Unable to reach the upstream OAuth provider.',
      { status: 502, provider: params.provider },
    );
  }

  const rawText = await readBoundedText(response, params.provider);
  if (!rawText.trim()) {
    if (params.allowEmptyBody || response.status === 204 || !response.ok) {
      return { status: response.status, ok: response.ok, json: null };
    }
    throw new PluginConnectionError(
      'PROVIDER_UNAVAILABLE',
      'Upstream OAuth provider returned an empty response.',
      { status: 502, provider: params.provider },
    );
  }

  try {
    return { status: response.status, ok: response.ok, json: JSON.parse(rawText) };
  } catch {
    if (!response.ok || params.allowEmptyBody) {
      return { status: response.status, ok: response.ok, json: null };
    }
    throw new PluginConnectionError(
      'PROVIDER_UNAVAILABLE',
      'Upstream OAuth provider returned a malformed JSON response.',
      { status: 502, provider: params.provider },
    );
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function extractOAuthErrorToken(json: unknown): string | null {
  if (!isRecord(json)) return null;
  const err = json.error;
  if (typeof err === 'string' && err.trim().length > 0) {
    return err.trim().toLowerCase();
  }
  return null;
}

/** Map OAuth token exchange failure strictly to static, safe errors. */
export function throwForTokenExchangeFailure(
  provider: PluginProviderId,
  status: number,
  oauthError: string | null,
): never {
  if (status === 429) {
    throw new PluginConnectionError(
      'PROVIDER_RATE_LIMITED',
      'The upstream provider rate-limited the authorization request. Please try again shortly.',
      { status: 502, provider },
    );
  }
  if (oauthError === 'access_denied') {
    throw new PluginConnectionError(
      'PROVIDER_AUTH_DENIED',
      'Authorization was denied by the provider or account.',
      { status: 400, provider },
    );
  }
  if (oauthError === 'invalid_scope') {
    throw new PluginConnectionError(
      'INVALID_SCOPE',
      'Requested scopes are not permitted for this provider application.',
      { status: 400, provider },
    );
  }
  if (
    oauthError === 'bad_verification_code' ||
    oauthError === 'invalid_grant' ||
    oauthError === 'expired_token' ||
    status === 400
  ) {
    throw new PluginConnectionError(
      'PROVIDER_CODE_EXPIRED',
      'The authorization code was rejected or has expired. Please start the connection flow again.',
      { status: 400, provider },
    );
  }
  if (oauthError === 'invalid_client' || oauthError === 'incorrect_client_credentials' || status === 401) {
    throw new PluginConnectionError(
      'PROVIDER_NOT_CONFIGURED',
      'The provider rejected this deployment OAuth client configuration.',
      { status: 502, provider },
    );
  }
  throw new PluginConnectionError(
    'PROVIDER_UNAVAILABLE',
    'Token exchange with the upstream provider failed.',
    { status: 502, provider },
  );
}

/** Map OAuth refresh_token grant failure strictly to static, safe errors. */
export function throwForTokenRefreshFailure(
  provider: PluginProviderId,
  status: number,
  oauthError: string | null,
): never {
  if (status === 429) {
    throw new PluginConnectionError(
      'PROVIDER_RATE_LIMITED',
      'The upstream provider rate-limited token refresh. Please retry shortly.',
      { status: 502, provider },
    );
  }
  if (
    oauthError === 'invalid_grant' ||
    oauthError === 'bad_refresh_token' ||
    oauthError === 'unauthorized_client' ||
    oauthError === 'access_denied' ||
    status === 400 ||
    status === 401 ||
    status === 403
  ) {
    throw new PluginConnectionError(
      'RECONNECTION_REQUIRED',
      'Your provider authorization expired or was revoked. Please reconnect the account.',
      { status: 401, provider, requiresReauth: true },
    );
  }
  throw new PluginConnectionError(
    'PROVIDER_UNAVAILABLE',
    'Token refresh with the upstream provider failed.',
    { status: 502, provider },
  );
}

/** Parse space-separated, comma-separated, or string-array OAuth scope values. */
export function parseScopeList(raw: unknown): string[] {
  const tokens: string[] = [];
  if (typeof raw === 'string') {
    for (const part of raw.split(/[\s,]+/)) {
      const trimmed = part.trim();
      if (trimmed) tokens.push(trimmed);
    }
  } else if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') {
        const trimmed = item.trim();
        if (trimmed) tokens.push(trimmed);
      }
    }
  }
  return [...new Set(tokens)];
}

export function parsePositiveIntSeconds(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.floor(value);
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const num = Number(value.trim());
    return Number.isSafeInteger(num) && num > 0 ? num : null;
  }
  return null;
}

export function assertPositiveTokenString(
  value: unknown,
  provider: PluginProviderId,
  label: string,
): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 8192) {
    throw new PluginConnectionError(
      'PROVIDER_UNAVAILABLE',
      `Upstream provider response omitted a valid ${label}.`,
      { status: 502, provider },
    );
  }
  return value.trim();
}

export function truncateSafeLabel(value: unknown, maxLen = 255): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

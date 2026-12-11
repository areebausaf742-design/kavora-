/**
 * Verified account identity enforcement for third-party plugin connections.
 *
 * Kavora has two identity mechanisms:
 *   1. `src/server/identity/owner.ts` (`kavora_owner` signed guest cookie) —
 *      anonymous workspace ownership only (falls back to a static dev ID in dev).
 *   2. `src/server/supabase/user.ts` (`getAuthedUser`) — verifies a Supabase Auth
 *      JWT against `GET /auth/v1/user` using `SUPABASE_SERVICE_ROLE_KEY`.
 *
 * Persistent third-party OAuth connections MUST NEVER be bound to an anonymous
 * guest cookie. When Supabase Auth verification is unconfigured, fail closed
 * with `503 AUTH_UNAVAILABLE`. When configured but the caller has no valid
 * verified Bearer token (including guests with `kavora_owner`), fail closed
 * with `401 UNAUTHENTICATED`.
 */

import { getAuthedUser } from '@/server/supabase/user';
import { resolveSecureSupabaseUrl } from '@/server/supabase/url-policy';
import { PluginConnectionError } from './errors';
import type { EnvSource } from './types';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface VerifiedPluginUser {
  id: string;
  email: string | null;
}

export function isVerifiedAuthConfigured(env: EnvSource = process.env): boolean {
  // HTTPS is required in production (loopback HTTP only in dev/test) so the
  // service-role key and user bearer token are never sent over plain HTTP.
  const url = resolveSecureSupabaseUrl(env);
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim() || '';
  return url !== null && serviceRoleKey.length > 0;
}

export function assertVerifiedUserUuid(userId: string): string {
  const trimmed = typeof userId === 'string' ? userId.trim() : '';
  if (!UUID_RE.test(trimmed)) {
    throw new PluginConnectionError(
      'UNAUTHENTICATED',
      'A verified account identity is required to access plugin connections.',
      { status: 401 },
    );
  }
  return trimmed.toLowerCase();
}

export function hasBearerAuthorization(request: Request): boolean {
  const header = request.headers.get('authorization') ?? '';
  return header.startsWith('Bearer ') && header.slice('Bearer '.length).trim().length > 0;
}

export async function requireVerifiedPluginUser(
  request: Request,
  options: { env?: EnvSource } = {},
): Promise<VerifiedPluginUser> {
  const env = options.env ?? process.env;
  if (!isVerifiedAuthConfigured(env)) {
    throw new PluginConnectionError(
      'AUTH_UNAVAILABLE',
      'Plugin connections are unavailable until account authentication is configured.',
      { status: 503 },
    );
  }

  const user = await getAuthedUser(request);
  if (!user || !UUID_RE.test(user.id)) {
    throw new PluginConnectionError(
      'UNAUTHENTICATED',
      'A verified account is required to manage plugin connections. Anonymous guest sessions cannot store third-party credentials.',
      { status: 401 },
    );
  }

  return {
    id: user.id.toLowerCase(),
    email: user.email,
  };
}

/**
 * Used exclusively on OAuth callbacks when an `Authorization: Bearer ...`
 * header is ALSO provided alongside the `HttpOnly` browser binding cookie:
 * returns the verified user, or throws `UNAUTHENTICATED` if a Bearer header was
 * explicitly supplied but failed verification.
 */
export async function getOptionalVerifiedPluginUser(
  request: Request,
  options: { env?: EnvSource } = {},
): Promise<VerifiedPluginUser | null> {
  if (!hasBearerAuthorization(request)) return null;
  return requireVerifiedPluginUser(request, options);
}

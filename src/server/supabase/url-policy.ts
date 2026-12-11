/**
 * Supabase URL transport policy.
 *
 * Server code sends the service-role key (and user bearer tokens) to the
 * configured Supabase URL. Allowing plain HTTP in production would expose
 * those credentials in transit. This module is the single choke point for
 * that decision so every server adapter agrees:
 *
 * - `https:` is always accepted.
 * - `http:` is accepted ONLY outside production AND only for loopback hosts
 *   (`localhost`, `127.0.0.1`, `[::1]`), which covers local Supabase stacks
 *   and test harnesses without opening a credential leak on a public host.
 * - Anything else (including `http:` in production, `http:` to a non-loopback
 *   host, or non-HTTP schemes) is treated as unconfigured: callers fail
 *   closed instead of sending secrets over an insecure transport.
 */

export type SupabaseEnvSource = Record<string, string | undefined>;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

function isNonProductionEnv(env: SupabaseEnvSource): boolean {
  const nodeEnv = env.NODE_ENV?.trim().toLowerCase();
  // Unknown/unset environments and deployed previews fail closed too.
  const deployment = env.VERCEL_ENV?.trim().toLowerCase();
  return (
    (nodeEnv === 'development' || nodeEnv === 'test') &&
    deployment !== 'production' &&
    deployment !== 'preview'
  );
}

/**
 * True when `rawUrl` is a Supabase base URL this process may send
 * service-role credentials to. Never logs or echoes the URL.
 */
export function isSecureSupabaseUrl(rawUrl: string, env: SupabaseEnvSource = process.env): boolean {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
  if (parsed.protocol === 'https:') return true;
  if (parsed.protocol === 'http:') {
    return isNonProductionEnv(env) && isLoopbackHostname(parsed.hostname);
  }
  return false;
}

/**
 * Resolve the configured Supabase base URL, or `null` when it is missing,
 * unparseable, or insecure. Prefers `NEXT_PUBLIC_SUPABASE_URL`, falling back
 * to `SUPABASE_URL`, matching every existing server adapter.
 */
export function resolveSecureSupabaseUrl(env: SupabaseEnvSource = process.env): string | null {
  const url = (env.NEXT_PUBLIC_SUPABASE_URL?.trim() || env.SUPABASE_URL?.trim() || '').replace(
    /\/+$/,
    '',
  );
  if (!url) return null;
  return isSecureSupabaseUrl(url, env) ? url : null;
}

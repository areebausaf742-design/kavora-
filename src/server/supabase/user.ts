/**
 * Resolve the signed-in Supabase Auth user for a request.
 *
 * The client sends its Supabase access token as `Authorization: Bearer …`.
 * The token is verified against Supabase Auth (`GET /auth/v1/user`); guests
 * (no token, invalid token, or unconfigured backend) resolve to null.
 */

export interface AuthedUser {
  id: string;
  email: string | null;
  userMetadata: Record<string, unknown>;
}

function supabaseConfig(): { url: string; key: string } | null {
  const url = (
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || process.env.SUPABASE_URL?.trim() || ''
  ).replace(/\/+$/, '');
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
    '';
  return url && key ? { url, key } : null;
}

export async function getAuthedUser(request: Request): Promise<AuthedUser | null> {
  const header = request.headers.get('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
  if (!token) return null;
  const config = supabaseConfig();
  if (!config) return null;
  try {
    const response = await fetch(`${config.url}/auth/v1/user`, {
      headers: { apikey: config.key, Authorization: `Bearer ${token}` },
    });
    if (!response.ok) return null;
    const user = (await response.json()) as {
      id?: unknown;
      email?: unknown;
      user_metadata?: unknown;
    };
    if (typeof user.id !== 'string' || user.id.length === 0) return null;
    const metadata =
      user.user_metadata && typeof user.user_metadata === 'object' && !Array.isArray(user.user_metadata)
        ? (user.user_metadata as Record<string, unknown>)
        : {};
    return {
      id: user.id,
      email: typeof user.email === 'string' ? user.email : null,
      userMetadata: metadata,
    };
  } catch {
    return null;
  }
}

import { z } from 'zod';
import { getOwner, claimGuestData } from '@/server/settings/owner';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

const verifySchema = z.strictObject({
  email: z.string().email().max(254),
  token: z.string().min(6).max(20),
});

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

/**
 * POST /api/auth/verify — verify an email OTP, create the session, and
 * claim any guest data (settings, memories, conversations, today's usage).
 */
export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    const text = await request.text();
    body = text.trim() ? (JSON.parse(text) as unknown) : null;
  } catch {
    return Response.json(
      { error: { code: 'VALIDATION_ERROR', message: 'Request body must contain valid JSON.' } },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const parsed = verifySchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: { code: 'VALIDATION_ERROR', message: 'A valid email and code are required.' } },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const email = parsed.data.email.trim().toLowerCase();
  const token = parsed.data.token.trim();

  const config = supabaseConfig();
  if (!config) {
    return Response.json(
      { error: { code: 'STORAGE_UNAVAILABLE', message: 'Email sign-in is not configured.' } },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  let session: {
    access_token?: unknown;
    refresh_token?: unknown;
    user?: { id?: unknown; email?: unknown; user_metadata?: unknown };
  };
  try {
    const response = await fetch(`${config.url}/auth/v1/verify`, {
      method: 'POST',
      headers: {
        apikey: config.key,
        Authorization: `Bearer ${config.key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email, token, type: 'email' }),
      cache: 'no-store',
    });
    if (!response.ok) {
      return Response.json(
        { error: { code: 'INVALID_CODE', message: 'That sign-in code is invalid or expired.' } },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }
    session = (await response.json()) as typeof session;
  } catch {
    return Response.json(
      { error: { code: 'AUTH_UNAVAILABLE', message: 'Could not verify the sign-in code.' } },
      { status: 502, headers: NO_STORE_HEADERS },
    );
  }

  const userId = typeof session.user?.id === 'string' ? session.user.id : '';
  if (!userId) {
    return Response.json(
      { error: { code: 'AUTH_UNAVAILABLE', message: 'Could not verify the sign-in code.' } },
      { status: 502, headers: NO_STORE_HEADERS },
    );
  }

  // Claim guest data before returning the session (best effort).
  try {
    const owner = await getOwner(request);
    if (owner.kind === 'guest') {
      await claimGuestData(owner.id, userId);
    }
  } catch {
    // Claim failures must not block sign-in.
  }

  const userMetadata =
    session.user?.user_metadata && typeof session.user.user_metadata === 'object'
      ? (session.user.user_metadata as Record<string, unknown>)
      : {};
  const displayName =
    (typeof userMetadata.display_name === 'string' && userMetadata.display_name.trim()) ||
    (typeof userMetadata.full_name === 'string' && userMetadata.full_name.trim()) ||
    (typeof userMetadata.name === 'string' && userMetadata.name.trim()) ||
    (typeof session.user?.email === 'string' ? session.user.email.split('@')[0] : '') ||
    'Guest session';

  return Response.json(
    {
      session: {
        access_token: typeof session.access_token === 'string' ? session.access_token : null,
        refresh_token: typeof session.refresh_token === 'string' ? session.refresh_token : null,
      },
      user: {
        id: userId,
        email: typeof session.user?.email === 'string' ? session.user.email : email,
        displayName,
      },
    },
    { headers: NO_STORE_HEADERS },
  );
}

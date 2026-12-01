import { getOwner, withGuestCookie } from '@/server/settings/owner';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

function displayNameFor(user: { email: string | null; userMetadata: Record<string, unknown> }): string {
  const metadata = user.userMetadata;
  const candidate =
    (typeof metadata.display_name === 'string' && metadata.display_name.trim()) ||
    (typeof metadata.full_name === 'string' && metadata.full_name.trim()) ||
    (typeof metadata.name === 'string' && metadata.name.trim()) ||
    '';
  if (candidate) return candidate;
  if (user.email) return user.email.split('@')[0] || user.email;
  return 'Guest session';
}

function initialsFor(displayName: string): string {
  const words = displayName.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0] ?? ''}${words[1][0] ?? ''}`.toUpperCase();
  }
  if (words.length === 1) {
    return words[0].slice(0, 2).toUpperCase();
  }
  return 'GU';
}

/** GET /api/me — the current owner's profile. */
export async function GET(request: Request): Promise<Response> {
  let owner;
  try {
    owner = await getOwner(request);
  } catch {
    return Response.json(
      { error: { code: 'STORAGE_UNAVAILABLE', message: 'Profile could not be loaded.' } },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  if (owner.kind === 'guest' || !owner.user) {
    return withGuestCookie(
      Response.json(
        {
          kind: 'guest',
          id: owner.id,
          displayName: 'Guest session',
          initials: 'GU',
          email: null,
        },
        { headers: NO_STORE_HEADERS },
      ),
      owner,
    );
  }

  const displayName = displayNameFor(owner.user);
  return withGuestCookie(
    Response.json(
      {
        kind: 'user',
        id: owner.id,
        displayName,
        initials: initialsFor(displayName),
        email: owner.user.email,
      },
      { headers: NO_STORE_HEADERS },
    ),
    owner,
  );
}

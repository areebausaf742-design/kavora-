import { getOwner, withGuestCookie } from '@/server/settings/owner';
import { readUsage } from '@/server/settings/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const USAGE_LIMIT = 40;

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

export function nextUtcMidnight(now = new Date()): string {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  return next.toISOString();
}

/** GET /api/usage — today's user-message count for the owner. */
export async function GET(request: Request): Promise<Response> {
  let owner;
  try {
    owner = await getOwner(request);
  } catch {
    return Response.json(
      { error: { code: 'STORAGE_UNAVAILABLE', message: 'Usage could not be loaded.' } },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  let count = 0;
  try {
    count = await readUsage(owner.id, day);
  } catch {
    return withGuestCookie(
      Response.json(
        { error: { code: 'STORAGE_UNAVAILABLE', message: 'Usage could not be loaded.' } },
        { status: 503, headers: NO_STORE_HEADERS },
      ),
      owner,
    );
  }

  return withGuestCookie(
    Response.json(
      { count, limit: USAGE_LIMIT, resetsAt: nextUtcMidnight(now) },
      { headers: NO_STORE_HEADERS },
    ),
    owner,
  );
}

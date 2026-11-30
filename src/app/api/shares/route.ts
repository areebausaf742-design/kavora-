import { z } from 'zod';
import { getOwner, withGuestCookie } from '@/server/settings/owner';
import { createShare, listShares } from '@/server/settings/store';
import { getDatabaseForRequest } from '@/server/db/repository';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

const createShareSchema = z.strictObject({
  conversationId: z.string().min(1).max(200),
  title: z.string().max(200).optional(),
});

function shareUrl(token: string): string {
  return `/api/shares/${token}`;
}

/** GET /api/shares — list the owner's shares. */
export async function GET(request: Request): Promise<Response> {
  let owner;
  try {
    owner = await getOwner(request);
  } catch {
    return Response.json(
      { error: { code: 'STORAGE_UNAVAILABLE', message: 'Shares could not be loaded.' } },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  let shares;
  try {
    shares = await listShares(owner.id);
  } catch {
    return withGuestCookie(
      Response.json(
        { error: { code: 'STORAGE_UNAVAILABLE', message: 'Shares could not be loaded.' } },
        { status: 503, headers: NO_STORE_HEADERS },
      ),
      owner,
    );
  }

  return withGuestCookie(
    Response.json(
      {
        shares: shares.map((s) => ({
          id: s.id,
          conversationId: s.conversationId,
          title: s.title,
          url: shareUrl(s.token),
          createdAt: s.createdAt,
          revokedAt: s.revokedAt,
        })),
      },
      { headers: NO_STORE_HEADERS },
    ),
    owner,
  );
}

/** POST /api/shares — create a share link for one of the owner's conversations. */
export async function POST(request: Request): Promise<Response> {
  let owner;
  try {
    owner = await getOwner(request);
  } catch {
    return Response.json(
      { error: { code: 'STORAGE_UNAVAILABLE', message: 'Share could not be created.' } },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  let body: unknown;
  try {
    const text = await request.text();
    body = text.trim() ? (JSON.parse(text) as unknown) : null;
  } catch {
    return withGuestCookie(
      Response.json(
        { error: { code: 'VALIDATION_ERROR', message: 'Request body must contain valid JSON.' } },
        { status: 400, headers: NO_STORE_HEADERS },
      ),
      owner,
    );
  }

  const parsed = createShareSchema.safeParse(body);
  if (!parsed.success) {
    return withGuestCookie(
      Response.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid share payload.',
            details: parsed.error.issues.map((issue) => ({
              path: issue.path.join('.'),
              code: issue.code,
              message: issue.message,
            })),
          },
        },
        { status: 400, headers: NO_STORE_HEADERS },
      ),
      owner,
    );
  }

  const conversationId = parsed.data.conversationId.trim();
  let title = parsed.data.title?.trim() || null;

  // Owner-check: the conversation must belong to this owner.
  try {
    const database = await getDatabaseForRequest(owner.id);
    const detail = database.getThreadDetail(owner.id, conversationId);
    if (!title) title = detail.thread.title ?? null;
  } catch {
    return withGuestCookie(
      Response.json(
        { error: { code: 'NOT_FOUND', message: 'Conversation not found.' } },
        { status: 404, headers: NO_STORE_HEADERS },
      ),
      owner,
    );
  }

  let share;
  try {
    share = await createShare(owner.id, conversationId, title);
  } catch {
    return withGuestCookie(
      Response.json(
        { error: { code: 'STORAGE_UNAVAILABLE', message: 'Share could not be created.' } },
        { status: 503, headers: NO_STORE_HEADERS },
      ),
      owner,
    );
  }

  return withGuestCookie(
    Response.json(
      { id: share.id, url: shareUrl(share.token) },
      { status: 201, headers: NO_STORE_HEADERS },
    ),
    owner,
  );
}

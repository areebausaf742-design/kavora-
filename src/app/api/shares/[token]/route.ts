import { getOwner, withGuestCookie } from '@/server/settings/owner';
import { getShareByToken, revokeShare } from '@/server/settings/store';
import { getDatabaseForRequest } from '@/server/db/repository';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

/**
 * GET /api/shares/:token — public read-only view of a shared conversation.
 * No auth required; revoked or unknown tokens return 404.
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ token: string }> },
): Promise<Response> {
  const { token } = await context.params;
  if (!token || !token.trim()) {
    return Response.json(
      { error: { code: 'NOT_FOUND', message: 'Shared conversation not found.' } },
      { status: 404, headers: NO_STORE_HEADERS },
    );
  }

  let share;
  try {
    share = await getShareByToken(token.trim());
  } catch {
    return Response.json(
      { error: { code: 'STORAGE_UNAVAILABLE', message: 'Shared conversation could not be loaded.' } },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  if (!share || share.revokedAt) {
    return Response.json(
      { error: { code: 'NOT_FOUND', message: 'Shared conversation not found.' } },
      { status: 404, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const database = await getDatabaseForRequest(share.ownerId);
    const detail = database.getThreadDetail(share.ownerId, share.conversationId);
    return Response.json(
      {
        title: share.title ?? detail.thread.title,
        thread: detail.thread,
        messages: detail.messages,
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch {
    return Response.json(
      { error: { code: 'NOT_FOUND', message: 'Shared conversation not found.' } },
      { status: 404, headers: NO_STORE_HEADERS },
    );
  }
}

/** DELETE /api/shares/:token — revoke one of the owner's shares. */
export async function DELETE(
  request: Request,
  context: { params: Promise<{ token: string }> },
): Promise<Response> {
  let owner;
  try {
    owner = await getOwner(request);
  } catch {
    return Response.json(
      { error: { code: 'STORAGE_UNAVAILABLE', message: 'Share could not be revoked.' } },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const { token } = await context.params;
  if (!token || !token.trim()) {
    return withGuestCookie(
      Response.json(
        { error: { code: 'NOT_FOUND', message: 'Share not found.' } },
        { status: 404, headers: NO_STORE_HEADERS },
      ),
      owner,
    );
  }

  let share;
  try {
    share = await getShareByToken(token.trim());
  } catch {
    return withGuestCookie(
      Response.json(
        { error: { code: 'STORAGE_UNAVAILABLE', message: 'Share could not be revoked.' } },
        { status: 503, headers: NO_STORE_HEADERS },
      ),
      owner,
    );
  }

  if (!share || share.ownerId !== owner.id) {
    return withGuestCookie(
      Response.json(
        { error: { code: 'NOT_FOUND', message: 'Share not found.' } },
        { status: 404, headers: NO_STORE_HEADERS },
      ),
      owner,
    );
  }

  const revoked = await revokeShare(owner.id, share.id);
  if (!revoked) {
    return withGuestCookie(
      Response.json(
        { error: { code: 'NOT_FOUND', message: 'Share not found.' } },
        { status: 404, headers: NO_STORE_HEADERS },
      ),
      owner,
    );
  }
  return withGuestCookie(
    Response.json({ revoked: true }, { headers: NO_STORE_HEADERS }),
    owner,
  );
}

import { getOwner, withGuestCookie } from '@/server/settings/owner';
import { deleteMemory } from '@/server/settings/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

/** DELETE /api/memories/:id — delete one of the owner's memories. */
export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  let owner;
  try {
    owner = await getOwner(request);
  } catch {
    return Response.json(
      { error: { code: 'STORAGE_UNAVAILABLE', message: 'Memory could not be deleted right now.' } },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const { id } = await context.params;
  if (!id || !id.trim()) {
    return withGuestCookie(
      Response.json(
        { error: { code: 'VALIDATION_ERROR', message: 'Memory id is required.' } },
        { status: 400, headers: NO_STORE_HEADERS },
      ),
      owner,
    );
  }

  const deleted = await deleteMemory(owner.id, id.trim());
  if (!deleted) {
    return withGuestCookie(
      Response.json(
        { error: { code: 'NOT_FOUND', message: 'Memory not found.' } },
        { status: 404, headers: NO_STORE_HEADERS },
      ),
      owner,
    );
  }
  return withGuestCookie(
    Response.json({ deleted: true }, { headers: NO_STORE_HEADERS }),
    owner,
  );
}

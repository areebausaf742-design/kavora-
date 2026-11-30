import { getOwner, withGuestCookie } from '@/server/settings/owner';
import {
  NO_STORE_HEADERS,
  getDatabaseForRequest,
  parseThreadQuery,
  persistDatabase,
} from '@/server/db/repository';
import { revokeAllShares } from '@/server/settings/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PAGE_LIMIT = 100;

/**
 * DELETE /api/conversations — delete all of the owner's conversations,
 * messages, and artifacts in one transaction. Requires the
 * `x-confirm: delete-all` header. Also revokes the owner's shared links.
 * Returns the deleted conversation count.
 */
export async function DELETE(request: Request): Promise<Response> {
  let owner;
  try {
    owner = await getOwner(request);
  } catch {
    return Response.json(
      { error: { code: 'STORAGE_UNAVAILABLE', message: 'Delete could not be started.' } },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  if (request.headers.get('x-confirm') !== 'delete-all') {
    return withGuestCookie(
      Response.json(
        {
          error: {
            code: 'CONFIRMATION_REQUIRED',
            message: 'Send x-confirm: delete-all to delete all conversations.',
          },
        },
        { status: 400, headers: NO_STORE_HEADERS },
      ),
      owner,
    );
  }

  let database;
  try {
    database = await getDatabaseForRequest(owner.id);
  } catch {
    return withGuestCookie(
      Response.json(
        { error: { code: 'STORAGE_UNAVAILABLE', message: 'Delete could not be started.' } },
        { status: 503, headers: NO_STORE_HEADERS },
      ),
      owner,
    );
  }

  const query = parseThreadQuery(new URLSearchParams(`limit=${PAGE_LIMIT}`));
  if (!query.ok) {
    return withGuestCookie(
      Response.json(
        { error: { code: 'VALIDATION_ERROR', message: 'Invalid thread query.' } },
        { status: 400, headers: NO_STORE_HEADERS },
      ),
      owner,
    );
  }

  let deleted = 0;
  for (;;) {
    const page = database.listThreads(owner.id, query.value);
    if (!page.items.length) break;
    for (const thread of page.items) {
      database.deleteThread(owner.id, thread.id);
      deleted += 1;
    }
  }

  try {
    await persistDatabase(database, owner.id);
  } catch {
    return withGuestCookie(
      Response.json(
        { error: { code: 'STORAGE_UNAVAILABLE', message: 'Delete could not be completed.' } },
        { status: 503, headers: NO_STORE_HEADERS },
      ),
      owner,
    );
  }

  await revokeAllShares(owner.id);

  return withGuestCookie(
    Response.json({ deleted }, { headers: NO_STORE_HEADERS }),
    owner,
  );
}

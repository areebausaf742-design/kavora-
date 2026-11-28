import {
  NO_STORE_HEADERS,
  getDatabase,
  parseIfMatchHeader,
  parseUpdateThreadInput,
  readRequestJson,
  toErrorResponse,
  validationResponse,
} from '@/server/db/repository';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Next.js hands dynamic route params to the handler as a promise. Tests call
 * these handlers directly and may pass a plain object, so accept both shapes.
 */
export type ThreadRouteParams = { id: string } | Promise<{ id: string }>;

const MAX_ID_LENGTH = 200;

async function resolveThreadId(context: { params: ThreadRouteParams }): Promise<string | null> {
  const params = await context.params;
  const id = typeof params?.id === 'string' ? params.id.trim() : '';
  if (id.length === 0 || id.length > MAX_ID_LENGTH) return null;
  return id;
}

function missingIdResponse(): Response {
  return validationResponse('A thread id is required.', [
    { path: 'id', code: 'too_small', message: 'A thread id is required.' },
  ]);
}

/**
 * GET /api/threads/[id]
 *
 * Returns the thread metadata, its full ordered message history, and the
 * latest artifact revision of every artifact attached to the thread. Unknown
 * ids return 404.
 */
export async function GET(
  _request: Request,
  context: { params: ThreadRouteParams },
): Promise<Response> {
  const threadId = await resolveThreadId(context);
  if (!threadId) return missingIdResponse();
  try {
    const detail = getDatabase().getThreadDetail(threadId);
    return Response.json(detail, {
      headers: { ...NO_STORE_HEADERS, ETag: `"${detail.thread.version}"` },
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}

/**
 * PATCH /api/threads/[id]
 *
 * Renames the thread, moves it between pinned groups, switches its model, or
 * appends one or more conversation turns (each turn may carry an artifact).
 * Optimistic concurrency: send `expectedVersion` in the body or an `If-Match`
 * header to receive 409 instead of overwriting a newer version.
 */
export async function PATCH(
  request: Request,
  context: { params: ThreadRouteParams },
): Promise<Response> {
  const threadId = await resolveThreadId(context);
  if (!threadId) return missingIdResponse();
  const body = await readRequestJson(request);
  if (!body.ok) return validationResponse('Request body must contain valid JSON.', body.issues);
  const parsed = parseUpdateThreadInput(body.value);
  if (!parsed.ok) return validationResponse('Invalid thread update payload.', parsed.issues);

  const ifMatch = parseIfMatchHeader(request);
  if (ifMatch.invalid) {
    return validationResponse('If-Match must be a thread version number.', [
      { path: 'If-Match', code: 'invalid_value', message: 'If-Match must be a thread version.' },
    ]);
  }
  const expectedVersion = parsed.value.expectedVersion ?? ifMatch.value;
  try {
    const result = getDatabase().updateThread(threadId, { ...parsed.value, expectedVersion });
    return Response.json(result, { headers: NO_STORE_HEADERS });
  } catch (error) {
    return toErrorResponse(error);
  }
}

/**
 * DELETE /api/threads/[id]
 *
 * Deletes the thread and every message it owns. Artifacts are preserved for
 * the artifact library and detached from the removed rows. Returns 404 when
 * the thread does not exist.
 */
export async function DELETE(
  _request: Request,
  context: { params: ThreadRouteParams },
): Promise<Response> {
  const threadId = await resolveThreadId(context);
  if (!threadId) return missingIdResponse();
  try {
    const result = getDatabase().deleteThread(threadId);
    return Response.json(result, { headers: NO_STORE_HEADERS });
  } catch (error) {
    return toErrorResponse(error);
  }
}

import {
  MAX_THREAD_REQUEST_BYTES,
  NO_STORE_HEADERS,
  getDatabaseForRequest,
  parseIfMatchHeader,
  parseUpdateThreadInput,
  persistDatabase,
  readLimitedRequestJson,
  requestTooLargeResponse,
  validationResponse,
} from '@/server/db/repository';
import {
  checkOwnerArtifactQuota,
  ownerQuotaExceededResponse,
  withRequestOwner,
} from '@/server/db/request-owner';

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
 * or another owner's ids return 404.
 */
export async function GET(
  request: Request,
  context: { params: ThreadRouteParams },
): Promise<Response> {
  return withRequestOwner(
    request,
    async (ownerId) => {
      const threadId = await resolveThreadId(context);
      if (!threadId) return missingIdResponse();
      const database = await getDatabaseForRequest(ownerId, { signal: request.signal });
      const detail = database.getThreadDetail(ownerId, threadId);
      return Response.json(detail, {
        headers: { ...NO_STORE_HEADERS, ETag: `"${detail.thread.version}"` },
      });
    },
    { operation: 'read' },
  );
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
  return withRequestOwner(
    request,
    async (ownerId) => {
      const threadId = await resolveThreadId(context);
      if (!threadId) return missingIdResponse();
      const body = await readLimitedRequestJson(request, MAX_THREAD_REQUEST_BYTES);
      if (!body.ok) {
        if ('tooLarge' in body && body.tooLarge) {
          return requestTooLargeResponse(MAX_THREAD_REQUEST_BYTES);
        }
        return validationResponse('Request body must contain valid JSON.', body.issues);
      }
      const parsed = parseUpdateThreadInput(body.value);
      if (!parsed.ok) return validationResponse('Invalid thread update payload.', parsed.issues);

      const ifMatch = parseIfMatchHeader(request);
      if (ifMatch.invalid) {
        return validationResponse('If-Match must be a thread version number.', [
          {
            path: 'If-Match',
            code: 'invalid_value',
            message: 'If-Match must be a thread version.',
          },
        ]);
      }
      const expectedVersion = parsed.value.expectedVersion ?? ifMatch.value;
      const database = await getDatabaseForRequest(ownerId, { signal: request.signal });
      const inlineArtifacts = parsed.value.messages.filter(
        (message) => message.artifact !== null,
      ).length;
      if (inlineArtifacts > 0) {
        const artifactQuota = checkOwnerArtifactQuota(database, ownerId, {
          newArtifacts: inlineArtifacts,
        });
        if (!artifactQuota.allowed) {
          return ownerQuotaExceededResponse(artifactQuota);
        }
      }
      const result = database.updateThread(ownerId, threadId, {
        ...parsed.value,
        expectedVersion,
      });
      await persistDatabase(database, ownerId, { signal: request.signal });
      return Response.json(result, { headers: NO_STORE_HEADERS });
    },
    { operation: 'write' },
  );
}

/**
 * DELETE /api/threads/[id]
 *
 * Deletes the thread and every message it owns. Artifacts are preserved for
 * the artifact library and detached from the removed rows. Returns 404 when
 * the thread does not exist or belongs to another owner.
 */
export async function DELETE(
  request: Request,
  context: { params: ThreadRouteParams },
): Promise<Response> {
  return withRequestOwner(
    request,
    async (ownerId) => {
      const threadId = await resolveThreadId(context);
      if (!threadId) return missingIdResponse();
      const database = await getDatabaseForRequest(ownerId, { signal: request.signal });
      const result = database.deleteThread(ownerId, threadId);
      await persistDatabase(database, ownerId, { signal: request.signal });
      return Response.json(result, { headers: NO_STORE_HEADERS });
    },
    { operation: 'write' },
  );
}

import {
  MAX_THREAD_REQUEST_BYTES,
  NO_STORE_HEADERS,
  getDatabaseForRequest,
  parseCreateThreadInput,
  parseThreadQuery,
  persistDatabase,
  readLimitedRequestJson,
  requestTooLargeResponse,
  validationResponse,
} from '@/server/db/repository';
import {
  checkOwnerArtifactQuota,
  checkOwnerThreadQuota,
  ownerQuotaExceededResponse,
  withRequestOwner,
} from '@/server/db/request-owner';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function queryParams(request: Request): URLSearchParams {
  return new URL(request.url).searchParams;
}

/**
 * GET /api/threads
 *
 * Query: `?q=` full-text search across titles, messages and thoughts,
 * `?group=Pinned|Today|Previous 7 Days`, `?limit=` (1-100), and the opaque
 * `?cursor=` returned as `nextCursor` by the previous page.
 */
export async function GET(request: Request): Promise<Response> {
  return withRequestOwner(
    request,
    async (ownerId) => {
      const parsed = parseThreadQuery(queryParams(request));
      if (!parsed.ok) {
        return validationResponse('Invalid thread query parameters.', parsed.issues);
      }
      const database = await getDatabaseForRequest(ownerId, { signal: request.signal });
      const page = database.listThreads(ownerId, parsed.value);
      return Response.json({ ...page, query: parsed.value }, { headers: NO_STORE_HEADERS });
    },
    { operation: 'read' },
  );
}

/**
 * POST /api/threads
 *
 * Creates an empty thread, a thread with an initial message turn, or a
 * branched copy of an existing thread. Returns 201 with the stored rows, or
 * 400 with per-field validation details.
 */
export async function POST(request: Request): Promise<Response> {
  return withRequestOwner(
    request,
    async (ownerId) => {
      const body = await readLimitedRequestJson(request, MAX_THREAD_REQUEST_BYTES);
      if (!body.ok) {
        if ('tooLarge' in body && body.tooLarge) {
          return requestTooLargeResponse(MAX_THREAD_REQUEST_BYTES);
        }
        return validationResponse('Request body must contain valid JSON.', body.issues);
      }
      const parsed = parseCreateThreadInput(body.value);
      if (!parsed.ok) {
        return validationResponse('Invalid thread payload.', parsed.issues);
      }

      const database = await getDatabaseForRequest(ownerId, { signal: request.signal });
      const threadQuota = checkOwnerThreadQuota(database, ownerId, 1);
      if (!threadQuota.allowed) {
        return ownerQuotaExceededResponse(threadQuota);
      }
      const inlineArtifacts =
        parsed.value.branchFrom === null
          ? parsed.value.messages.filter((message) => message.artifact !== null).length
          : 0;
      if (inlineArtifacts > 0) {
        const artifactQuota = checkOwnerArtifactQuota(database, ownerId, {
          newArtifacts: inlineArtifacts,
        });
        if (!artifactQuota.allowed) {
          return ownerQuotaExceededResponse(artifactQuota);
        }
      }
      const result = database.createThread(ownerId, parsed.value);
      await persistDatabase(database, ownerId, { signal: request.signal });
      return Response.json(
        {
          thread: result.thread,
          messages: result.messages,
          artifacts: result.artifacts,
        },
        { status: 201, headers: NO_STORE_HEADERS },
      );
    },
    { operation: 'write' },
  );
}

/** Delete all threads owned by this workspace in one persisted operation. */
export async function DELETE(request: Request): Promise<Response> {
  return withRequestOwner(request, async (ownerId) => {
    const database = await getDatabaseForRequest(ownerId, { signal: request.signal });
    const query = parseThreadQuery(new URLSearchParams('limit=100'));
    if (!query.ok) return validationResponse('Invalid thread query.', query.issues);
    let deleted = 0;
    for (;;) {
      const page = database.listThreads(ownerId, query.value);
      if (!page.items.length) break;
      for (const thread of page.items) {
        database.deleteThread(ownerId, thread.id);
        deleted++;
      }
    }
    await persistDatabase(database, ownerId, { signal: request.signal });
    return Response.json({ deleted }, { headers: NO_STORE_HEADERS });
  }, { operation: 'write' });
}

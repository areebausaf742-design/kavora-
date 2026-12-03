import {
  MAX_ARTIFACT_REQUEST_BYTES,
  NO_STORE_HEADERS,
  getDatabaseForRequest,
  parseArtifactQuery,
  parseCreateArtifactInput,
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
 * GET /api/artifacts
 *
 * Filters the artifact library by `?language=`, `?category=`, and `?q=`
 * full-text search. Only the latest revision of each lineage is returned by
 * default; `?includeHistory=true` lists every stored revision. Supports
 * `?limit=` and the opaque `?cursor=` returned as `nextCursor`.
 */
export async function GET(request: Request): Promise<Response> {
  return withRequestOwner(
    request,
    async (ownerId) => {
      const params = new URL(request.url).searchParams;
      const parsed = parseArtifactQuery(params);
      if (!parsed.ok) {
        return validationResponse('Invalid artifact query parameters.', parsed.issues);
      }
      const database = await getDatabaseForRequest(ownerId, { signal: request.signal });
      const page = database.listArtifacts(ownerId, parsed.value);
      return Response.json({ ...page, query: parsed.value }, { headers: NO_STORE_HEADERS });
    },
    { operation: 'read' },
  );
}

/**
 * POST /api/artifacts
 *
 * Stores a new code/spec artifact (v1) or, when `artifactId` names an existing
 * revision owned by this request, appends the next revision. New artifacts
 * return 201; revisions return 200. Unknown or foreign ids return 404.
 */
export async function POST(request: Request): Promise<Response> {
  return withRequestOwner(
    request,
    async (ownerId) => {
      const body = await readLimitedRequestJson(request, MAX_ARTIFACT_REQUEST_BYTES);
      if (!body.ok) {
        if ('tooLarge' in body && body.tooLarge) {
          return requestTooLargeResponse(MAX_ARTIFACT_REQUEST_BYTES);
        }
        return validationResponse('Request body must contain valid JSON.', body.issues);
      }
      const parsed = parseCreateArtifactInput(body.value);
      if (!parsed.ok) return validationResponse('Invalid artifact payload.', parsed.issues);

      const database = await getDatabaseForRequest(ownerId, { signal: request.signal });
      const isRevision = parsed.value.artifactId !== null;
      const artifactQuota = checkOwnerArtifactQuota(database, ownerId, {
        newArtifacts: isRevision ? 0 : 1,
        newRevisions: 1,
      });
      if (!artifactQuota.allowed) {
        return ownerQuotaExceededResponse(artifactQuota);
      }
      const result = database.createArtifact(ownerId, parsed.value);
      await persistDatabase(database, ownerId, { signal: request.signal });
      const status = result.revisionOf === null ? 201 : 200;
      return Response.json(result, { status, headers: NO_STORE_HEADERS });
    },
    { operation: 'write' },
  );
}

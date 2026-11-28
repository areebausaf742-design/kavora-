import {
  NO_STORE_HEADERS,
  getDatabase,
  parseArtifactQuery,
  parseCreateArtifactInput,
  readRequestJson,
  toErrorResponse,
  validationResponse,
} from '@/server/db/repository';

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
  const params = new URL(request.url).searchParams;
  const parsed = parseArtifactQuery(params);
  if (!parsed.ok) {
    return validationResponse('Invalid artifact query parameters.', parsed.issues);
  }
  try {
    const page = getDatabase().listArtifacts(parsed.value);
    return Response.json({ ...page, query: parsed.value }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    return toErrorResponse(error);
  }
}

/**
 * POST /api/artifacts
 *
 * Stores a new code/spec artifact (v1) or, when `artifactId` names an existing
 * revision, appends the next revision (v1 -> v2) while keeping the previous
 * code as `previousCode` for server-side diffing. New artifacts return 201;
 * revisions return 200. Unknown ids and malformed payloads return 404 / 400.
 */
export async function POST(request: Request): Promise<Response> {
  const body = await readRequestJson(request);
  if (!body.ok) return validationResponse('Request body must contain valid JSON.', body.issues);
  const parsed = parseCreateArtifactInput(body.value);
  if (!parsed.ok) return validationResponse('Invalid artifact payload.', parsed.issues);
  try {
    const result = getDatabase().createArtifact(parsed.value);
    const status = result.revisionOf === null ? 201 : 200;
    return Response.json(result, { status, headers: NO_STORE_HEADERS });
  } catch (error) {
    return toErrorResponse(error);
  }
}

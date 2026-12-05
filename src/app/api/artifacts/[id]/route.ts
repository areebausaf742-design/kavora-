import { checkRateLimitAsync, getClientKey, rateLimitResponse } from '@/lib/ai/rate-limit';
import {
  MAX_ID_LENGTH,
  NO_STORE_HEADERS,
  RepositoryError,
  getDatabaseForRequest,
  persistDatabase,
  toErrorResponse,
  validationResponse,
} from '@/server/db/repository';
import { withRequestOwner } from '@/server/db/request-owner';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export type ArtifactRouteParams = { id: string } | Promise<{ id: string }>;

async function resolveArtifactId(context: { params: ArtifactRouteParams }): Promise<string | null> {
  const params = await context.params;
  const id = typeof params?.id === 'string' ? params.id.trim() : '';
  return id.length > 0 && id.length <= MAX_ID_LENGTH ? id : null;
}

/** IP quota is enforced before identity creation so missing/invalid cookies cannot evade it. */
async function withArtifactQuota(
  request: Request,
  handler: (ownerId: string) => Promise<Response>,
): Promise<Response> {
  try {
    const ipLimit = await checkRateLimitAsync(`artifact:ip:${getClientKey(request)}`);
    if (!ipLimit.allowed) return rateLimitResponse(ipLimit);
  } catch {
    return toErrorResponse(
      new RepositoryError(503, 'PERSISTENCE_UNAVAILABLE', 'Rate limiting is unavailable.'),
    );
  }
  return withRequestOwner(request, async (ownerId) => {
    // The owner quota is secondary, never a substitute for the IP quota.
    try {
      const ownerLimit = await checkRateLimitAsync(`artifact:owner:${ownerId}`);
      if (!ownerLimit.allowed) return rateLimitResponse(ownerLimit);
    } catch {
      return toErrorResponse(
        new RepositoryError(503, 'PERSISTENCE_UNAVAILABLE', 'Rate limiting is unavailable.'),
      );
    }
    return handler(ownerId);
  });
}

/** Return one owner-scoped artifact revision; foreign IDs are indistinguishable from missing IDs. */
export async function GET(
  request: Request,
  context: { params: ArtifactRouteParams },
): Promise<Response> {
  return withArtifactQuota(request, async (ownerId) => {
    const id = await resolveArtifactId(context);
    if (!id)
      return validationResponse('An artifact id is required.', [
        {
          path: 'id',
          code: 'invalid_value',
          message: 'An artifact id is required (maximum 200 characters).',
        },
      ]);
    const database = await getDatabaseForRequest(ownerId, { signal: request.signal });
    const { ownerId: ignoredOwnerId, ...artifact } = database.getArtifact(ownerId, id);
    void ignoredOwnerId;
    return Response.json({ artifact }, { headers: NO_STORE_HEADERS });
  });
}

/** Delete every revision in the owner's artifact lineage and detach referencing messages. */
export async function DELETE(
  request: Request,
  context: { params: ArtifactRouteParams },
): Promise<Response> {
  return withArtifactQuota(request, async (ownerId) => {
    const id = await resolveArtifactId(context);
    if (!id)
      return validationResponse('An artifact id is required.', [
        {
          path: 'id',
          code: 'invalid_value',
          message: 'An artifact id is required (maximum 200 characters).',
        },
      ]);
    const database = await getDatabaseForRequest(ownerId, { signal: request.signal });
    const result = database.deleteArtifact(ownerId, id);
    await persistDatabase(database, ownerId, { signal: request.signal });
    return Response.json(result, { headers: NO_STORE_HEADERS });
  });
}

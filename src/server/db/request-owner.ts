import {
  createRateLimiter,
  getClientKey,
  rateLimitPolicy,
  rateLimitResponse,
  withRateLimitHeaders,
  type RateLimiter,
  type RateLimitResult,
} from '@/lib/ai/rate-limit';
import { NO_STORE_HEADERS, toErrorResponse, type ServerDatabase } from '@/server/db/repository';
import { getOwner, withOwnerCookie } from '@/server/identity/owner';
import { crossOriginRejectionResponse, isSameOriginRequest } from '@/lib/same-origin';

export type DbRateLimitOperation = 'read' | 'write';

/** Error code returned when the deployment cannot sign owner cookies. */
export const OWNER_IDENTITY_UNAVAILABLE_CODE = 'OWNER_IDENTITY_UNAVAILABLE';

export interface RequestOwnerOptions {
  /**
   * Explicitly classify this route handler as a read or write operation.
   * When omitted, `GET`, `HEAD`, and `OPTIONS` default to `'read'`, while
   * mutating methods (`POST`, `PUT`, `PATCH`, `DELETE`, etc.) default to `'write'`.
   */
  operation?: DbRateLimitOperation;
}

export const DB_RATE_LIMIT_WINDOW_MS = 60_000;
/** Per-IP read quota across thread/artifact GET endpoints (allows NAT sharing). */
export const DB_READ_IP_RATE_LIMIT = 120;
/** Per-owner read quota across thread/artifact GET endpoints (caps IP rotation). */
export const DB_READ_OWNER_RATE_LIMIT = 90;
/** Per-IP write quota across thread/artifact mutations (stricter than reads). */
export const DB_WRITE_IP_RATE_LIMIT = 30;
/** Per-owner write quota across thread/artifact mutations (aligned with chat 30/min). */
export const DB_WRITE_OWNER_RATE_LIMIT = 30;

/** Maximum stored threads allowed per owner across the thread APIs. */
export const MAX_THREADS_PER_OWNER = 200;
/** Maximum distinct stored artifacts (lineages) allowed per owner across the artifact APIs. */
export const MAX_ARTIFACTS_PER_OWNER = 200;
/** Maximum total stored artifact revisions (including history) allowed per owner. */
export const MAX_ARTIFACT_REVISIONS_PER_OWNER = 1_000;

export type OwnerQuotaResource = 'threads' | 'artifacts' | 'artifact_revisions';

export interface OwnerRecordQuotaCheck {
  allowed: boolean;
  resource: OwnerQuotaResource;
  current: number;
  limit: number;
  requested: number;
}

export const dbReadIpRateLimiter = createRateLimiter({
  prefix: 'db-read-ip',
  limit: DB_READ_IP_RATE_LIMIT,
  windowMs: DB_RATE_LIMIT_WINDOW_MS,
  ...rateLimitPolicy(),
});

export const dbReadOwnerRateLimiter = createRateLimiter({
  prefix: 'db-read-owner',
  limit: DB_READ_OWNER_RATE_LIMIT,
  windowMs: DB_RATE_LIMIT_WINDOW_MS,
  ...rateLimitPolicy(),
});

export const dbWriteIpRateLimiter = createRateLimiter({
  prefix: 'db-write-ip',
  limit: DB_WRITE_IP_RATE_LIMIT,
  windowMs: DB_RATE_LIMIT_WINDOW_MS,
  ...rateLimitPolicy(),
});

export const dbWriteOwnerRateLimiter = createRateLimiter({
  prefix: 'db-write-owner',
  limit: DB_WRITE_OWNER_RATE_LIMIT,
  windowMs: DB_RATE_LIMIT_WINDOW_MS,
  ...rateLimitPolicy(),
});

/** Clear all thread/artifact IP and owner rate-limit buckets (tests or resets). */
export function resetDbRateLimiters(key?: string): void {
  dbReadIpRateLimiter.reset(key);
  dbReadOwnerRateLimiter.reset(key);
  dbWriteIpRateLimiter.reset(key);
  dbWriteOwnerRateLimiter.reset(key);
}

/** Count threads, distinct artifact lineages, and total artifact revisions for one owner. */
export function countOwnerRecords(
  database: Pick<ServerDatabase, 'exportRepositoryRecords'>,
  ownerId: string,
): { threads: number; artifacts: number; artifactRevisions: number } {
  const records = database.exportRepositoryRecords();
  let threads = 0;
  for (const thread of records.threads) {
    if (thread.ownerId === ownerId) threads += 1;
  }

  const lineages = new Set<string>();
  let artifactRevisions = 0;
  for (const artifact of records.artifacts) {
    if (artifact.ownerId === ownerId) {
      artifactRevisions += 1;
      lineages.add(artifact.lineageId);
    }
  }

  return { threads, artifacts: lineages.size, artifactRevisions };
}

/** Check whether creating `additionalThreads` would stay within the owner's thread quota. */
export function checkOwnerThreadQuota(
  database: Pick<ServerDatabase, 'exportRepositoryRecords'>,
  ownerId: string,
  additionalThreads = 1,
  limit = MAX_THREADS_PER_OWNER,
): OwnerRecordQuotaCheck {
  const { threads } = countOwnerRecords(database, ownerId);
  return {
    allowed: threads + additionalThreads <= limit,
    resource: 'threads',
    current: threads,
    limit,
    requested: additionalThreads,
  };
}

/**
 * Check whether creating new artifacts or appending revisions stays within the
 * owner's artifact and total-revision quotas. Revising an existing artifact ID
 * passes `newArtifacts: 0, newRevisions: 1` so existing artifacts can still be
 * updated when at the distinct-artifact ceiling (while total revisions remain bounded).
 */
export function checkOwnerArtifactQuota(
  database: Pick<ServerDatabase, 'exportRepositoryRecords'>,
  ownerId: string,
  options: {
    newArtifacts: number;
    newRevisions?: number;
    maxArtifacts?: number;
    maxRevisions?: number;
  },
): OwnerRecordQuotaCheck {
  const maxArtifacts = options.maxArtifacts ?? MAX_ARTIFACTS_PER_OWNER;
  const maxRevisions = options.maxRevisions ?? MAX_ARTIFACT_REVISIONS_PER_OWNER;
  const newArtifacts = options.newArtifacts;
  const newRevisions = options.newRevisions ?? newArtifacts;
  const { artifacts, artifactRevisions } = countOwnerRecords(database, ownerId);

  if (newArtifacts > 0 && artifacts + newArtifacts > maxArtifacts) {
    return {
      allowed: false,
      resource: 'artifacts',
      current: artifacts,
      limit: maxArtifacts,
      requested: newArtifacts,
    };
  }
  if (newRevisions > 0 && artifactRevisions + newRevisions > maxRevisions) {
    return {
      allowed: false,
      resource: 'artifact_revisions',
      current: artifactRevisions,
      limit: maxRevisions,
      requested: newRevisions,
    };
  }
  return {
    allowed: true,
    resource: newArtifacts > 0 ? 'artifacts' : 'artifact_revisions',
    current: newArtifacts > 0 ? artifacts : artifactRevisions,
    limit: newArtifacts > 0 ? maxArtifacts : maxRevisions,
    requested: newArtifacts > 0 ? newArtifacts : newRevisions,
  };
}

/** Build a standard HTTP 409 response when an owner's stored record quota is exceeded. */
export function ownerQuotaExceededResponse(check: OwnerRecordQuotaCheck): Response {
  const message =
    check.resource === 'threads'
      ? `Thread quota exceeded: each workspace may store at most ${check.limit} threads. Delete an existing thread before creating another.`
      : check.resource === 'artifacts'
        ? `Artifact quota exceeded: each workspace may store at most ${check.limit} artifacts. Delete an existing artifact or revise an existing artifact ID.`
        : `Artifact revision quota exceeded: each workspace may store at most ${check.limit} total artifact revisions.`;

  return Response.json(
    {
      error: {
        code: 'QUOTA_EXCEEDED',
        message,
        details: {
          resource: check.resource,
          limit: check.limit,
          current: check.current,
        },
      },
    },
    { status: 409, headers: NO_STORE_HEADERS },
  );
}

/** True for the deliberate "owner signing secret is missing" error. */
function isOwnerSecretConfigurationError(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message.includes('KAVORA_OWNER_SECRET is not configured')
  );
}

/**
 * 503 for a deployment that cannot sign owner cookies. The message names the
 * missing configuration but never a value, and no owner data is touched.
 */
export function ownerIdentityUnavailableResponse(): Response {
  return Response.json(
    {
      error: {
        code: OWNER_IDENTITY_UNAVAILABLE_CODE,
        message:
          'This deployment is not configured for workspace storage (owner identity is unavailable).',
      },
    },
    { status: 503, headers: { ...NO_STORE_HEADERS } },
  );
}

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function resolveRateLimitOperation(method: string): DbRateLimitOperation {
  return READ_METHODS.has(method.trim().toUpperCase()) ? 'read' : 'write';
}

export function getDbRateLimiters(operation: DbRateLimitOperation): {
  ip: RateLimiter;
  owner: RateLimiter;
} {
  return operation === 'read'
    ? { ip: dbReadIpRateLimiter, owner: dbReadOwnerRateLimiter }
    : { ip: dbWriteIpRateLimiter, owner: dbWriteOwnerRateLimiter };
}

function selectEffectiveRateLimit(
  ipLimit: RateLimitResult,
  ownerLimit: RateLimitResult,
): RateLimitResult {
  if (ownerLimit.remaining !== ipLimit.remaining) {
    return ownerLimit.remaining < ipLimit.remaining ? ownerLimit : ipLimit;
  }
  return ownerLimit.limit <= ipLimit.limit ? ownerLimit : ipLimit;
}

/**
 * Attach rate-limit headers and unconditionally enforce `Cache-Control: no-store`
 * so owner-scoped thread and artifact responses are never cached by shared proxies
 * or CDNs regardless of what the inner handler returned.
 */
function finalizeResponse(response: Response, result: RateLimitResult): Response {
  const headers = new Headers(response.headers);
  withRateLimitHeaders(headers, result);
  headers.set('Cache-Control', 'no-store');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function rateLimitBackendFailure(operation: DbRateLimitOperation): RateLimitResult {
  const limit = operation === 'read' ? DB_READ_IP_RATE_LIMIT : DB_WRITE_IP_RATE_LIMIT;
  return {
    allowed: false,
    limit,
    remaining: 0,
    resetAt: Date.now() + DB_RATE_LIMIT_WINDOW_MS,
    retryAfterMs: DB_RATE_LIMIT_WINDOW_MS,
    backendUnavailable: true,
  };
}

function buildRateLimitResponse(result: RateLimitResult, message: string): Response {
  const response = rateLimitResponse(result, message);
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'no-store');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Run a thread or artifact route with distributed IP- and owner-scoped rate
 * limiting, strict `Cache-Control: no-store` headers, and the request's signed
 * server-issued owner identity.
 *
 * Enforcement order:
 * 1. Primary distributed IP rate limit (`getClientKey` -> `limiter.checkAsync`)
 *    runs before owner cookie minting or database access so anonymous callers
 *    omitting cookies cannot bypass throttling or flood Postgres.
 * 2. Resolve the signed server-issued owner identity via `getOwner(request)`.
 * 3. Secondary distributed per-owner rate limit (`owner.ownerId` ->
 *    `limiter.checkAsync`) runs before database access so a single owner
 *    rotating IPs is also constrained.
 * 4. Execute the route handler and attach `Cache-Control: no-store`,
 *    rate-limit, and owner-cookie headers to every response.
 */
export async function withRequestOwner(
  request: Request,
  handler: (ownerId: string) => Promise<Response>,
  options: RequestOwnerOptions = {},
): Promise<Response> {
  const operation = options.operation ?? resolveRateLimitOperation(request.method);

  // Cross-site writes are refused before owner resolution or quota accounting:
  // no apiKey/session state is at risk, but a third-party page must not be able
  // to mutate or delete another workspace's data through the user's browser.
  if (operation === 'write' && !isSameOriginRequest(request)) {
    return crossOriginRejectionResponse();
  }

  const limiters = getDbRateLimiters(operation);

  // 1. Primary IP-based distributed rate limit before owner resolution or DB access.
  const clientIp = getClientKey(request);
  let ipLimit: RateLimitResult;
  try {
    ipLimit = await limiters.ip.checkAsync(clientIp);
  } catch {
    return buildRateLimitResponse(
      rateLimitBackendFailure(operation),
      'Request rate limiting is temporarily unavailable. Please retry shortly.',
    );
  }
  if (!ipLimit.allowed) {
    return buildRateLimitResponse(
      ipLimit,
      operation === 'write'
        ? 'Too many write requests from this client. Please try again after the rate-limit window resets.'
        : 'Too many read requests from this client. Please try again after the rate-limit window resets.',
    );
  }

  // 2. Resolve signed server-issued owner identity.
  let owner: Awaited<ReturnType<typeof getOwner>>;
  try {
    owner = await getOwner(request);
  } catch (error) {
    // `getOwner` only throws for a deployment misconfiguration (the owner
    // signing secret is missing in production). Reporting that as a generic
    // 500 hid the real cause from operators, so it is an explicit, honest 503:
    // the service is misconfigured, not the request.
    if (isOwnerSecretConfigurationError(error)) {
      return finalizeResponse(ownerIdentityUnavailableResponse(), ipLimit);
    }
    return finalizeResponse(toErrorResponse(error), ipLimit);
  }

  // 3. Secondary per-owner distributed rate limit before DB access.
  let ownerLimit: RateLimitResult;
  try {
    ownerLimit = await limiters.owner.checkAsync(owner.ownerId);
  } catch {
    return withOwnerCookie(
      buildRateLimitResponse(
        rateLimitBackendFailure(operation),
        'Request rate limiting is temporarily unavailable. Please retry shortly.',
      ),
      owner,
    );
  }
  if (!ownerLimit.allowed) {
    return withOwnerCookie(
      buildRateLimitResponse(
        ownerLimit,
        operation === 'write'
          ? 'Too many write requests for this workspace. Please try again after the rate-limit window resets.'
          : 'Too many read requests for this workspace. Please try again after the rate-limit window resets.',
      ),
      owner,
    );
  }

  const effectiveLimit = selectEffectiveRateLimit(ipLimit, ownerLimit);

  // 4. Execute route handler.
  try {
    const response = await handler(owner.ownerId);
    return withOwnerCookie(finalizeResponse(response, effectiveLimit), owner);
  } catch (error) {
    return withOwnerCookie(finalizeResponse(toErrorResponse(error), effectiveLimit), owner);
  }
}

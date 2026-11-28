import {
  createRateLimiter,
  getClientKey,
  rateLimitResponse,
  withRateLimitHeaders,
  type RateLimiter,
  type RateLimitResult,
} from '@/lib/ai/rate-limit';
import { toErrorResponse } from '@/server/db/repository';
import { getOwner, withOwnerCookie } from '@/server/identity/owner';

export type DbRateLimitOperation = 'read' | 'write';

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

export const dbReadIpRateLimiter = createRateLimiter({
  prefix: 'db-read-ip',
  limit: DB_READ_IP_RATE_LIMIT,
  windowMs: DB_RATE_LIMIT_WINDOW_MS,
});

export const dbReadOwnerRateLimiter = createRateLimiter({
  prefix: 'db-read-owner',
  limit: DB_READ_OWNER_RATE_LIMIT,
  windowMs: DB_RATE_LIMIT_WINDOW_MS,
});

export const dbWriteIpRateLimiter = createRateLimiter({
  prefix: 'db-write-ip',
  limit: DB_WRITE_IP_RATE_LIMIT,
  windowMs: DB_RATE_LIMIT_WINDOW_MS,
});

export const dbWriteOwnerRateLimiter = createRateLimiter({
  prefix: 'db-write-owner',
  limit: DB_WRITE_OWNER_RATE_LIMIT,
  windowMs: DB_RATE_LIMIT_WINDOW_MS,
});

/** Clear all thread/artifact IP and owner rate-limit buckets (tests or resets). */
export function resetDbRateLimiters(key?: string): void {
  dbReadIpRateLimiter.reset(key);
  dbReadOwnerRateLimiter.reset(key);
  dbWriteIpRateLimiter.reset(key);
  dbWriteOwnerRateLimiter.reset(key);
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

function attachRateLimitHeaders(response: Response, result: RateLimitResult): Response {
  const headers = new Headers(response.headers);
  withRateLimitHeaders(headers, result);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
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
 * limiting and the request's signed server-issued owner identity.
 *
 * Enforcement order:
 * 1. Primary distributed IP rate limit (`getClientKey` -> `limiter.checkAsync`)
 *    runs before owner cookie minting or database access so anonymous callers
 *    omitting cookies cannot bypass throttling or flood Postgres.
 * 2. Resolve the signed server-issued owner identity via `getOwner(request)`.
 * 3. Secondary distributed per-owner rate limit (`owner.ownerId` ->
 *    `limiter.checkAsync`) runs before database access so a single owner
 *    rotating IPs is also constrained.
 * 4. Execute the route handler and attach rate-limit and owner-cookie headers.
 */
export async function withRequestOwner(
  request: Request,
  handler: (ownerId: string) => Promise<Response>,
  options: RequestOwnerOptions = {},
): Promise<Response> {
  const operation = options.operation ?? resolveRateLimitOperation(request.method);
  const limiters = getDbRateLimiters(operation);

  // 1. Primary IP-based distributed rate limit before owner resolution or DB access.
  const clientIp = getClientKey(request);
  const ipLimit = await limiters.ip.checkAsync(clientIp);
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
    return attachRateLimitHeaders(toErrorResponse(error), ipLimit);
  }

  // 3. Secondary per-owner distributed rate limit before DB access.
  const ownerLimit = await limiters.owner.checkAsync(owner.ownerId);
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
    return withOwnerCookie(attachRateLimitHeaders(response, effectiveLimit), owner);
  } catch (error) {
    return withOwnerCookie(attachRateLimitHeaders(toErrorResponse(error), effectiveLimit), owner);
  }
}

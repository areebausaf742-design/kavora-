export const DEFAULT_RATE_LIMIT = 30;
export const DEFAULT_RATE_WINDOW_MS = 60_000;

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Unix epoch timestamp in milliseconds when the oldest request expires. */
  resetAt: number;
  /** Milliseconds until resetAt. */
  retryAfterMs: number;
}

export interface RateLimiterOptions {
  limit?: number;
  windowMs?: number;
  now?: () => number;
}

export interface RateLimiter {
  check(clientKey: string): RateLimitResult;
  reset(clientKey?: string): void;
}

/** Create an in-memory sliding-window limiter; the clock is injectable for tests. */
export function createRateLimiter(options: RateLimiterOptions = {}): RateLimiter {
  const limit = options.limit ?? DEFAULT_RATE_LIMIT;
  const windowMs = options.windowMs ?? DEFAULT_RATE_WINDOW_MS;
  const now = options.now ?? Date.now;

  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError('Rate limit must be a positive integer.');
  }
  if (!Number.isFinite(windowMs) || windowMs <= 0) {
    throw new RangeError('Rate-limit window must be greater than zero.');
  }

  const requestsByClient = new Map<string, number[]>();
  let lastSweepAt = 0;

  function removeExpiredRequests(clientKey: string, timestamp: number): number[] {
    const cutoff = timestamp - windowMs;
    const activeRequests = (requestsByClient.get(clientKey) ?? []).filter(
      (requestTime) => requestTime > cutoff,
    );

    if (activeRequests.length > 0) requestsByClient.set(clientKey, activeRequests);
    else requestsByClient.delete(clientKey);

    return activeRequests;
  }

  return {
    check(clientKey: string): RateLimitResult {
      const key = clientKey.trim() || 'anonymous';
      const timestamp = now();

      // Periodically sweep inactive keys so transient client IDs do not grow the map forever.
      if (timestamp - lastSweepAt >= Math.min(windowMs, 60_000)) {
        for (const keyInStore of requestsByClient.keys()) {
          removeExpiredRequests(keyInStore, timestamp);
        }
        lastSweepAt = timestamp;
      }

      const activeRequests = removeExpiredRequests(key, timestamp);
      const allowed = activeRequests.length < limit;
      if (allowed) activeRequests.push(timestamp);

      if (activeRequests.length > 0) requestsByClient.set(key, activeRequests);
      else requestsByClient.delete(key);

      const resetAt = (activeRequests[0] ?? timestamp) + windowMs;
      return {
        allowed,
        limit,
        remaining: Math.max(0, limit - activeRequests.length),
        resetAt,
        retryAfterMs: Math.max(0, resetAt - timestamp),
      };
    },

    reset(clientKey?: string): void {
      if (clientKey === undefined) requestsByClient.clear();
      else requestsByClient.delete(clientKey);
    },
  };
}

export const chatRateLimiter = createRateLimiter();

export function checkRateLimit(clientKey: string): RateLimitResult {
  return chatRateLimiter.check(clientKey);
}

/** Clear the shared route limiter between tests or administrative resets. */
export function resetRateLimitStore(clientKey?: string): void {
  chatRateLimiter.reset(clientKey);
}

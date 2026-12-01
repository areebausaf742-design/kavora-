import { createRateLimiter, rateLimitPolicy } from '@/lib/ai/rate-limit';

/**
 * Rate limits and payload caps for the public Live routes.
 *
 * Kept out of the route modules because Next.js only allows known exports from
 * `route.ts` files; tests import these limiters directly to reset them.
 */

/** Minting a token is a paid upstream call, so the budget is deliberately small. */
export const LIVE_TOKEN_RATE_LIMIT = 6;
export const LIVE_TOKEN_RATE_WINDOW_MS = 60_000;
/** A token request has no payload to speak of; anything larger is bogus. */
export const LIVE_TOKEN_MAX_BODY_BYTES = 1_024;

/** Voice searches run per utterance; this budget matches one busy conversation. */
export const LIVE_TOOL_RATE_LIMIT = 15;
export const LIVE_TOOL_RATE_WINDOW_MS = 60_000;
/** A tool call is a single query string; keep it small. */
export const LIVE_TOOL_MAX_BODY_BYTES = 2_048;

export const liveTokenRateLimiter = createRateLimiter({
  prefix: 'live-token',
  limit: LIVE_TOKEN_RATE_LIMIT,
  windowMs: LIVE_TOKEN_RATE_WINDOW_MS,
  ...rateLimitPolicy(),
});

export const liveToolRateLimiter = createRateLimiter({
  prefix: 'live-tool',
  limit: LIVE_TOOL_RATE_LIMIT,
  windowMs: LIVE_TOOL_RATE_WINDOW_MS,
  ...rateLimitPolicy(),
});

/** Clear the token limiter between tests or administrative resets. */
export function resetLiveTokenRateLimiter(clientKey?: string): void {
  liveTokenRateLimiter.reset(clientKey);
}

/** Clear the tool limiter between tests or administrative resets. */
export function resetLiveToolRateLimiter(clientKey?: string): void {
  liveToolRateLimiter.reset(clientKey);
}

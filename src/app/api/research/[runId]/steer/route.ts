import {
  contentLengthExceeds,
  createRateLimiter,
  getClientKey,
  payloadTooLargeResponse,
  rateLimitResponse,
  readJsonBody,
} from '@/lib/ai/rate-limit';
import { withRequestOwner } from '@/server/db/request-owner';
import { getSteeringStore } from '@/server/research/steering-store';
import {
  sanitizeBanDomain,
  sanitizeHint,
  type SteeringAction,
} from '@/types/deep-research';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Steering payloads are tiny; 4 KB is generous and keeps abuse cheap to reject. */
export const STEER_MAX_BODY_BYTES = 4_000;
/** Per-owner steering budget: a user may not machine-gun signals mid-run. */
export const steerRateLimiter = createRateLimiter({
  prefix: 'deep-research-steer',
  limit: 30,
  windowMs: 60_000,
});

/** Run ids are server-generated UUIDs; accept hyphenated/uuid-ish ids only. */
export const STEER_RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;
const SKIP_BRANCH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export type SteerRouteParams = { runId: string } | Promise<{ runId: string }>;

function errorResponse(status: number, code: string, message: string): Response {
  return Response.json(
    { error: { code, message } },
    { status, headers: { 'Cache-Control': 'no-store' } },
  );
}

/** Validate one steering action from the wire. Returns null when malformed. */
export function sanitizeSteeringAction(raw: unknown): SteeringAction | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  switch (record.action) {
    case 'banDomain': {
      const domain = sanitizeBanDomain(record.domain);
      return domain ? { action: 'banDomain', domain } : null;
    }
    case 'addHint': {
      const hint = sanitizeHint(record.hint);
      return hint ? { action: 'addHint', hint } : null;
    }
    case 'skipBranch': {
      const subQueryId = typeof record.subQueryId === 'string' ? record.subQueryId.trim() : '';
      return SKIP_BRANCH_PATTERN.test(subQueryId) ? { action: 'skipBranch', subQueryId } : null;
    }
    case 'stopEarly':
      return { action: 'stopEarly' };
    default:
      return null;
  }
}

/**
 * Mid-flight steering for a running Deep Research run.
 *
 * The run is strictly owner-scoped: steering an id that does not exist (or
 * belongs to another owner) returns 404, never a hint about which case it is.
 * Signals are queued on the run record and drained by the engine at hop
 * boundaries; TTL cleanup happens in the store itself.
 */
export async function POST(
  request: Request,
  context: { params: SteerRouteParams },
): Promise<Response> {
  return withRequestOwner(
    request,
    async (ownerId) => {
      const clientKey = `${getClientKey(request)}:${ownerId}`;
      const limit = await steerRateLimiter.checkAsync(clientKey);
      if (!limit.allowed) {
        return rateLimitResponse(
          limit,
          'Too many steering actions for this run. Please wait a moment.',
        );
      }
      if (contentLengthExceeds(request, STEER_MAX_BODY_BYTES)) {
        return payloadTooLargeResponse();
      }
      const params = await context.params;
      const runId = typeof params?.runId === 'string' ? params.runId.trim() : '';
      if (!STEER_RUN_ID_PATTERN.test(runId)) {
        return errorResponse(400, 'BAD_REQUEST', 'A valid run id is required.');
      }
      const parsed = await readJsonBody(request, STEER_MAX_BODY_BYTES);
      if (!parsed.ok) {
        return errorResponse(400, 'BAD_REQUEST', 'Request body must contain valid JSON.');
      }
      const action = sanitizeSteeringAction(parsed.value);
      if (!action) {
        return errorResponse(
          400,
          'BAD_REQUEST',
          'Steering action must be one of banDomain { domain }, addHint { hint }, skipBranch { subQueryId }, stopEarly {}.',
        );
      }
      const store = getSteeringStore();
      const run = await store.get(runId);
      // Owner-scoped: hidden runs are indistinguishable from missing ones.
      if (!run || run.ownerId !== ownerId) {
        return errorResponse(404, 'NOT_FOUND', 'No such research run for this workspace.');
      }
      const updated = await store.push(runId, action);
      if (!updated) {
        return errorResponse(404, 'NOT_FOUND', 'No such research run for this workspace.');
      }
      return Response.json(
        { ok: true, runId, action: action.action, pending: updated.signals.length },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    },
    { operation: 'write' },
  );
}

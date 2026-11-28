import {
  COMPARE_SLOT_TIMEOUT_MS,
  compareModels,
  comparisonProviderConfig,
  normalizeSlotTimeout,
  validateComparisonInput,
} from '@/features/compare/compare-engine';
import { providers } from '@/lib/ai/provider-client';
import {
  ConcurrencyGuard,
  concurrencyLimitResponse,
  contentLengthExceeds,
  createRateLimiter,
  getClientKey,
  isServerProvidersEnabled,
  payloadTooLargeResponse,
  rateLimitResponse,
  readJsonBody,
} from '@/lib/ai/rate-limit';

export const COMPARE_MAX_BODY_BYTES = 64_000;
/** Maximum models per comparison request (matches the engine's 2–3 contract). */
export const MAX_COMPARE_MODELS = 3;
/**
 * Per-slot ceiling. Slots fan out concurrently, so the request resolves in
 * roughly `min(slot) … slotTimeout` plus overhead instead of summing every
 * provider's latency. Kept under typical platform limits so a stalled upstream
 * still returns the other models' answers.
 */
export const COMPARE_SLOT_BUDGET_MS = 15_000;
/** Stricter than chat (30/min): each comparison fans out to up to 3 model calls. */
export const compareRateLimiter = createRateLimiter({
  limit: 15,
  windowMs: 60_000,
  prefix: 'compare',
});
export const compareConcurrencyGuard = new ConcurrencyGuard(2);

export function resetCompareGuards(): void {
  compareRateLimiter.reset();
  compareConcurrencyGuard.reset();
}

/** Response headers shared by every compare outcome (never cacheable). */
function compareHeaders(requestId: string): Headers {
  return new Headers({
    'Cache-Control': 'no-store, max-age=0',
    'X-Kavora-Request-Id': requestId,
    'X-Kavora-Compare-Slots': String(MAX_COMPARE_MODELS),
  });
}

function errorResponse(body: unknown, status: number, requestId: string): Response {
  return Response.json(body, { status, headers: compareHeaders(requestId) });
}

/** Short, opaque per-request id used to correlate client timing with server work. */
function requestId(request: Request): string {
  const incoming = request.headers.get('x-kavora-request-id')?.trim();
  if (incoming && incoming.length <= 64 && /^[\w.:-]+$/.test(incoming)) return incoming;
  return `cmp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Optional per-slot budget override (`slotTimeoutMs`). Clamped so a client can
 * shorten its wait but can never hold the route open indefinitely.
 */
function slotBudget(payload: unknown): number {
  if (!isRecord(payload)) return COMPARE_SLOT_TIMEOUT_MS;
  const requested = payload.slotTimeoutMs;
  if (typeof requested !== 'number') return COMPARE_SLOT_TIMEOUT_MS;
  return normalizeSlotTimeout(Math.min(requested, COMPARE_SLOT_BUDGET_MS));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasByokKey(request: Request, payload: unknown): boolean {
  if (request.headers.get('x-kavora-api-key')?.trim()) return true;
  if (!isRecord(payload)) return false;
  if (typeof payload.apiKey === 'string' && payload.apiKey) return true;
  if (isRecord(payload.providerConfig) && typeof payload.providerConfig.apiKey === 'string' && payload.providerConfig.apiKey)
    return true;
  return false;
}

/**
 * Kill-switch enforcement for the compare engine (owned by Agent 4, so it
 * cannot gate server keys itself): when server providers are disabled and the
 * caller supplied no BYOK key, hide server env keys for the duration of the
 * comparison so the engine falls back to its offline path. BYOK callers are
 * unaffected. Safe under the kill switch because every server-key consumer is
 * supposed to be blocked in that state anyway.
 */
async function withServerKeysHidden<T>(fn: () => Promise<T>): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const provider of Object.values(providers)) {
    saved.set(provider.env, process.env[provider.env]);
    delete process.env[provider.env];
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

export async function POST(request: Request): Promise<Response> {
  const clientKey = getClientKey(request);
  const id = requestId(request);

  if (contentLengthExceeds(request, COMPARE_MAX_BODY_BYTES)) {
    return payloadTooLargeResponse();
  }

  const rateLimit = await compareRateLimiter.checkAsync(clientKey);
  if (!rateLimit.allowed) {
    const response = rateLimitResponse(rateLimit, 'Too many comparison requests. Please try again later.');
    response.headers.set('Cache-Control', 'no-store');
    return response;
  }

  if (!compareConcurrencyGuard.tryAcquire(clientKey)) {
    const response = concurrencyLimitResponse('Too many concurrent comparisons for this caller.');
    response.headers.set('Cache-Control', 'no-store');
    return response;
  }

  try {
    const parsed = await readJsonBody(request, COMPARE_MAX_BODY_BYTES);
    if (!parsed.ok) {
      return parsed.status === 413
        ? payloadTooLargeResponse()
        : errorResponse({ error: 'Request body must contain valid JSON.' }, 400, id);
    }
    const payload = parsed.value;

    // Explicit model-count cap before delegating to the engine validator.
    if (isRecord(payload) && Array.isArray(payload.models) && payload.models.length > MAX_COMPARE_MODELS) {
      return errorResponse(
        { error: 'Invalid comparison request.', details: `At most ${MAX_COMPARE_MODELS} models can be compared per request.` },
        400,
        id,
      );
    }

    const input = validateComparisonInput(payload);
    if (!input) {
      return errorResponse(
        {
          error: 'Invalid comparison request.',
          details: 'Provide a non-empty prompt and two or three distinct supported model IDs.',
        },
        400,
        id,
      );
    }

    let config;
    try { config = comparisonProviderConfig(payload, request.headers); }
    catch { return errorResponse({ error: 'Invalid provider configuration.' }, 400, id); }

    // One abort budget per slot: a slow provider isolates itself and the other
    // models still return inside the same request.
    const budget = slotBudget(payload);
    const run = () =>
      compareModels(input.prompt, input.models, request.signal, config, { slotTimeoutMs: budget });
    const comparison = !isServerProvidersEnabled() && !hasByokKey(request, payload)
      ? await withServerKeysHidden(run)
      : await run();
    const response = Response.json(comparison, { headers: compareHeaders(id) });
    response.headers.set('X-Kavora-Slot-Budget-Ms', String(budget));
    return response;
  } catch {
    return errorResponse({ error: 'Comparison could not be completed. Please try again.' }, 500, id);
  } finally {
    compareConcurrencyGuard.release(clientKey);
  }
}

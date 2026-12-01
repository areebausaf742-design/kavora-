import {
  isApiKey,
  isModel,
  isProvider,
  providers,
  resolveConnection,
  verifyConnection,
  type Connection,
  type Verification,
} from '@/lib/ai/provider-client';
import {
  contentLengthExceeds,
  createRateLimiter,
  getClientKey,
  isServerProvidersEnabled,
  payloadTooLargeResponse,
  rateLimitPolicy,
  rateLimitResponse,
  readJsonBody,
} from '@/lib/ai/rate-limit';

export const VERIFY_MAX_BODY_BYTES = 16_000;
/**
 * Upstream probe ceiling. The provider client already caps a verification call
 * at 8s; this outer budget guarantees the route answers fast even if a network
 * stack ignores the inner signal, so the Provider Hub never shows a dead spinner.
 */
export const VERIFY_PROBE_TIMEOUT_MS = 8_500;
export const verifyRateLimiter = createRateLimiter({
  limit: 20,
  windowMs: 60_000,
  prefix: 'providers-verify',
  ...rateLimitPolicy(),
});

export function resetVerifyGuards(): void {
  verifyRateLimiter.reset();
}

/** Structured, user-safe contract shared by every verify outcome. */
export interface VerifyResponse extends Verification {
  checkedAt: string;
  durationMs: number;
}

/** Never cacheable: a verification answer is specific to one key and moment. */
function verifyHeaders(): Headers {
  return new Headers({ 'Cache-Control': 'no-store, max-age=0' });
}

function respond(result: VerifyResponse, status = 200): Response {
  return Response.json(result, { status, headers: verifyHeaders() });
}

/**
 * Run the upstream probe inside one hard budget. A stalled provider resolves to
 * a sanitized `local-fallback` result instead of holding the request open.
 */
async function probeWithinBudget(
  connection: Connection,
  signal: AbortSignal,
): Promise<{ result: Verification; timedOut: boolean }> {
  const controller = new AbortController();
  const forward = () => controller.abort(signal.reason);
  if (signal.aborted) forward();
  else signal.addEventListener('abort', forward, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      controller.abort(new DOMException('Verification timed out.', 'TimeoutError'));
      resolve('timeout');
    }, VERIFY_PROBE_TIMEOUT_MS);
  });
  try {
    const outcome = await Promise.race([
      verifyConnection(connection, controller.signal),
      budget,
    ]);
    if (outcome === 'timeout') {
      return {
        timedOut: true,
        result: {
          valid: false,
          provider: connection.provider,
          mode: 'local-fallback',
          latencyMs: VERIFY_PROBE_TIMEOUT_MS,
          message: 'The provider did not respond in time. Check the key and try again.',
        },
      };
    }
    return { result: outcome, timedOut: false };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    signal.removeEventListener('abort', forward);
    if (!controller.signal.aborted) controller.abort();
  }
}

export async function POST(request: Request): Promise<Response> {
  if (contentLengthExceeds(request, VERIFY_MAX_BODY_BYTES)) {
    return payloadTooLargeResponse();
  }

  const rateLimit = await verifyRateLimiter.checkAsync(getClientKey(request));
  if (!rateLimit.allowed) {
    const response = rateLimitResponse(rateLimit, 'Too many verification requests. Please try again later.');
    response.headers.set('Cache-Control', 'no-store');
    return response;
  }

  const start = performance.now();
  const finish = (result: Verification): VerifyResponse => ({
    ...result,
    durationMs: Math.round(performance.now() - start),
    checkedAt: new Date().toISOString(),
  });
  const local = (
    provider: string,
    message: string,
    mode: Verification['mode'] = 'local-fallback',
  ): VerifyResponse =>
    finish({
      valid: mode === 'server-env',
      provider,
      mode,
      message,
      latencyMs: Math.round(performance.now() - start),
    });

  const parsed = await readJsonBody(request, VERIFY_MAX_BODY_BYTES);
  const body: unknown = parsed.ok ? parsed.value : null;
  if (!parsed.ok && parsed.status === 413) return payloadTooLargeResponse();
  const { provider, model, apiKey } = (body ?? {}) as Record<string, unknown>;
  if (
    !isProvider(provider) ||
    (model !== undefined && !isModel(model)) ||
    (apiKey !== undefined && apiKey !== '' && !isApiKey(apiKey))
  ) {
    return respond(
      local(
        isProvider(provider) ? provider : 'unknown',
        'Enter a supported provider and a valid model and key.',
      ),
      400,
    );
  }
  const selectedModel = typeof model === 'string' ? model : providers[provider].models[0];
  if (isApiKey(apiKey)) {
    const probe = await probeWithinBudget({ provider, model: selectedModel, apiKey }, request.signal);
    return respond(finish(probe.result));
  }
  // Kill switch: never report (or imply use of) a server key when disabled.
  // BYOK verification above is unaffected.
  if (!isServerProvidersEnabled()) {
    return respond(
      local(provider, 'Server providers are disabled. Add your own key to connect.'),
    );
  }
  return respond(
    resolveConnection(new Headers(), provider)
      ? local(provider, 'Server key is configured; upstream access was not tested.', 'server-env')
      : local(provider, 'No server key is configured. Add your own key to connect.'),
  );
}

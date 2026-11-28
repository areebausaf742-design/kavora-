import {
  isApiKey,
  isModel,
  isProvider,
  providers,
  resolveConnection,
  verifyConnection,
  type Verification,
} from '@/lib/ai/provider-client';
import {
  contentLengthExceeds,
  createRateLimiter,
  getClientKey,
  isServerProvidersEnabled,
  payloadTooLargeResponse,
  rateLimitResponse,
  readJsonBody,
} from '@/lib/ai/rate-limit';

export const VERIFY_MAX_BODY_BYTES = 16_000;
export const verifyRateLimiter = createRateLimiter({
  limit: 20,
  windowMs: 60_000,
  prefix: 'providers-verify',
});

export function resetVerifyGuards(): void {
  verifyRateLimiter.reset();
}

export async function POST(request: Request): Promise<Response> {
  if (contentLengthExceeds(request, VERIFY_MAX_BODY_BYTES)) {
    return payloadTooLargeResponse();
  }

  const rateLimit = await verifyRateLimiter.checkAsync(getClientKey(request));
  if (!rateLimit.allowed) {
    return rateLimitResponse(rateLimit, 'Too many verification requests. Please try again later.');
  }

  const start = performance.now();
  const respond = (result: Verification, status = 200) =>
    Response.json(result, { status, headers: { 'Cache-Control': 'no-store' } });
  const result = (
    provider: string,
    message: string,
    mode: Verification['mode'] = 'local-fallback',
  ): Verification => ({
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
      result(
        isProvider(provider) ? provider : 'unknown',
        'Enter a supported provider and a valid model and key.',
      ),
      400,
    );
  }
  const selectedModel = typeof model === 'string' ? model : providers[provider].models[0];
  if (isApiKey(apiKey))
    return respond(
      await verifyConnection({ provider, model: selectedModel, apiKey }, request.signal),
    );
  // Kill switch: never report (or imply use of) a server key when disabled.
  // BYOK verification above is unaffected.
  if (!isServerProvidersEnabled()) {
    return respond(
      result(provider, 'Server providers are disabled. Add your own key to connect.'),
    );
  }
  return respond(
    resolveConnection(new Headers(), provider)
      ? result(provider, 'Server key is configured; upstream access was not tested.', 'server-env')
      : result(provider, 'No server key is configured. Add your own key to connect.'),
  );
}

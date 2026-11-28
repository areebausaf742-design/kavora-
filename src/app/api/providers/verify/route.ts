import {
  isApiKey,
  isModel,
  isProvider,
  providers,
  resolveConnection,
  verifyConnection,
  type Verification,
} from '@/lib/ai/provider-client';

export async function POST(request: Request): Promise<Response> {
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
  const body: unknown = await request.json().catch(() => null);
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
  return respond(
    resolveConnection(new Headers(), provider)
      ? result(provider, 'Server key is configured; upstream access was not tested.', 'server-env')
      : result(provider, 'No server key is configured. Add your own key to connect.'),
  );
}

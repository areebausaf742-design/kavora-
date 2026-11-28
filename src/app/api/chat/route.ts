import {
  buildEnhancedSystemPrompt,
  isVisualEnhancementEnabled,
  latestUserMessage,
  prepareVisualContext,
  trimRedundantContext,
  withGuaranteedVisualStream,
  type ResolvedVisual,
} from '@/lib/ai/answer-enhancer';
import { createChatStream, isDefaultLiveEnabled } from '@/lib/ai/engine';
import { providers, resolveBuiltInLiveModel } from '@/lib/ai/provider-client';
import {
  chatRateLimiter,
  contentLengthExceeds,
  getClientKey,
  isServerProvidersEnabled,
  payloadTooLargeResponse,
  rateLimitResponse,
  readJsonBody,
  withRateLimitHeaders,
} from '@/lib/ai/rate-limit';
import { webSearchRateLimiter } from '@/server/search/web-search';
import { validateChatRequest, type ValidatedChatRequest } from '@/lib/ai/validation';
import type { ValidationIssue } from '@/lib/ai/types';

export const CHAT_MAX_BODY_BYTES = 512_000;

function jsonError(message: string, errors?: ValidationIssue[]): Response {
  return Response.json(
    {
      error: {
        code: 'VALIDATION_ERROR',
        message,
        ...(errors ? { details: errors } : {}),
      },
    },
    { status: 400, headers: { 'Cache-Control': 'no-store' } },
  );
}

/**
 * When `KAVORA_SERVER_PROVIDERS=off`, block fetches to server provider bases
 * so the engine cannot spend server keys (it falls back to the local
 * synthesizer). BYOK and the keyless built-in lane are unaffected. The engine
 * itself is outside this agent's ownership, so the gate lives here.
 */
function serverProviderBlockingFetch(): typeof fetch {
  const blockedBases = Object.values(providers).map((provider) => provider.base);
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (blockedBases.some((base) => url.startsWith(base))) {
      throw new Error('Server providers are disabled.');
    }
    return globalThis.fetch(input, init);
  }) as typeof fetch;
}

/**
 * Resolve a verified reference photo for explanatory questions ("What is
 * Jupiter?"). Non-visual turns return `null` before any network work, and
 * web-search turns keep their own grounding lane untouched. Bounded by the
 * enhancer's 1200ms timeout and in-memory LRU, so repeat topics cost 0ms.
 */
async function resolveTurnVisual(
  request: ValidatedChatRequest,
  signal: AbortSignal,
): Promise<ResolvedVisual | null> {
  if (request.webSearch || !isVisualEnhancementEnabled()) return null;
  const latest = latestUserMessage(request.messages);
  if (!latest) return null;
  try {
    const context = await prepareVisualContext(latest, { signal });
    return context?.visual ?? null;
  } catch {
    // A missing photo must never block an answer.
    return null;
  }
}

export async function POST(request: Request): Promise<Response> {
  const clientKey = getClientKey(request);

  // 413 before parsing, then the rate limit, then the bounded read/parse.
  if (contentLengthExceeds(request, CHAT_MAX_BODY_BYTES)) {
    return payloadTooLargeResponse();
  }

  const rateLimit = await chatRateLimiter.checkAsync(clientKey);
  const headers = new Headers();
  withRateLimitHeaders(headers, rateLimit);

  if (!rateLimit.allowed) {
    const response = rateLimitResponse(
      rateLimit,
      'Too many chat requests. Please try again after the rate-limit window resets.',
    );
    response.headers.set('Cache-Control', 'no-store');
    return response;
  }

  const parsed = await readJsonBody(request, CHAT_MAX_BODY_BYTES);
  if (!parsed.ok) {
    if (parsed.status === 413) return payloadTooLargeResponse();
    return jsonError('Request body must contain valid JSON.', [
      {
        path: '',
        code: 'invalid_json',
        message: 'Request body must contain valid JSON.',
      },
    ]);
  }
  const payload = parsed.value;

  const validation = validateChatRequest(payload, request.headers);
  if (!validation.success) {
    return jsonError('Request validation failed.', validation.errors);
  }

  if (validation.data.webSearch) {
    // Web searches cost provider quota, so they get their own budget on top of the chat limit.
    const searchLimit = await webSearchRateLimiter.checkAsync(clientKey);
    if (!searchLimit.allowed) {
      const response = rateLimitResponse(
        searchLimit,
        'Too many web searches. Please wait before searching again.',
      );
      response.headers.set('Cache-Control', 'no-store');
      return response;
    }
  }

  // Verified reference photo for explanatory turns; null (and free) otherwise.
  const visual = await resolveTurnVisual(validation.data, request.signal);

  headers.set('Content-Type', 'text/event-stream; charset=utf-8');
  headers.set('Cache-Control', 'no-store, no-transform');
  headers.set('X-Accel-Buffering', 'no');
  // Advertise the keyless default lane so clients can show it without a probe.
  headers.set(
    'X-Kavora-Default-Live',
    isDefaultLiveEnabled(request.headers)
      ? (resolveBuiltInLiveModel(request.headers) ?? '1')
      : 'off',
  );
  if (visual) headers.set('X-Kavora-Visual', `wikipedia:${encodeURIComponent(visual.title)}`);

  const hasByok = Boolean(
    validation.data.providerConfig?.apiKey || request.headers.get('x-kavora-api-key')?.trim(),
  );
  const fetchImpl =
    !isServerProvidersEnabled() && !hasByok ? serverProviderBlockingFetch() : undefined;

  // Fast path: trim redundant historical whitespace before the prompt is built,
  // then add Kavora's answer-craft directives (and the verified-photo
  // instruction) to the server-owned system context.
  const enhancedRequest: ValidatedChatRequest = {
    ...validation.data,
    messages: trimRedundantContext(validation.data.messages),
    systemInstructions: [
      validation.data.systemInstructions,
      buildEnhancedSystemPrompt('', { visual }),
    ]
      .filter((section): section is string => Boolean(section && section.trim()))
      .join('\n\n'),
  };

  const stream = createChatStream(enhancedRequest, {
    signal: request.signal,
    headers: request.headers,
    fetchImpl,
  });

  // Resolution order per turn: BYOK headers/body -> server env keys ->
  // built-in keyless live model -> local ReAct synthesizer fallback.
  return new Response(withGuaranteedVisualStream(stream, visual), {
    status: 200,
    headers,
  });
}

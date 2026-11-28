import { createChatStream, isDefaultLiveEnabled } from '@/lib/ai/engine';
import { resolveBuiltInLiveModel } from '@/lib/ai/provider-client';
import { checkRateLimit } from '@/lib/ai/rate-limit';
import { webSearchRateLimiter } from '@/server/search/web-search';
import { validateChatRequest } from '@/lib/ai/validation';
import type { ValidationIssue } from '@/lib/ai/types';

function jsonError(message: string, errors?: ValidationIssue[]): Response {
  return Response.json(
    {
      error: {
        code: 'VALIDATION_ERROR',
        message,
        ...(errors ? { details: errors } : {}),
      },
    },
    { status: 400 },
  );
}

function getClientKey(request: Request): string {
  const forwardedFor = request.headers.get('x-forwarded-for');
  const forwardedClient = forwardedFor?.split(',')[0]?.trim();
  return (
    forwardedClient ||
    request.headers.get('x-real-ip')?.trim() ||
    request.headers.get('cf-connecting-ip')?.trim() ||
    'anonymous'
  );
}

function withRateLimitHeaders(headers: Headers, limit: number, remaining: number, resetAt: number) {
  headers.set('X-RateLimit-Limit', String(limit));
  headers.set('X-RateLimit-Remaining', String(remaining));
  headers.set('X-RateLimit-Reset', String(Math.ceil(resetAt / 1000)));
}

export async function POST(request: Request): Promise<Response> {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return jsonError('Request body must contain valid JSON.', [
      {
        path: '',
        code: 'invalid_json',
        message: 'Request body must contain valid JSON.',
      },
    ]);
  }

  const validation = validateChatRequest(payload, request.headers);
  if (!validation.success) {
    return jsonError('Request validation failed.', validation.errors);
  }

  const rateLimit = checkRateLimit(getClientKey(request));
  const headers = new Headers();
  withRateLimitHeaders(headers, rateLimit.limit, rateLimit.remaining, rateLimit.resetAt);

  if (!rateLimit.allowed) {
    headers.set('Retry-After', String(Math.max(1, Math.ceil(rateLimit.retryAfterMs / 1000))));
    headers.set('Content-Type', 'application/json; charset=utf-8');
    return Response.json(
      {
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many chat requests. Please try again after the rate-limit window resets.',
          resetAt: rateLimit.resetAt,
        },
      },
      { status: 429, headers },
    );
  }

  if (validation.data.webSearch) {
    // Web searches cost provider quota, so they get their own budget on top of the chat limit.
    const searchLimit = webSearchRateLimiter.check(getClientKey(request));
    if (!searchLimit.allowed) {
      headers.set('Retry-After', String(Math.max(1, Math.ceil(searchLimit.retryAfterMs / 1000))));
      headers.set('Content-Type', 'application/json; charset=utf-8');
      return Response.json(
        {
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many web searches. Please wait before searching again.',
            resetAt: searchLimit.resetAt,
          },
        },
        { status: 429, headers },
      );
    }
  }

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

  // Resolution order per turn: BYOK headers/body -> server env keys ->
  // built-in keyless live model -> local ReAct synthesizer fallback.
  return new Response(
    createChatStream(validation.data, { signal: request.signal, headers: request.headers }),
    {
      status: 200,
      headers,
    },
  );
}

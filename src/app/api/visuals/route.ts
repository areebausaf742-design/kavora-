import {
  checkRateLimitAsync,
  getClientKey,
  rateLimitResponse,
  withRateLimitHeaders,
} from '@/lib/ai/rate-limit';
import {
  extractVisualSubject,
  fetchEntityVisuals,
  isVisualCached,
} from '@/lib/visuals/entity-photo-fetcher';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const MAX_QUERY_LENGTH = 200;

function validationError(message: string): Response {
  return Response.json(
    { error: { code: 'VALIDATION_ERROR', message } },
    { status: 400, headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function GET(request: Request): Promise<Response> {
  const clientKey = getClientKey(request);

  const rateLimit = await checkRateLimitAsync(clientKey);
  if (!rateLimit.allowed) {
    const response = rateLimitResponse(
      rateLimit,
      'Too many visual requests. Please try again after the rate-limit window resets.',
    );
    response.headers.set('Cache-Control', 'no-store');
    return response;
  }

  const url = new URL(request.url);
  const rawQuery = url.searchParams.get('q');
  const query = rawQuery?.trim() ?? '';

  if (!query || query.length < 1 || query.length > MAX_QUERY_LENGTH) {
    return validationError(
      'Query parameter "q" is required and must be between 1 and 200 characters.',
    );
  }

  try {
    const subject = extractVisualSubject(query);
    const cached = subject ? isVisualCached(subject) : false;
    const visuals = await fetchEntityVisuals(query, { signal: request.signal });

    const headers = new Headers({
      'Cache-Control': 'public, max-age=300',
    });
    withRateLimitHeaders(headers, rateLimit);

    return Response.json({ visuals, subject, cached }, { status: 200, headers });
  } catch {
    return Response.json(
      { error: { code: 'INTERNAL_ERROR', message: 'Failed to fetch visuals.' } },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}

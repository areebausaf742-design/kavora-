import { synthesizeResearch, validateResearchRequest } from '@/features/research/research-engine';
import {
  contentLengthExceeds,
  createRateLimiter,
  getClientKey,
  payloadTooLargeResponse,
  rateLimitResponse,
  readJsonBody,
} from '@/lib/ai/rate-limit';

export const RESEARCH_MAX_BODY_BYTES = 256_000;
export const researchRateLimiter = createRateLimiter({
  limit: 20,
  windowMs: 60_000,
  prefix: 'research',
});

export function resetResearchGuards(): void {
  researchRateLimiter.reset();
}

export async function POST(request: Request): Promise<Response> {
  if (contentLengthExceeds(request, RESEARCH_MAX_BODY_BYTES)) {
    return payloadTooLargeResponse();
  }

  const rateLimit = await researchRateLimiter.checkAsync(getClientKey(request));
  if (!rateLimit.allowed) {
    const response = rateLimitResponse(rateLimit, 'Too many research requests. Please try again later.');
    response.headers.set('Cache-Control', 'no-store');
    return response;
  }

  const parsed = await readJsonBody(request, RESEARCH_MAX_BODY_BYTES);
  if (!parsed.ok) {
    if (parsed.status === 413) return payloadTooLargeResponse();
    return Response.json(
      { error: 'Request body must contain valid JSON.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  const payload = parsed.value;

  const validation = validateResearchRequest(payload);
  if (!validation.success) {
    return Response.json(
      {
        error: 'Invalid research request.',
        details: validation.errors,
      },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  try {
    const result = synthesizeResearch(validation.data);
    return Response.json(result, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch {
    return Response.json(
      { error: 'Research synthesis could not be completed. Please try again.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}

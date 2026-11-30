import { z } from 'zod';
import { createRateLimiter, rateLimitResponse, withRateLimitHeaders, readJsonBody } from '@/lib/ai/rate-limit';
import { getOwner, withGuestCookie } from '@/server/settings/owner';
import { createMemory, listMemories } from '@/server/settings/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const memoriesRateLimiter = createRateLimiter({
  prefix: 'memories',
  limit: 60,
  windowMs: 60_000,
});

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

const createMemorySchema = z.strictObject({
  text: z.string(),
  source: z.string().max(50).optional(),
});

/** GET /api/memories — list the owner's memories. */
export async function GET(request: Request): Promise<Response> {
  let owner;
  try {
    owner = await getOwner(request);
  } catch {
    return Response.json(
      { error: { code: 'STORAGE_UNAVAILABLE', message: 'Memories could not be loaded.' } },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const rateLimit = await memoriesRateLimiter.checkAsync(owner.id);
  const headers = new Headers(NO_STORE_HEADERS);
  withRateLimitHeaders(headers, rateLimit);
  if (!rateLimit.allowed) {
    const response = rateLimitResponse(
      rateLimit,
      'Too many memory requests. Please try again after the rate-limit window resets.',
    );
    response.headers.set('Cache-Control', 'no-store');
    return withGuestCookie(response, owner);
  }

  let memories;
  try {
    memories = await listMemories(owner.id);
  } catch {
    return withGuestCookie(
      Response.json(
        { error: { code: 'STORAGE_UNAVAILABLE', message: 'Memories could not be loaded.' } },
        { status: 503, headers },
      ),
      owner,
    );
  }
  return withGuestCookie(
    Response.json(
      {
        memories: memories.map((m) => ({
          id: m.id,
          text: m.text,
          source: m.source,
          createdAt: m.createdAt,
        })),
      },
      { headers },
    ),
    owner,
  );
}

/**
 * POST /api/memories — create a memory.
 * Trims, requires 1..500 chars, max 200 per owner (`invalid_input` beyond
 * that), and silently returns the existing memory with 200 on exact
 * duplicates.
 */
export async function POST(request: Request): Promise<Response> {
  let owner;
  try {
    owner = await getOwner(request);
  } catch {
    return Response.json(
      { error: { code: 'STORAGE_UNAVAILABLE', message: 'Memory could not be saved right now.' } },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const rateLimit = await memoriesRateLimiter.checkAsync(owner.id);
  const headers = new Headers(NO_STORE_HEADERS);
  withRateLimitHeaders(headers, rateLimit);
  if (!rateLimit.allowed) {
    const response = rateLimitResponse(
      rateLimit,
      'Too many memory requests. Please try again after the rate-limit window resets.',
    );
    response.headers.set('Cache-Control', 'no-store');
    return withGuestCookie(response, owner);
  }

  const body = await readJsonBody(request, 8 * 1024);
  if (!body.ok) {
    return withGuestCookie(
      Response.json(
        { error: { code: body.status === 413 ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR', message: body.message } },
        { status: body.status, headers },
      ),
      owner,
    );
  }

  const parsed = createMemorySchema.safeParse(body.value);
  if (!parsed.success) {
    return withGuestCookie(
      Response.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid memory payload.',
            details: parsed.error.issues.map((issue) => ({
              path: issue.path.join('.'),
              code: issue.code,
              message: issue.message,
            })),
          },
        },
        { status: 400, headers },
      ),
      owner,
    );
  }

  const text = parsed.data.text.trim();
  if (text.length < 1 || text.length > 500) {
    return withGuestCookie(
      Response.json(
        { error: { code: 'invalid_input', message: 'Memory text must be 1 to 500 characters.' } },
        { status: 400, headers },
      ),
      owner,
    );
  }
  const source = (parsed.data.source ?? 'user').trim() || 'user';

  let existing;
  try {
    existing = await listMemories(owner.id);
  } catch {
    return withGuestCookie(
      Response.json(
        { error: { code: 'STORAGE_UNAVAILABLE', message: 'Memory could not be saved right now.' } },
        { status: 503, headers },
      ),
      owner,
    );
  }

  const duplicate = existing.find((m) => m.text === text);
  if (duplicate) {
    return withGuestCookie(
      Response.json(
        {
          memory: {
            id: duplicate.id,
            text: duplicate.text,
            source: duplicate.source,
            createdAt: duplicate.createdAt,
          },
        },
        { headers },
      ),
      owner,
    );
  }

  if (existing.length >= 200) {
    return withGuestCookie(
      Response.json(
        { error: { code: 'invalid_input', message: 'Memory limit reached.' } },
        { status: 400, headers },
      ),
      owner,
    );
  }

  let created;
  try {
    created = await createMemory(owner.id, text, source);
  } catch {
    return withGuestCookie(
      Response.json(
        { error: { code: 'STORAGE_UNAVAILABLE', message: 'Memory could not be saved right now.' } },
        { status: 503, headers },
      ),
      owner,
    );
  }
  return withGuestCookie(
    Response.json(
      {
        memory: {
          id: created.id,
          text: created.text,
          source: created.source,
          createdAt: created.createdAt,
        },
      },
      { status: 201, headers },
    ),
    owner,
  );
}

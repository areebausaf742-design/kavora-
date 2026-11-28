import { ragStore, type QueryOptions } from '@/server/rag/hybrid-retriever';
import { getOwner, withOwnerCookie } from '@/server/identity/owner';
import { checkRateLimit } from '@/lib/ai/rate-limit';

export const runtime = 'nodejs';

const MAX_BODY_BYTES = 100_000;

export async function POST(request: Request): Promise<Response> {
  let owner: { ownerId: string; setCookie: string | null };
  try {
    owner = await getOwner(request);
  } catch {
    return Response.json({ error: 'Owner secret not configured.' }, { status: 503 });
  }
  const rate = checkRateLimit(owner.ownerId);
  if (!rate.allowed) {
    const response = Response.json({ error: 'Rate limit exceeded.' }, { status: 429, headers: { 'Retry-After': String(Math.ceil(rate.retryAfterMs / 1000)) } });
    return withOwnerCookie(response, owner);
  }
  const contentLength = request.headers.get('content-length');
  if (contentLength !== null) {
    const n = Number(contentLength);
    if (Number.isFinite(n) && n > MAX_BODY_BYTES) {
      return withOwnerCookie(Response.json({ error: 'Request body too large.' }, { status: 413 }), owner);
    }
  }
  let text: string;
  try {
    text = await request.text();
  } catch {
    return withOwnerCookie(Response.json({ error: 'Invalid request body.' }, { status: 400 }), owner);
  }
  if (text.length > MAX_BODY_BYTES) {
    return withOwnerCookie(Response.json({ error: 'Request body too large.' }, { status: 413 }), owner);
  }
  let payload: unknown;
  try { payload = JSON.parse(text); } catch { return withOwnerCookie(Response.json({ error: 'Invalid JSON.' }, { status: 400 }), owner); }
  if (!payload || typeof payload !== 'object') return withOwnerCookie(Response.json({ error: 'Invalid request.' }, { status: 400 }), owner);
  const data = payload as Record<string, unknown>;
  if (typeof data.query !== 'string' || !data.query.trim() || data.query.length > 10_000 ||
      (data.topK !== undefined && (!Number.isInteger(data.topK) || (data.topK as number) < 1 || (data.topK as number) > 100)) ||
      (data.maxTokens !== undefined && (!Number.isInteger(data.maxTokens) || (data.maxTokens as number) < 1 || (data.maxTokens as number) > 100000)) ||
      (data.category !== undefined && typeof data.category !== 'string') ||
      (data.useMMR !== undefined && typeof data.useMMR !== 'boolean')) {
    return withOwnerCookie(Response.json({ error: 'Invalid query or options.' }, { status: 400 }), owner);
  }
  await ragStore.ensureHydrated(owner.ownerId);
  const options: QueryOptions = { ownerId: owner.ownerId };
  if (data.topK !== undefined) options.topK = data.topK as number;
  if (data.maxTokens !== undefined) options.maxTokens = data.maxTokens as number;
  if (data.category !== undefined) options.category = data.category as string;
  if (data.useMMR !== undefined) options.useMMR = data.useMMR as boolean;
  const result = ragStore.query(data.query, options);
  const prefix = `${owner.ownerId}:`;
  const encodedPrefix = encodeURIComponent(prefix);
  if (result.chunks.some((chunk) => chunk.documentId.startsWith(prefix))) {
    result.chunks = result.chunks.map((chunk) => ({
      ...chunk,
      id: chunk.id.startsWith(prefix) ? chunk.id.slice(prefix.length) : chunk.id,
      documentId: chunk.documentId.startsWith(prefix) ? chunk.documentId.slice(prefix.length) : chunk.documentId,
      anchor: chunk.anchor.replaceAll(encodedPrefix, ''),
    }));
    result.context = result.context.replaceAll(encodedPrefix, '');
  }
  const response = Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
  return withOwnerCookie(response, owner);
}

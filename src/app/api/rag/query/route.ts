import { crossOriginRejectionResponse, isCrossOriginBrowserRequest } from '@/lib/same-origin';
import { ragStore, RagPersistenceError, type QueryOptions } from '@/server/rag/hybrid-retriever';
import { getOwner, withOwnerCookie } from '@/server/identity/owner';
import { checkRateLimitAsync, getClientKey, rateLimitResponse } from '@/lib/ai/rate-limit';

export const runtime = 'nodejs';

const MAX_BODY_BYTES = 100_000;

function syncDisabled(): boolean {
  return process.env.KAVORA_MEMORY_SERVER_SYNC !== 'on' && process.env.NEXT_PUBLIC_KAVORA_MEMORY_SERVER_SYNC !== 'on';
}

export async function POST(request: Request): Promise<Response> {
  if (isCrossOriginBrowserRequest(request)) return crossOriginRejectionResponse();
  const ipLimit = await checkRateLimitAsync(`rag:ip:${getClientKey(request)}`);
  if (!ipLimit.allowed) return rateLimitResponse(ipLimit);
  let owner: { ownerId: string; setCookie: string | null };
  try {
    owner = await getOwner(request);
  } catch {
    return Response.json(
      {
        error: {
          code: 'OWNER_IDENTITY_UNAVAILABLE',
          message: 'Owner identity is not configured on this server.',
        },
      },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  const ownerLimit = await checkRateLimitAsync(`rag:owner:${owner.ownerId}`);
  if (!ownerLimit.allowed) return withOwnerCookie(rateLimitResponse(ownerLimit), owner);
  if (syncDisabled()) {
    return withOwnerCookie(Response.json({ error: 'RAG server synchronization is disabled.', code: 'RAG_SERVER_SYNC_DISABLED' }, { status: 403 }), owner);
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
  try {
    await ragStore.ensureHydrated(owner.ownerId);
  } catch (error) {
    const unavailable = error instanceof RagPersistenceError && error.code === 'PERSISTENCE_UNAVAILABLE';
    const code = error instanceof RagPersistenceError ? error.code : 'DATABASE_READ_FAILED';
    return withOwnerCookie(Response.json({
      error: unavailable ? 'Durable RAG persistence is unavailable' : 'RAG data could not be loaded safely.',
      code: unavailable ? 'PERSISTENCE_UNAVAILABLE' : code,
    }, { status: 503 }), owner);
  }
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

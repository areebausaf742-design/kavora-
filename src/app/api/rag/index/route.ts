import { ragStore, RagPersistenceError, type Document } from '@/server/rag/hybrid-retriever';
import { getOwner, withOwnerCookie } from '@/server/identity/owner';
import { checkRateLimitAsync, getClientKey, rateLimitResponse } from '@/lib/ai/rate-limit';

export const runtime = 'nodejs';

const MAX_BODY_BYTES = 2_000_000;
const MAX_DOCS = 200;
const MAX_CONTENT_CHARS = 100_000;
const MAX_TOTAL_CHARS = 1_000_000;

function jsonWithOwner(body: unknown, init: { status?: number; headers?: Record<string, string> }, owner: { setCookie: string | null }): Response {
  const headers = new Headers(init.headers ?? {});
  headers.set('Cache-Control', 'no-store');
  const response = Response.json(body, { status: init.status ?? 200, headers });
  return withOwnerCookie(response, owner);
}

async function readJsonWithLimits(request: Request): Promise<{ payload?: unknown; error?: Response }> {
  const contentLength = request.headers.get('content-length');
  if (contentLength !== null) {
    const n = Number(contentLength);
    if (Number.isFinite(n) && n > MAX_BODY_BYTES) {
      return { error: Response.json({ error: 'Request body too large.' }, { status: 413 }) };
    }
  }
  let text: string;
  try {
    text = await request.text();
  } catch {
    return { error: Response.json({ error: 'Invalid request body.' }, { status: 400 }) };
  }
  if (text.length > MAX_BODY_BYTES) {
    return { error: Response.json({ error: 'Request body too large.' }, { status: 413 }) };
  }
  try {
    return { payload: JSON.parse(text) };
  } catch {
    return { error: Response.json({ error: 'Invalid JSON.' }, { status: 400 }) };
  }
}

function syncDisabled(): boolean {
  return process.env.KAVORA_MEMORY_SERVER_SYNC !== 'on' && process.env.NEXT_PUBLIC_KAVORA_MEMORY_SERVER_SYNC !== 'on';
}

async function checkIpRateLimit(request: Request): Promise<Response | null> {
  const result = await checkRateLimitAsync(`rag:ip:${getClientKey(request)}`);
  return result.allowed ? null : rateLimitResponse(result);
}

async function checkOwnerRateLimit(ownerId: string): Promise<Response | null> {
  const result = await checkRateLimitAsync(`rag:owner:${ownerId}`);
  return result.allowed ? null : rateLimitResponse(result);
}

function persistenceFailure(error: unknown, owner: { setCookie: string | null }): Response {
  const unavailable = error instanceof RagPersistenceError && error.code === 'PERSISTENCE_UNAVAILABLE';
  const body = unavailable
    ? { error: 'Durable RAG persistence is unavailable', code: 'PERSISTENCE_UNAVAILABLE' }
    : { error: 'RAG persistence failed.', code: error instanceof RagPersistenceError ? error.code : 'PERSISTENCE_FAILED' };
  const status = unavailable || (error instanceof RagPersistenceError && error.code === 'DATABASE_READ_FAILED') ? 503 : 500;
  return jsonWithOwner(body, { status }, owner);
}

export async function POST(request: Request): Promise<Response> {
  const ipLimited = await checkIpRateLimit(request);
  if (ipLimited) return ipLimited;
  let owner: { ownerId: string; setCookie: string | null };
  try {
    owner = await getOwner(request);
  } catch {
    return Response.json({ error: 'Owner secret not configured.' }, { status: 503 });
  }
  const ownerLimited = await checkOwnerRateLimit(owner.ownerId);
  if (ownerLimited) return withOwnerCookie(ownerLimited, owner);
  if (syncDisabled()) return jsonWithOwner({ error: 'RAG server synchronization is disabled.', code: 'RAG_SERVER_SYNC_DISABLED' }, { status: 403 }, owner);
  const { payload, error } = await readJsonWithLimits(request);
  if (error) return withOwnerCookie(error, owner);
  if (!payload || typeof payload !== 'object' || !('documents' in payload) || !Array.isArray(payload.documents)) {
    return jsonWithOwner({ error: 'A documents array is required.' }, { status: 400 }, owner);
  }
  const docs: unknown[] = payload.documents;
  if (docs.length > MAX_DOCS) {
    return jsonWithOwner({ error: 'Too many documents.' }, { status: 413 }, owner);
  }
  const ids = new Set<string>();
  let totalChars = 0;
  for (const value of docs) {
    if (!value || typeof value !== 'object') return jsonWithOwner({ error: 'Invalid document.' }, { status: 400 }, owner);
    const doc = value as Record<string, unknown>;
    if (typeof doc.title !== 'string' || !doc.title.trim() || typeof doc.content !== 'string' || !doc.content.trim() ||
        (doc.id !== undefined && (typeof doc.id !== 'string' || !doc.id.trim() || ids.has(doc.id))) ||
        (doc.category !== undefined && typeof doc.category !== 'string')) {
      return jsonWithOwner({ error: 'Invalid document or duplicate ID.' }, { status: 400 }, owner);
    }
    if (typeof doc.content === 'string') {
      if (doc.content.length > MAX_CONTENT_CHARS) return jsonWithOwner({ error: 'Document content too large.' }, { status: 413 }, owner);
      totalChars += doc.content.length;
    }
    if (typeof doc.id === 'string') ids.add(doc.id);
  }
  if (totalChars > MAX_TOTAL_CHARS) {
    return jsonWithOwner({ error: 'Total document content too large.' }, { status: 413 }, owner);
  }
  const documents = docs as Document[];
  try {
    const result = await ragStore.replaceForOwnerAndPersist(owner.ownerId, documents);
    if (!result.persisted && process.env.NODE_ENV === 'production') {
      return persistenceFailure(new RagPersistenceError('PERSISTENCE_UNAVAILABLE', 'Durable RAG persistence is unavailable.'), owner);
    }
    return jsonWithOwner({ documentsIndexed: result.documentsIndexed, chunksIndexed: result.chunksIndexed, vectorIndex: result.vectorIndex, deleted: result.deleted, persisted: result.persisted, durable: result.persisted, mode: result.persisted ? 'supabase' : 'memory-only' }, { status: 200 }, owner);
  } catch (error) {
    return persistenceFailure(error, owner);
  }
}

export async function DELETE(request: Request): Promise<Response> {
  const ipLimited = await checkIpRateLimit(request);
  if (ipLimited) return ipLimited;
  let owner: { ownerId: string; setCookie: string | null };
  try {
    owner = await getOwner(request);
  } catch {
    return Response.json({ error: 'Owner secret not configured.' }, { status: 503 });
  }
  const ownerLimited = await checkOwnerRateLimit(owner.ownerId);
  if (ownerLimited) return withOwnerCookie(ownerLimited, owner);
  if (syncDisabled()) return jsonWithOwner({ error: 'RAG server synchronization is disabled.', code: 'RAG_SERVER_SYNC_DISABLED' }, { status: 403 }, owner);
  const { payload, error } = await readJsonWithLimits(request);
  if (error) return withOwnerCookie(error, owner);
  if (!payload || typeof payload !== 'object') {
    return jsonWithOwner({ error: 'Invalid request.' }, { status: 400 }, owner);
  }
  const data = payload as Record<string, unknown>;
  let ids: string[] = [];
  if (Array.isArray(data.ids)) {
    ids = data.ids as string[];
  } else if (typeof data.id === 'string') {
    ids = [data.id];
  } else {
    return jsonWithOwner({ error: 'An id or ids array is required.' }, { status: 400 }, owner);
  }
  if (!ids.length || ids.length > MAX_DOCS) {
    return jsonWithOwner({ error: 'Invalid ids.' }, { status: 400 }, owner);
  }
  for (const id of ids) {
    if (typeof id !== 'string' || !id.trim() || id.length > 500) {
      return jsonWithOwner({ error: 'Invalid id.' }, { status: 400 }, owner);
    }
  }
  let deleted = 0;
  let durable = true;
  try {
    for (const id of ids) {
      const persisted = await ragStore.removeDocumentAndPersist(id, owner.ownerId);
      if (!persisted) {
        if (process.env.NODE_ENV === 'production') return persistenceFailure(new RagPersistenceError('PERSISTENCE_UNAVAILABLE', 'Durable RAG persistence is unavailable.'), owner);
        durable = false;
      }
      deleted++;
    }
    return jsonWithOwner({ deleted, persisted: durable, durable, mode: durable ? 'supabase' : 'memory-only' }, { status: 200 }, owner);
  } catch (error) {
    return persistenceFailure(error, owner);
  }
}

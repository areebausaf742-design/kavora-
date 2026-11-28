import { ragStore, type Document } from '@/server/rag/hybrid-retriever';
import { getOwner, withOwnerCookie } from '@/server/identity/owner';
import { checkRateLimit } from '@/lib/ai/rate-limit';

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
  const result = await ragStore.replaceForOwnerAndPersist(owner.ownerId, documents);
  if (!result.persisted) {
    return jsonWithOwner({ error: 'Persistence failed.' }, { status: 500 }, owner);
  }
  return jsonWithOwner({ documentsIndexed: result.documentsIndexed, chunksIndexed: result.chunksIndexed, vectorIndex: result.vectorIndex, deleted: result.deleted }, { status: 200 }, owner);
}

export async function DELETE(request: Request): Promise<Response> {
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
  for (const id of ids) {
    const ok = await ragStore.removeDocumentAndPersist(id, owner.ownerId);
    if (!ok) {
      return jsonWithOwner({ error: 'Persistence failed.' }, { status: 500 }, owner);
    }
    deleted++;
  }
  return jsonWithOwner({ deleted }, { status: 200 }, owner);
}

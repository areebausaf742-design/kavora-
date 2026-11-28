import { ragStore, type Document } from '@/server/rag/hybrid-retriever';

export const runtime = 'nodejs';
export async function POST(request: Request): Promise<Response> {
  let payload: unknown;
  try { payload = await request.json(); } catch { return Response.json({ error: 'Invalid JSON.' }, { status: 400 }); }
  if (!payload || typeof payload !== 'object' || !('documents' in payload) || !Array.isArray(payload.documents) || !payload.documents.length) {
    return Response.json({ error: 'A non-empty documents array is required.' }, { status: 400 });
  }
  const docs: unknown[] = payload.documents;
  const ids = new Set<string>();
  for (const value of docs) {
    if (!value || typeof value !== 'object') return Response.json({ error: 'Invalid document.' }, { status: 400 });
    const doc = value as Record<string, unknown>;
    if (typeof doc.title !== 'string' || !doc.title.trim() || typeof doc.content !== 'string' || !doc.content.trim() ||
        (doc.id !== undefined && (typeof doc.id !== 'string' || !doc.id.trim() || ids.has(doc.id))) ||
        (doc.category !== undefined && typeof doc.category !== 'string')) {
      return Response.json({ error: 'Invalid document or duplicate ID.' }, { status: 400 });
    }
    if (typeof doc.id === 'string') ids.add(doc.id);
  }
  return Response.json(ragStore.index(docs as Document[]), { headers: { 'Cache-Control': 'no-store' } });
}

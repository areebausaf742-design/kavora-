import { ragStore, type QueryOptions } from '@/server/rag/hybrid-retriever';

export const runtime = 'nodejs';
export async function POST(request: Request): Promise<Response> {
  let payload: unknown;
  try { payload = await request.json(); } catch { return Response.json({ error: 'Invalid JSON.' }, { status: 400 }); }
  if (!payload || typeof payload !== 'object') return Response.json({ error: 'Invalid request.' }, { status: 400 });
  const data = payload as Record<string, unknown>;
  if (typeof data.query !== 'string' || !data.query.trim() ||
      (data.topK !== undefined && (!Number.isInteger(data.topK) || (data.topK as number) < 1 || (data.topK as number) > 100)) ||
      (data.maxTokens !== undefined && (!Number.isInteger(data.maxTokens) || (data.maxTokens as number) < 1 || (data.maxTokens as number) > 100000)) ||
      (data.category !== undefined && typeof data.category !== 'string') ||
      (data.useMMR !== undefined && typeof data.useMMR !== 'boolean')) {
    return Response.json({ error: 'Invalid query or options.' }, { status: 400 });
  }
  return Response.json(ragStore.query(data.query, data as QueryOptions), { headers: { 'Cache-Control': 'no-store' } });
}

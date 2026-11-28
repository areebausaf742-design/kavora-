import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as indexPost } from '@/app/api/rag/index/route';
import { POST as queryPost } from '@/app/api/rag/query/route';
import * as rateLimit from '@/lib/ai/rate-limit';
import { HybridRetriever, RAG_DOCUMENT_LIMITS } from '@/server/rag/hybrid-retriever';

const OWNER_SECRET = 'rag-audit2-test-secret-that-is-long-enough';
const SUPABASE_URL = 'https://rag-audit2.example';

function request(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

function configureSupabase(): void {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', SUPABASE_URL);
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-service-role-key');
}

beforeEach(() => {
  vi.stubEnv('KAVORA_OWNER_SECRET', OWNER_SECRET);
  vi.stubEnv('KAVORA_MEMORY_SERVER_SYNC', 'on');
  vi.stubEnv('NEXT_PUBLIC_KAVORA_MEMORY_SERVER_SYNC', '');
  vi.stubEnv('NODE_ENV', 'test');
  rateLimit.resetRateLimitStore();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rateLimit.resetRateLimitStore();
});

describe('RAG audit security and persistence regressions', () => {
  it('limits anonymous requests by platform IP when every request omits the owner cookie', async () => {
    const ip = '203.0.113.79';
    let last: Response | undefined;
    for (let index = 0; index < 31; index++) {
      last = await queryPost(request('/api/rag/query', { query: 'not indexed' }, { 'x-vercel-forwarded-for': ip }));
      if (index < 30) expect(last.headers.get('set-cookie')).toBeTruthy();
    }
    expect(last?.status).toBe(429);
    expect(last?.headers.get('x-ratelimit-limit')).toBe('30');
    expect(last?.headers.get('retry-after')).toBeTruthy();
  });

  it('enforces the per-owner document quota, per-document content bound, and payload byte cap', async () => {
    const overQuota = Array.from({ length: RAG_DOCUMENT_LIMITS.documentsPerOwner + 1 }, (_, index) => ({
      id: `quota-${index}`, title: `Quota ${index}`, content: 'small content',
    }));
    const quotaResponse = await indexPost(request('/api/rag/index', { documents: overQuota }, { 'x-real-ip': '198.51.100.20' }));
    expect(quotaResponse.status).toBe(413);
    expect(await quotaResponse.json()).toMatchObject({ code: 'RAG_DOCUMENT_QUOTA_EXCEEDED' });
    const directStore = new HybridRetriever();
    await expect(directStore.replaceForOwnerAndPersist('quota-owner', overQuota)).rejects.toMatchObject({ code: 'RAG_DOCUMENT_QUOTA_EXCEEDED' });
    await expect(directStore.indexAndPersist(overQuota, { ownerId: 'quota-owner' })).rejects.toMatchObject({ code: 'RAG_DOCUMENT_QUOTA_EXCEEDED' });

    const contentResponse = await indexPost(request('/api/rag/index', {
      documents: [{ id: 'large-content', title: 'Large', content: 'x'.repeat(RAG_DOCUMENT_LIMITS.contentCharsPerDocument + 1) }],
    }, { 'x-real-ip': '198.51.100.21' }));
    expect(contentResponse.status).toBe(413);
    expect(await contentResponse.json()).toMatchObject({ code: 'RAG_DOCUMENT_TOO_LARGE' });

    const oversizedBody = JSON.stringify({ documents: [], padding: 'x'.repeat(RAG_DOCUMENT_LIMITS.requestBytes) });
    const payloadResponse = await indexPost(new Request('http://localhost/api/rag/index', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': '198.51.100.22' },
      body: oversizedBody,
    }));
    expect(payloadResponse.status).toBe(413);
    expect(await payloadResponse.json()).toMatchObject({ code: 'RAG_PAYLOAD_TOO_LARGE' });
  });

  it('ignores null, empty, and foreign owner rows during owner-scoped hydration and querying', async () => {
    configureSupabase();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json([
      { id: 'legacy-null:private', title: 'Legacy null', content: 'quasar secret', tags: [], owner_id: null },
      { id: 'legacy-empty:private', title: 'Legacy empty', content: 'quasar secret', tags: [], owner_id: '' },
      { id: 'other-owner:private', title: 'Foreign owner', content: 'quasar secret', tags: [], owner_id: 'other-owner' },
      { id: 'target-owner:owned', title: 'Owned', content: 'quasar safe', tags: [], owner_id: 'target-owner' },
    ])));
    const store = new HybridRetriever();
    await store.ensureHydrated('target-owner');
    const result = store.query('quasar', { ownerId: 'target-owner' });
    expect(result.chunks.map((chunk) => chunk.title)).toEqual(['Owned']);
    expect(result.chunks.every((chunk) => chunk.ownerId === 'target-owner')).toBe(true);
  });

  it('runs rate limiting before rejecting index and query requests when sync is disabled', async () => {
    vi.stubEnv('KAVORA_MEMORY_SERVER_SYNC', 'off');
    vi.stubEnv('NEXT_PUBLIC_KAVORA_MEMORY_SERVER_SYNC', 'off');
    const limiter = vi.spyOn(rateLimit, 'checkRateLimitAsync');

    const index = await indexPost(request('/api/rag/index', { documents: [] }, { 'x-real-ip': '198.51.100.10' }));
    const query = await queryPost(request('/api/rag/query', { query: 'hello' }, { 'x-real-ip': '198.51.100.11' }));
    expect(index.status).toBe(403);
    expect(await index.json()).toMatchObject({ code: 'RAG_SERVER_SYNC_DISABLED' });
    expect(query.status).toBe(403);
    expect(await query.json()).toMatchObject({ code: 'RAG_SERVER_SYNC_DISABLED' });
    expect(limiter).toHaveBeenCalledTimes(4); // IP bucket plus owner bucket for each route.
  });

  it('fails closed with the typed 503 when production has no durable Supabase configuration', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    const response = await indexPost(request('/api/rag/index', {
      documents: [{ id: 'durability-check', title: 'Check', content: 'must be durable' }],
    }, { 'x-real-ip': '192.0.2.40' }));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: 'Durable RAG persistence is unavailable',
      code: 'PERSISTENCE_UNAVAILABLE',
    });
  });

  it.each([
    ['HTTP 500', vi.fn().mockResolvedValue(new Response('database unavailable', { status: 500 }))],
    ['network error', vi.fn().mockRejectedValue(new Error('network unavailable'))],
  ])('does not cache an empty hydration after a Supabase %s', async (_label, fetchMock) => {
    configureSupabase();
    vi.stubGlobal('fetch', fetchMock);
    const store = new HybridRetriever();
    await expect(store.ensureHydrated('cold-owner')).rejects.toThrow();
    await expect(store.ensureHydrated('cold-owner')).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const response = await queryPost(request('/api/rag/query', { query: 'missing record' }, {
      'x-real-ip': '192.0.2.41',
      cookie: `kavora_owner=${encodeURIComponent('cold-owner')}`,
    }));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: 'DATABASE_READ_FAILED' });
  });

  it('aborts replace-sync before any deletes when a hydration page fails', async () => {
    configureSupabase();
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'DELETE') return new Response(null, { status: 204 });
      return new Response('database unavailable', { status: 500 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const store = new HybridRetriever();
    await expect(store.replaceForOwnerAndPersist('safe-owner', [])).rejects.toThrow();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
  });
});

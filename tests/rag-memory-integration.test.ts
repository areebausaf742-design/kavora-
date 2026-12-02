import { afterEach, describe, expect, it, vi } from 'vitest';
import { isSupabaseConfigured, supabaseSelect, supabaseUpsert, supabaseDelete } from '@/server/supabase/client';
import { isPostgrestConfigured } from '@/server/db/postgrest';
import { HybridRetriever } from '@/server/rag/hybrid-retriever';
import { DEFAULT_MEMORIES, MEMORY_STORAGE_KEY, searchServerHybridRag, syncVaultToServerRag } from '@/features/memory/memory-store';

const original = { ...process.env };
afterEach(() => { process.env = { ...original }; vi.unstubAllGlobals(); localStorage.clear(); });

describe('RAG memory integration', () => {
  it('gracefully handles missing configuration and network failures', async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    expect(isSupabaseConfigured()).toBe(false);
    expect(await supabaseUpsert('kavora_rag_documents', [{ id: 'a' }])).toBe(false);
    expect(await supabaseSelect('kavora_threads')).toEqual([]);
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.test/';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
    expect(isSupabaseConfigured()).toBe(true);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    expect(await supabaseUpsert('kavora_threads', [{ id: 'a' }])).toBe(false);
    expect(await supabaseSelect('kavora_threads')).toEqual([]);
  });

  it('uses authenticated PostgREST requests and sends indexed documents', async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.test/';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [{ id: 'a' }] });
    vi.stubGlobal('fetch', fetchMock);
    expect(await supabaseUpsert('kavora_rag_documents', [{ id: 'a' }])).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe('https://example.test/rest/v1/kavora_rag_documents');
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer service-key');
    expect(await supabaseSelect('kavora_threads', 'select=id')).toEqual([{ id: 'a' }]);
    const store = new HybridRetriever();
    store.index([{ title: 'Note', content: 'knowledge', category: 'Architecture' }]);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    const rows = JSON.parse(fetchMock.mock.calls[2][1].body);
    expect(rows[0]).toMatchObject({ title: 'Note', content: 'knowledge', tags: ['Architecture'] });
    expect(rows[0].id).toBeTruthy();
  });

  it('syncs the vault and maps server hybrid scores', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ documentsIndexed: 1, chunksIndexed: 2 }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ chunks: [{ id: 'doc:0', title: 'Document', content: 'hello', rrfScore: 0.03, vectorScore: 0.7, bm25Score: 1.2 }] }) });
    vi.stubGlobal('fetch', fetchMock);
    expect(await syncVaultToServerRag([DEFAULT_MEMORIES[0]])).toEqual({ indexedCount: 1, chunkCount: 2 });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).documents[0]).toMatchObject({ id: DEFAULT_MEMORIES[0].id, content: DEFAULT_MEMORIES[0].content });
    expect(await searchServerHybridRag('hello', 3)).toEqual([{ chunkId: 'doc:0', title: 'Document', text: 'hello', fusedScore: 0.03, vectorScore: 0.7, bm25Score: 1.2, source: 'server' }]);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ query: 'hello', topK: 3, useMMR: true });
  });

  it('falls back to local keyword search when offline and surfaces sync failures', async () => {
    localStorage.setItem(MEMORY_STORAGE_KEY, JSON.stringify([DEFAULT_MEMORIES[0]]));
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const results = await searchServerHybridRag('design tokens');
    expect(results[0]).toMatchObject({ chunkId: DEFAULT_MEMORIES[0].id, source: 'local', fusedScore: 0 });
    await expect(syncVaultToServerRag([DEFAULT_MEMORIES[0]])).rejects.toThrow();
    expect(await syncVaultToServerRag([])).toEqual({ indexedCount: 0, chunkCount: 0 });
  });
  it('hydrates a cold index and deletes documents without restoring stale rows', async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    expect(await supabaseDelete('kavora_rag_documents', 'x')).toBe(false);
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.test';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
    let resolveRead!: (value: unknown) => void;
    const fetchMock = vi.fn().mockImplementation((_url, options) => options?.method === 'DELETE'
      ? Promise.resolve({ ok: true }) : new Promise((resolve) => { resolveRead = resolve; }));
    vi.stubGlobal('fetch', fetchMock);
    const store = new HybridRetriever();
    const ready = store.hydrateFromSupabaseIfNeeded();
    store.removeDocument('deleted');
    await vi.waitFor(() => expect(resolveRead).toBeTypeOf('function'));
    resolveRead({ ok: true, json: async () => [
      { id: 'deleted', title: 'Old', content: 'obsolete', tags: [] },
      { id: 'saved', title: 'Saved', content: 'nebula stars', tags: ['Science'] },
    ] });
    await ready;
    expect(store.query('nebula', { category: 'Science' }).chunks[0].documentId).toBe('saved');
    expect(store.query('obsolete').chunks.some((chunk) => chunk.documentId === 'deleted')).toBe(false);
    store.removeDocument('saved');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledWith('https://example.test/rest/v1/kavora_rag_documents?id=eq.saved', expect.objectContaining({ method: 'DELETE' })));
    expect(store.stats().vectors).toBe(0);
  });

  describe('service-role-only configuration (no anon-key fallback)', () => {
    it('is NOT configured when only NEXT_PUBLIC_SUPABASE_ANON_KEY is present', () => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.test/';
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key';
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      expect(isSupabaseConfigured()).toBe(false);
    });

    it('is NOT configured when SUPABASE_URL + anon key present but no service role key', () => {
      process.env.SUPABASE_URL = 'https://example.test/';
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key';
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      expect(isPostgrestConfigured()).toBe(false);
    });

    it('fails closed for upsert/select/delete when only the anon key is present', async () => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.test/';
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key';
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      expect(await supabaseUpsert('kavora_rag_documents', [{ id: 'a' }])).toBe(false);
      expect(await supabaseSelect('kavora_threads')).toEqual([]);
      expect(await supabaseDelete('kavora_rag_documents', 'a')).toBe(false);
    });

    it('is configured when SUPABASE_SERVICE_ROLE_KEY is present (even without anon key)', () => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.test/';
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
      delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      expect(isSupabaseConfigured()).toBe(true);
      expect(isPostgrestConfigured()).toBe(true);
    });
  });

  describe('production fail-closed persistence (Fix 2)', () => {
    it('getDatabaseForRequest throws PERSISTENCE_UNAVAILABLE in production when PostgREST is unconfigured', async () => {
      vi.stubEnv('NODE_ENV', 'production');
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      const { getDatabaseForRequest } = await import('@/server/db/repository');
      await expect(getDatabaseForRequest('test-owner')).rejects.toMatchObject({
        code: 'PERSISTENCE_UNAVAILABLE',
        status: 503,
      });
    });

    it('getDatabaseForRequest returns in-memory DB in development when PostgREST is unconfigured', async () => {
      vi.stubEnv('NODE_ENV', 'development');
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      const { getDatabaseForRequest } = await import('@/server/db/repository');
      const db = await getDatabaseForRequest('test-owner');
      expect(db).toBeDefined();
      expect(typeof db.listThreads).toBe('function');
    });
  });

});

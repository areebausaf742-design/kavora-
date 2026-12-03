import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HybridRetriever } from '@/server/rag/hybrid-retriever';
import { POST as indexPOST, DELETE as indexDELETE } from '@/app/api/rag/index/route';
import { POST as queryPOST } from '@/app/api/rag/query/route';
import { syncVaultToServerRag, isServerSyncEnabled, removeMemory, type MemoryItem } from '@/features/memory/memory-store';
import { resetRateLimitStore } from '@/lib/ai/rate-limit';

const SECRET = 'rag-isolation-secret-0123456789abcdef';
const SUPABASE_HOST = 'https://example.test/rest/v1/kavora_rag_documents';

interface Row { id: string; title: string; content: string; tags: string[]; owner_id?: string; updated_at?: string }

let table: Map<string, Row>;
let failUpserts: boolean;
let failDeletes: boolean;
let gateEnabled: boolean;
let gateResolve: () => void;
let gatePromise: Promise<void>;

function resetGate() {
  gateEnabled = false;
  gatePromise = new Promise<void>((resolve) => { gateResolve = resolve; });
}

function makeFetchFake(memoryStoreJar?: { cookie?: string }) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = (init?.method ?? 'GET').toUpperCase();

    if (url === 'https://example.test/rest/v1/rpc/kavora_replace_rag_documents') {
      if (failUpserts || failDeletes) return new Response('upstream down', { status: 500 });
      const body = JSON.parse(String(init?.body)) as { p_owner_id: string; p_documents: Row[] };
      const existing = [...table.values()].filter((row) => row.owner_id === body.p_owner_id);
      for (const row of existing) table.delete(row.id);
      for (const row of body.p_documents) table.set(row.id, row);
      return Response.json({ deleted: existing.length, documentsIndexed: body.p_documents.length });
    }
    if (url === 'https://example.test/rest/v1/rpc/kavora_delete_rag_documents') {
      if (failDeletes) return new Response('upstream down', { status: 500 });
      const body = JSON.parse(String(init?.body)) as { p_owner_id: string; p_document_ids: string[] };
      let deleted = 0;
      for (const id of body.p_document_ids) {
        const row = table.get(id);
        if (row?.owner_id === body.p_owner_id) { table.delete(id); deleted++; }
      }
      return Response.json(deleted);
    }

    if (url.startsWith(SUPABASE_HOST)) {
      if (method === 'POST') {
        if (failUpserts) return new Response('upstream down', { status: 500 });
        const rows = JSON.parse(String(init?.body)) as Row[];
        for (const row of rows) table.set(row.id, row);
        return new Response('', { status: 201 });
      }
      if (method === 'GET') {
        if (gateEnabled) await gatePromise;
        const u = new URL(url);
        let rows = [...table.values()];
        const ownerEq = u.searchParams.get('owner_id');
        if (ownerEq?.startsWith('eq.')) {
          const wanted = decodeURIComponent(ownerEq.slice(3));
          rows = rows.filter((row) => row.owner_id === wanted);
        }
        rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        const offset = Number(u.searchParams.get('offset') ?? '0');
        const limit = Number(u.searchParams.get('limit') ?? '1000');
        return Response.json(rows.slice(offset, offset + limit));
      }
      if (method === 'DELETE') {
        if (failDeletes) return new Response('upstream down', { status: 500 });
        const u = new URL(url);
        const idEq = u.searchParams.get('id');
        const ownerEq = u.searchParams.get('owner_id');
        if (idEq?.startsWith('eq.')) {
          const target = decodeURIComponent(idEq.slice(3));
          const owner = ownerEq?.startsWith('eq.') ? decodeURIComponent(ownerEq.slice(3)) : undefined;
          for (const [key, row] of [...table]) {
            if (row.id === target && (owner === undefined || row.owner_id === owner)) table.delete(key);
          }
        }
        return new Response(null, { status: 204 });
      }
    }

    if (url === '/api/rag/index' || url === '/api/rag/query') {
      const handler = url === '/api/rag/index'
        ? (method === 'DELETE' ? indexDELETE : indexPOST)
        : queryPOST;
      const headers = new Headers(init?.headers);
      if (memoryStoreJar?.cookie) headers.set('cookie', memoryStoreJar.cookie);
      const req = new Request(`http://localhost${url}`, { method, headers, body: init?.body as string });
      const response = await handler(req);
      const setCookie = response.headers.get('set-cookie');
      if (setCookie && memoryStoreJar) memoryStoreJar.cookie = setCookie.split(';')[0];
      return response;
    }

    throw new Error(`Unexpected fetch: ${method} ${url}`);
  });
}

interface Client { jar: { cookie?: string } }

function makeClient(): Client {
  return { jar: {} };
}

async function call(client: Client, handler: (req: Request) => Promise<Response>, url: string, body: unknown, method = 'POST'): Promise<Response> {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (client.jar.cookie) headers.set('cookie', client.jar.cookie);
  const req = new Request(`http://localhost${url}`, { method, headers, body: JSON.stringify(body) });
  const response = await handler(req);
  const setCookie = response.headers.get('set-cookie');
  if (setCookie) client.jar.cookie = setCookie.split(';')[0];
  return response;
}

const memoryItem = (id: string, content: string, title = id): MemoryItem => ({
  id, title, category: 'Architecture', content, pinned: false, tokenCount: 10, updatedAt: '2026-11-28T00:00:00.000Z',
});

beforeEach(() => {
  table = new Map();
  failUpserts = false;
  failDeletes = false;
  resetGate();
  resetRateLimitStore();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.test');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-key');
  vi.stubEnv('KAVORA_OWNER_SECRET', SECRET);
  vi.stubEnv('KAVORA_MEMORY_SERVER_SYNC', 'on');
  vi.stubEnv('NEXT_PUBLIC_KAVORA_MEMORY_SERVER_SYNC', '');
  vi.stubGlobal('fetch', makeFetchFake());
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetGate();
});

describe('RAG owner isolation (Step B/C)', () => {
  it('two owners cannot read, overwrite, or delete each other\'s records', async () => {
    const alice = makeClient();
    const bob = makeClient();

    const indexed = await call(bob, indexPOST, '/api/rag/index', { documents: [{ id: 'shared', title: 'B-secret', content: 'bravo quasar nebula constellation', category: 'Domain Knowledge' }] });
    expect(indexed.status).toBe(200);

    // Alice cannot see Bob's document.
    const aliceRead = await call(alice, queryPOST, '/api/rag/query', { query: 'quasar nebula' });
    expect(aliceRead.status).toBe(200);
    expect((await aliceRead.json()).chunks).toHaveLength(0);

    // Alice indexes a different document with the same raw id: no overwrite of Bob's.
    const overwrite = await call(alice, indexPOST, '/api/rag/index', { documents: [{ id: 'shared', title: 'A-secret', content: 'alpha quasar', category: 'Persona' }] });
    expect(overwrite.status).toBe(200);
    expect([...table.keys()]).toHaveLength(2);

    const bobRead = await call(bob, queryPOST, '/api/rag/query', { query: 'quasar' });
    const bobChunks = (await bobRead.json()).chunks;
    expect(bobChunks[0].title).toBe('B-secret');
    expect(bobChunks[0].documentId).toBe('shared');

    // Alice deletes "shared" — only her row goes away.
    const aliceDelete = await call(alice, indexDELETE, '/api/rag/index', { ids: ['shared'] }, 'DELETE');
    expect(aliceDelete.status).toBe(200);
    const bobAfter = await call(bob, queryPOST, '/api/rag/query', { query: 'quasar' });
    const bobAfterChunks = (await bobAfter.json()).chunks;
    expect(bobAfterChunks.some((chunk: { title: string }) => chunk.title === 'B-secret')).toBe(true);

    // Bob deletes his own row — now gone.
    const bobDelete = await call(bob, indexDELETE, '/api/rag/index', { ids: ['shared'] }, 'DELETE');
    expect(bobDelete.status).toBe(200);
    expect(table.size).toBe(0);
  });

  it('rejects client-supplied owner ids in index and delete bodies', async () => {
    const alice = makeClient();
    const bob = makeClient();
    await call(bob, indexPOST, '/api/rag/index', { documents: [{ id: 'bob-doc', title: 'B', content: 'victor bravo anchor', category: 'Persona' }] });
    // Alice sneaks an ownerId field into the payload — it must be ignored.
    const indexed = await call(alice, indexPOST, '/api/rag/index', { ownerId: 'bob-ignored', documents: [{ id: 'alice-doc', title: 'A', content: 'alpha anchor quartz', category: 'Persona', ownerId: 'bob-ignored' }] });
    expect(indexed.status).toBe(200);
    const aliceRow = [...table.values()].find((row) => row.id.endsWith(':alice-doc'));
    expect(aliceRow).toBeDefined();
    expect(aliceRow!.owner_id).toBeTruthy();
    expect(aliceRow!.owner_id).not.toBe('bob-ignored');
    expect(aliceRow!.id.startsWith(`${aliceRow!.owner_id}:`)).toBe(true);
    // Alice's delete with a forged ownerId still only affects Alice's rows.
    const del = await call(alice, indexDELETE, '/api/rag/index', { id: 'alice-doc', ownerId: 'not-alice' }, 'DELETE');
    expect(del.status).toBe(200);
    expect([...table.keys()].some((key) => key.endsWith(':bob-doc'))).toBe(true);
  });

  it('query waits for in-flight hydration and then returns complete results', async () => {
    const store = new HybridRetriever();
    table.set('cold-owner:cold-doc', { id: 'cold-owner:cold-doc', title: 'Cold', content: 'quasar cold-start nebula', tags: ['Science'], owner_id: 'cold-owner' });
    gateEnabled = true;
    const pending = store.ensureHydrated('cold-owner');
    let completed = false;
    const waiting = pending.then(() => {
      completed = true;
      return store.query('quasar', { ownerId: 'cold-owner' });
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(completed).toBe(false);
    gateResolve();
    gateEnabled = false;
    const result = await waiting;
    expect(completed).toBe(true);
    expect(result.chunks[0]?.documentId).toBe('cold-owner:cold-doc');
  });

  it('the query route waits for hydration before answering', async () => {
    const client = makeClient();
    gateEnabled = true;
    let responded = false;
    const request = call(client, queryPOST, '/api/rag/query', { query: 'anything' }).then((response) => {
      responded = true;
      return response;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(responded).toBe(false);
    gateResolve();
    gateEnabled = false;
    const response = await request;
    expect(responded).toBe(true);
    expect(response.status).toBe(200);
  });

  it('returns 500 instead of success when the upsert fails', async () => {
    const client = makeClient();
    failUpserts = true;
    const response = await call(client, indexPOST, '/api/rag/index', { documents: [{ id: 'fail-doc', title: 'F', content: 'unwritable content', category: 'Persona' }] });
    expect(response.status).toBe(500);
    expect((await response.json()).error).toMatch(/persistence/i);
  });

  it('returns 500 instead of success when the delete fails', async () => {
    const client = makeClient();
    const indexed = await call(client, indexPOST, '/api/rag/index', { documents: [{ id: 'doomed', title: 'D', content: 'to be deleted anchor', category: 'Persona' }] });
    expect(indexed.status).toBe(200);
    failDeletes = true;
    const response = await call(client, indexDELETE, '/api/rag/index', { ids: ['doomed'] }, 'DELETE');
    expect(response.status).toBe(500);
    expect((await response.json()).error).toMatch(/persistence/i);
  });

  it('syncing a reduced vault deletes the removed documents on the server', async () => {
    const jar: { cookie?: string } = {};
    vi.stubGlobal('fetch', makeFetchFake(jar));
    const doc1 = memoryItem('doc1', 'nebula alpha unique-token-one');
    const doc2 = memoryItem('doc2', 'nebula beta unique-token-two');
    expect(await syncVaultToServerRag([doc1, doc2])).toEqual({ indexedCount: 2, chunkCount: 2 });
    const namespace = () => [...table.keys()].sort();
    expect(namespace().filter((key) => key.endsWith(':doc1') || key.endsWith(':doc2'))).toHaveLength(2);

    // Local delete: remove doc1 from the vault and re-sync (snapshot replaces server state).
    const remaining = removeMemory([doc1, doc2], 'doc1');
    const outcome = await syncVaultToServerRag(remaining);
    expect(outcome.indexedCount).toBe(1);
    expect(namespace().filter((key) => key.endsWith(':doc1'))).toHaveLength(0);
    expect(namespace().filter((key) => key.endsWith(':doc2'))).toHaveLength(1);

    // Queries through the route confirm doc1 is gone and doc2 remains.
    const client: Client = { jar };
    const one = await call(client, queryPOST, '/api/rag/query', { query: 'unique-token-one' });
    expect((await one.json()).chunks.every((chunk: { documentId: string }) => chunk.documentId === 'doc2')).toBe(true);
    const two = await call(client, queryPOST, '/api/rag/query', { query: 'unique-token-two' });
    expect((await two.json()).chunks[0]?.documentId).toBe('doc2');
  });

  it('syncing an empty vault clears this owner\'s server index', async () => {
    const jar: { cookie?: string } = {};
    vi.stubGlobal('fetch', makeFetchFake(jar));
    const doc1 = memoryItem('only-doc', 'emptied nebula unique-token-clear');
    await syncVaultToServerRag([doc1]);
    expect(table.size).toBe(1);
    const outcome = await syncVaultToServerRag([]);
    expect(outcome).toEqual({ indexedCount: 0, chunkCount: 0 });
    expect(table.size).toBe(0);
  });

  it('enforces request-size limits', async () => {
    const client = makeClient();
    const headers = new Headers({ 'content-type': 'application/json', 'content-length': String(3_000_000) });
    if (client.jar.cookie) headers.set('cookie', client.jar.cookie);
    const req = new Request('http://localhost/api/rag/index', { method: 'POST', headers, body: '{}' });
    const response = await indexPOST(req);
    expect(response.status).toBe(413);
  });

  it('keeps server sync off by default and on only with the kill switch', () => {
    vi.stubEnv('KAVORA_MEMORY_SERVER_SYNC', '');
    expect(isServerSyncEnabled()).toBe(false);
    vi.stubEnv('KAVORA_MEMORY_SERVER_SYNC', 'on');
    expect(isServerSyncEnabled()).toBe(true);
    vi.stubEnv('KAVORA_MEMORY_SERVER_SYNC', '');
    vi.stubEnv('NEXT_PUBLIC_KAVORA_MEMORY_SERVER_SYNC', 'on');
    expect(isServerSyncEnabled()).toBe(true);
  });
});

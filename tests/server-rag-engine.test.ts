import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { embed, normalize, cosineSimilarity, maximalMarginalRelevance } from '@/server/rag/vector-math';
import { chunkText, countTokens, HybridRetriever } from '@/server/rag/hybrid-retriever';
import { POST as index } from '@/app/api/rag/index/route';
import { POST as query } from '@/app/api/rag/query/route';

const post = (body: unknown) => new Request('http://localhost/api/rag', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });

beforeAll(() => vi.stubEnv('KAVORA_MEMORY_SERVER_SYNC', 'on'));
afterAll(() => vi.unstubAllEnvs());

describe('hybrid RAG engine', () => {
  it('normalizes deterministic 128-dimensional vectors and handles zero vectors', () => {
    const v = embed('Kavora indexing and retrieval');
    expect(v.length).toBe(128);
    expect([...v]).toEqual([...embed('Kavora indexing and retrieval')]);
    expect(Math.sqrt(v.reduce((sum, n) => sum + n * n, 0))).toBeCloseTo(1);
    expect([...normalize(new Float64Array(3))]).toEqual([0, 0, 0]);
    expect(cosineSimilarity(v, v)).toBeCloseTo(1);
    expect(cosineSimilarity(v, new Float64Array(128))).toBe(0);
    expect(() => cosineSimilarity(v, new Float64Array(3))).toThrow();
  });

  it('chunks code and markdown with overlap and a strict token budget', () => {
    const chunks = chunkText('# Heading\nalpha beta gamma delta\n```js\nconst x = 1;\n```\nomega', 8, 2);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => countTokens(c) <= 8)).toBe(true);
    expect(() => chunkText('a', 4, 4)).toThrow();
  });

  it('ranks with BM25 and RRF, filters metadata and packs within budget', () => {
    const store = new HybridRetriever();
    store.index([
      { id: 'a', title: 'A', category: 'docs', content: 'quasar quasar telescope observatory' },
      { id: 'b', title: 'B', category: 'docs', content: 'telescope astronomy stars' },
      { id: 'c', title: 'C', category: 'code', content: 'quasar telescope' },
    ]);
    const result = store.query('quasar', { category: 'docs', maxTokens: 4 });
    expect(result.chunks[0].id).toBe('a:0');
    expect(result.chunks[0].bm25Score).toBeGreaterThan(0);
    expect(result.chunks[0].vectorScore).toBeGreaterThan(0);
    expect(result.chunks[0].rrfScore).toBeCloseTo(2 / 61);
    expect(result.tokensUsed).toBeLessThanOrEqual(4);
    expect(result.context).toContain('[a:1] A');
    store.index([{ id: 'a', title: 'Updated', content: 'replacement only' }]);
    expect(store.stats().vectors).toBe(3);
    expect(store.query('replacement').chunks[0].title).toBe('Updated');
  });

  it('uses MMR to exclude duplicate vectors', () => {
    const vectors = [{ name: 'first', v: embed('apple banana') }, { name: 'duplicate', v: embed('apple banana') }, { name: 'different', v: embed('rocket orbit') }];
    const result = maximalMarginalRelevance(vectors, () => 1, (x) => x.v, 3);
    expect(result.map((x) => x.name)).toEqual(['first', 'different']);
    const store = new HybridRetriever();
    store.index(vectors.map((v) => ({ id: v.name, title: v.name, content: v.name === 'different' ? 'apple rocket orbit' : 'apple banana' })));
    expect(store.query('apple', { useMMR: true }).chunks.filter((c) => c.content === 'apple banana')).toHaveLength(1);
  });

  it('validates and serves both endpoints', async () => {
    expect((await index(post({ documents: [{ title: '', content: 'x' }] }))).status).toBe(400);
    expect((await index(post({ documents: [{ id: 'x', title: 'X', content: 'x' }, { id: 'x', title: 'Y', content: 'y' }] }))).status).toBe(400);
    expect((await query(post({ query: '  ' }))).status).toBe(400);
    expect((await query(post({ query: 'x', topK: -1 }))).status).toBe(400);
    const indexed = await index(post({ documents: [{ id: 'endpoint-test', title: 'Endpoint', category: 'test', content: 'nebula galaxy constellation' }] }));
    expect(indexed.status).toBe(200);
    expect((await indexed.json()).chunksIndexed).toBe(1);
    const response = await query(post({ query: 'nebula', category: 'test', useMMR: true }));
    const result = await response.json();
    expect(response.status).toBe(200);
    expect(result.chunks[0].documentId).toBe('endpoint-test');
    expect(result.context).toContain('[endpoint-test:1]');
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });
});

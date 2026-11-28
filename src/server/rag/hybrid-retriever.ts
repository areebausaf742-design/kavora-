import { randomUUID } from 'node:crypto';
import { isSupabaseConfigured, supabaseUpsert, supabaseSelect, supabaseDelete } from '../supabase/client';
import { cosineSimilarity, embed, maximalMarginalRelevance, tokenize, VECTOR_DIMENSIONS } from './vector-math';

export interface Document { id?: string; title: string; category?: string; content: string }
export interface Chunk {
  id: string; documentId: string; title: string; category?: string; content: string;
  tokenCount: number; anchor: string;
}
interface IndexedChunk { chunk: Chunk; vector: Float64Array; terms: Map<string, number>; length: number }
export interface RankedChunk extends Chunk { bm25Score: number; vectorScore: number; rrfScore: number }
export interface QueryOptions { topK?: number; maxTokens?: number; category?: string; useMMR?: boolean }

// Count lexical tokens and punctuation, including code symbols; unlike whitespace counts this
// provides a useful conservative budget for source code. It is not a model-specific tokenizer.
const tokenPattern = /[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu;
export function countTokens(text: string): number { return [...text.matchAll(tokenPattern)].length; }

/** Split on token boundaries, preferring paragraph/heading/code-line boundaries near the limit. */
export function chunkText(text: string, maxTokens = 256, overlap = 32): string[] {
  if (!Number.isInteger(maxTokens) || maxTokens < 1 || !Number.isInteger(overlap) || overlap < 0 || overlap >= maxTokens) {
    throw new Error('Invalid chunk size or overlap.');
  }
  const tokens = [...text.matchAll(tokenPattern)];
  const chunks: string[] = [];
  let start = 0;
  while (start < tokens.length) {
    let end = Math.min(start + maxTokens, tokens.length);
    if (end < tokens.length) {
      const minEnd = Math.max(start + overlap + 1, start + Math.floor(maxTokens * 0.6));
      for (let i = end; i >= minEnd; i--) {
        const gap = text.slice(tokens[i - 1].index! + tokens[i - 1][0].length, tokens[i].index!);
        if (gap.includes('\n')) { end = i; break; }
      }
    }
    const from = tokens[start].index!;
    const to = tokens[end - 1].index! + tokens[end - 1][0].length;
    chunks.push(text.slice(from, to));
    if (end === tokens.length) break;
    start = end - overlap;
  }
  return chunks;
}

let persistenceQueue: Promise<boolean> = Promise.resolve(true);

export class HybridRetriever {
  private entries = new Map<string, IndexedChunk>();
  private postings = new Map<string, Map<string, number>>();
  private hydration: Promise<void> | null = null;
  private changedDuringHydration = new Set<string>();

  async hydrateFromSupabaseIfNeeded(): Promise<void> {
    if (this.hydration) return this.hydration;
    if (this.entries.size || !isSupabaseConfigured()) return;
    this.changedDuringHydration.clear();
    this.hydration = (async () => {
      await persistenceQueue;
      const rows: { id: string; title: string; content: string; tags: unknown }[] = [];
      for (let offset = 0; ; offset += 1000) {
        const page = await supabaseSelect<typeof rows[number]>('kavora_rag_documents', `select=id,title,content,tags&order=id.asc&limit=1000&offset=${offset}`);
        rows.push(...page);
        if (page.length < 1000) break;
      }
      const documents = rows.filter((row) => typeof row.id === 'string' && typeof row.title === 'string' && typeof row.content === 'string' && !this.changedDuringHydration.has(row.id))
        .map((row) => ({ id: row.id, title: row.title, content: row.content, category: Array.isArray(row.tags) && typeof row.tags[0] === 'string' ? row.tags[0] : undefined }));
      if (documents.length) this.index(documents, { persist: false });
    })().finally(() => { this.hydration = null; });
    return this.hydration;
  }

  removeDocument(id: string): void {
    if (this.hydration) this.changedDuringHydration.add(id);
    for (const [key, entry] of this.entries) if (entry.chunk.documentId === id) this.remove(key);
    if (isSupabaseConfigured()) persistenceQueue = persistenceQueue.then(() => supabaseDelete('kavora_rag_documents', id)).catch(() => false);
  }

  index(documents: Document[], options: { maxTokens?: number; overlap?: number; persist?: boolean } = {}) {
    const prepared = documents.map((doc) => ({ doc, id: doc.id ?? randomUUID(), pieces: chunkText(doc.content, options.maxTokens, options.overlap) }));
    if (this.hydration && options.persist !== false) for (const { id } of prepared) this.changedDuringHydration.add(id);
    // Re-indexing a document ID replaces its previous chunks rather than accumulating stale results.
    for (const { id } of prepared) {
      for (const [key, entry] of this.entries) if (entry.chunk.documentId === id) this.remove(key);
    }
    let chunksAdded = 0;
    for (const { doc, id, pieces } of prepared) {
      pieces.forEach((content, index) => {
        const key = `${id}:${index}`;
        const words = tokenize(content);
        const terms = new Map<string, number>();
        for (const word of words) terms.set(word, (terms.get(word) ?? 0) + 1);
        const chunk: Chunk = { id: key, documentId: id, title: doc.title, category: doc.category, content, tokenCount: countTokens(content), anchor: `[${encodeURIComponent(id)}:${index + 1}]` };
        this.entries.set(key, { chunk, vector: embed(content), terms, length: words.length });
        for (const [term, frequency] of terms) {
          if (!this.postings.has(term)) this.postings.set(term, new Map());
          this.postings.get(term)!.set(key, frequency);
        }
        chunksAdded++;
      });
    }
    if (options.persist !== false && isSupabaseConfigured()) {
      const rows = prepared.map(({ doc, id }) => ({ id, title: doc.title, content: doc.content, tags: doc.category ? [doc.category] : [], updated_at: new Date().toISOString() }));
      // Serialize writes so a later re-index cannot be overwritten by an earlier request.
      persistenceQueue = persistenceQueue.then(() => supabaseUpsert('kavora_rag_documents', rows)).catch(() => false);
    }
    return { documentsIndexed: documents.length, chunksIndexed: chunksAdded, vectorIndex: this.stats() };
  }

  private remove(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return;
    for (const term of entry.terms.keys()) {
      const posting = this.postings.get(term)!;
      posting.delete(key);
      if (!posting.size) this.postings.delete(term);
    }
    this.entries.delete(key);
  }

  stats() { return { dimensions: VECTOR_DIMENSIONS, vectors: this.entries.size, terms: this.postings.size }; }

  query(query: string, options: QueryOptions = {}) {
    if (!this.entries.size) void this.hydrateFromSupabaseIfNeeded();
    const start = performance.now();
    const topK = options.topK ?? 5, maxTokens = options.maxTokens ?? 2048;
    const entries = [...this.entries.values()].filter((e) => options.category === undefined || e.chunk.category === options.category);
    const ids = new Set(entries.map((e) => e.chunk.id));
    const avgLength = entries.reduce((sum, e) => sum + e.length, 0) / (entries.length || 1);
    const scores = new Map<string, number>();
    for (const term of new Set(tokenize(query))) {
      const posting = this.postings.get(term);
      if (!posting) continue;
      const filtered = [...posting].filter(([id]) => ids.has(id));
      const idf = Math.log(1 + (entries.length - filtered.length + 0.5) / (filtered.length + 0.5));
      for (const [id, tf] of filtered) {
        const length = this.entries.get(id)!.length;
        const score = idf * tf * 2.5 / (tf + 1.5 * (1 - 0.75 + 0.75 * length / (avgLength || 1)));
        scores.set(id, (scores.get(id) ?? 0) + score);
      }
    }
    const queryVector = embed(query);
    const candidates = entries.map((entry) => ({ entry, bm25Score: scores.get(entry.chunk.id) ?? 0, vectorScore: cosineSimilarity(queryVector, entry.vector), rrfScore: 0 }));
    const bm = candidates.filter((c) => c.bm25Score > 0).sort((a, b) => b.bm25Score - a.bm25Score || a.entry.chunk.id.localeCompare(b.entry.chunk.id));
    const dense = candidates.filter((c) => c.vectorScore > 0).sort((a, b) => b.vectorScore - a.vectorScore || a.entry.chunk.id.localeCompare(b.entry.chunk.id));
    for (const list of [bm, dense]) list.forEach((c, i) => { c.rrfScore += 1 / (60 + i + 1); });
    const ranked = candidates.filter((c) => c.rrfScore > 0).sort((a, b) => b.rrfScore - a.rrfScore || a.entry.chunk.id.localeCompare(b.entry.chunk.id));
    const ordered = options.useMMR ? maximalMarginalRelevance(ranked, (c) => c.rrfScore / (2 / 61), (c) => c.entry.vector, ranked.length) : ranked;
    const chunks: RankedChunk[] = [];
    let used = 0;
    for (const c of ordered) {
      if (chunks.length >= topK) break;
      if (used + c.entry.chunk.tokenCount > maxTokens) continue;
      used += c.entry.chunk.tokenCount;
      chunks.push({ ...c.entry.chunk, bm25Score: c.bm25Score, vectorScore: c.vectorScore, rrfScore: c.rrfScore });
    }
    const context = chunks.map((c) => `${c.anchor} ${c.title}\n${c.content}`).join('\n\n');
    return { chunks, context, tokensUsed: used, latencyMs: performance.now() - start };
  }
}

// Shared only within a Node process. This is not durable or shared across serverless instances.
const globalStore = globalThis as typeof globalThis & { __kavoraRagStore?: HybridRetriever };
export const ragStore = globalStore.__kavoraRagStore ??= new HybridRetriever();

void ragStore.hydrateFromSupabaseIfNeeded();

import { randomUUID } from 'node:crypto';
import { isSupabaseConfigured, supabaseRpc, supabaseUpsert, supabaseSelectResult, supabaseDelete } from '../supabase/client';
import { cosineSimilarity, embed, maximalMarginalRelevance, tokenize, VECTOR_DIMENSIONS } from './vector-math';

export interface Document { id?: string; title: string; category?: string; content: string; ownerId?: string }
export interface Chunk {
  id: string; documentId: string; title: string; category?: string; content: string;
  tokenCount: number; anchor: string; ownerId?: string;
}
interface IndexedChunk { chunk: Chunk; vector: Float64Array; terms: Map<string, number>; length: number }
export interface RankedChunk extends Chunk { bm25Score: number; vectorScore: number; rrfScore: number }
export interface QueryOptions { topK?: number; maxTokens?: number; category?: string; useMMR?: boolean; ownerId?: string }

export const RAG_DOCUMENT_LIMITS = Object.freeze({
  requestBytes: 2_000_000,
  documentsPerOwner: 200,
  contentCharsPerDocument: 100_000,
  totalContentChars: 1_000_000,
});

export type RagQuotaErrorCode = 'RAG_DOCUMENT_QUOTA_EXCEEDED' | 'RAG_DOCUMENT_TOO_LARGE' | 'RAG_PAYLOAD_TOO_LARGE' | 'RAG_INVALID_DOCUMENT';

export class RagQuotaError extends Error {
  constructor(readonly code: RagQuotaErrorCode, message: string, readonly status: 400 | 413) {
    super(message);
    this.name = 'RagQuotaError';
  }
}

export function assertRagDocumentLimits(documents: readonly Document[]): void {
  if (documents.length > RAG_DOCUMENT_LIMITS.documentsPerOwner) {
    throw new RagQuotaError('RAG_DOCUMENT_QUOTA_EXCEEDED', 'Per-owner RAG document quota exceeded.', 413);
  }
  let totalChars = 0;
  for (const document of documents) {
    if (!document || typeof document.content !== 'string') {
      throw new RagQuotaError('RAG_INVALID_DOCUMENT', 'Each RAG document must have string content.', 400);
    }
    if (document.content.length > RAG_DOCUMENT_LIMITS.contentCharsPerDocument) {
      throw new RagQuotaError('RAG_DOCUMENT_TOO_LARGE', 'RAG document content exceeds the per-document limit.', 413);
    }
    totalChars += document.content.length;
  }
  if (totalChars > RAG_DOCUMENT_LIMITS.totalContentChars) {
    throw new RagQuotaError('RAG_PAYLOAD_TOO_LARGE', 'Total RAG document content exceeds the request limit.', 413);
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(documents);
  } catch {
    throw new RagQuotaError('RAG_INVALID_DOCUMENT', 'RAG documents must be JSON-serializable.', 400);
  }
  if (Buffer.byteLength(serialized, 'utf8') > RAG_DOCUMENT_LIMITS.requestBytes) {
    throw new RagQuotaError('RAG_PAYLOAD_TOO_LARGE', 'RAG document payload exceeds the request limit.', 413);
  }
}

export class RagPersistenceError extends Error {
  readonly code: 'PERSISTENCE_UNAVAILABLE' | 'PERSISTENCE_FAILED' | 'DATABASE_READ_FAILED' | 'INVALID_RAG_DOCUMENT';
  constructor(code: RagPersistenceError['code'], message: string) {
    super(message);
    this.name = 'RagPersistenceError';
    this.code = code;
  }
}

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

function namespaceId(ownerId: string | undefined, rawId: string): string {
  if (!ownerId) return rawId;
  const prefix = `${ownerId}:`;
  return rawId.startsWith(prefix) ? rawId : `${prefix}${rawId}`;
}

function unnamespaceId(ownerId: string | undefined, namespaced: string): string {
  if (!ownerId) return namespaced;
  const prefix = `${ownerId}:`;
  return namespaced.startsWith(prefix) ? namespaced.slice(prefix.length) : namespaced;
}

export class HybridRetriever {
  private entries = new Map<string, IndexedChunk>();
  private postings = new Map<string, Map<string, number>>();
  private hydration: Promise<void> | null = null;
  private changedDuringHydration = new Set<string>();
  private hydrationByOwner = new Map<string, Promise<void>>();
  private hydratedOwners = new Set<string>();

  async ensureHydrated(ownerId?: string): Promise<void> {
    if (ownerId !== undefined) {
      const existing = this.hydrationByOwner.get(ownerId);
      if (existing) return existing;
      if (this.hydratedOwners.has(ownerId)) return;
      if (!isSupabaseConfigured()) {
        if (process.env.NODE_ENV === 'production') throw new RagPersistenceError('PERSISTENCE_UNAVAILABLE', 'Durable RAG persistence is unavailable.');
        return;
      }
      const promise = (async () => {
        await persistenceQueue;
        const rows: { id: string; title: string; content: string; tags: unknown; owner_id?: string | null }[] = [];
        for (let offset = 0; ; offset += 1000) {
          const page = await supabaseSelectResult<typeof rows[number]>(
            'kavora_rag_documents',
            `select=id,title,content,tags,owner_id&owner_id=eq.${encodeURIComponent(ownerId)}&order=id.asc&limit=1000&offset=${offset}`,
          );
          if (!page.ok) throw new RagPersistenceError('DATABASE_READ_FAILED', page.error.message);
          const ownedPage = page.data.filter((row) => !!row && row.owner_id === ownerId);
          if (ownedPage.some((row) => typeof row.id !== 'string' || typeof row.title !== 'string' || typeof row.content !== 'string')) {
            throw new RagPersistenceError('DATABASE_READ_FAILED', 'Supabase returned malformed RAG document rows.');
          }
          rows.push(...ownedPage);
          if (page.data.length < 1000) break;
        }
        const documents = rows
          .filter((row) => !this.changedDuringHydration.has(row.id))
          .map((row) => {
            const rawId = unnamespaceId(ownerId, row.id);
            return {
              id: rawId,
              title: row.title,
              content: row.content,
              category: Array.isArray(row.tags) && typeof row.tags[0] === 'string' ? row.tags[0] : undefined,
              ownerId,
            };
          });
        if (documents.length) this.index(documents, { persist: false });
        this.hydratedOwners.add(ownerId);
      })().finally(() => {
        this.hydrationByOwner.delete(ownerId);
      });
      this.hydrationByOwner.set(ownerId, promise);
      return promise;
    }
    return this.hydrateFromSupabaseIfNeeded();
  }

  async hydrateFromSupabaseIfNeeded(): Promise<void> {
    if (this.hydration) return this.hydration;
    if (this.entries.size || !isSupabaseConfigured()) {
      if (!isSupabaseConfigured() && process.env.NODE_ENV === 'production') throw new RagPersistenceError('PERSISTENCE_UNAVAILABLE', 'Durable RAG persistence is unavailable.');
      return;
    }
    this.changedDuringHydration.clear();
    this.hydration = (async () => {
      await persistenceQueue;
      const rows: { id: string; title: string; content: string; tags: unknown; owner_id?: string | null }[] = [];
      for (let offset = 0; ; offset += 1000) {
        const page = await supabaseSelectResult<typeof rows[number]>('kavora_rag_documents', `select=id,title,content,tags,owner_id&order=id.asc&limit=1000&offset=${offset}`);
        if (!page.ok) throw new RagPersistenceError('DATABASE_READ_FAILED', page.error.message);
        if (page.data.some((row) => !row || typeof row.id !== 'string' || typeof row.title !== 'string' || typeof row.content !== 'string')) {
          throw new RagPersistenceError('DATABASE_READ_FAILED', 'Supabase returned malformed RAG document rows.');
        }
        rows.push(...page.data);
        if (page.data.length < 1000) break;
      }
      const documents = rows.filter((row) => !this.changedDuringHydration.has(row.id))
        .map((row) => {
          // This legacy unscoped helper can hydrate rows without an owner, but user-facing
          // queries always provide ownerId and the query filter requires exact ownership.
          const rowOwner = typeof row.owner_id === 'string' && row.owner_id.length > 0 ? row.owner_id : undefined;
          const rawId = unnamespaceId(rowOwner, row.id);
          return { id: rawId, title: row.title, content: row.content, category: Array.isArray(row.tags) && typeof row.tags[0] === 'string' ? row.tags[0] : undefined, ownerId: rowOwner };
        });
      if (documents.length) this.index(documents, { persist: false });
    })().finally(() => { this.hydration = null; });
    return this.hydration;
  }

  listDocumentIdsForOwner(ownerId: string): string[] {
    const ids = new Set<string>();
    for (const entry of this.entries.values()) {
      if (entry.chunk.ownerId === ownerId) ids.add(entry.chunk.documentId);
    }
    return [...ids];
  }

  removeDocument(id: string, ownerId?: string): void {
    const effectiveOwner = ownerId;
    const namespaced = namespaceId(effectiveOwner, id);
    if (this.hydration) this.changedDuringHydration.add(namespaced);
    if (effectiveOwner) this.changedDuringHydration.add(namespaced);
    for (const [key, entry] of this.entries) {
      if (entry.chunk.documentId === namespaced && (effectiveOwner === undefined || entry.chunk.ownerId === effectiveOwner)) this.remove(key);
    }
    if (isSupabaseConfigured()) {
      if (effectiveOwner !== undefined) {
        persistenceQueue = persistenceQueue.then(() => supabaseDelete('kavora_rag_documents', namespaced, effectiveOwner)).catch(() => false);
      } else {
        persistenceQueue = persistenceQueue.then(() => supabaseDelete('kavora_rag_documents', namespaced)).catch(() => false);
      }
    }
  }

  async removeDocumentAndPersist(id: string, ownerId?: string): Promise<boolean> {
    const namespaced = namespaceId(ownerId, id);
    if (!isSupabaseConfigured()) {
      if (process.env.NODE_ENV === 'production') throw new RagPersistenceError('PERSISTENCE_UNAVAILABLE', 'Durable RAG persistence is unavailable.');
      for (const [key, entry] of this.entries) {
        if (entry.chunk.documentId === namespaced && (ownerId === undefined || entry.chunk.ownerId === ownerId)) this.remove(key);
      }
      return false;
    }
    const result = ownerId !== undefined
      ? await supabaseDelete('kavora_rag_documents', namespaced, ownerId)
      : await supabaseDelete('kavora_rag_documents', namespaced);
    if (!result) throw new RagPersistenceError('PERSISTENCE_FAILED', 'RAG document deletion failed.');
    if (this.hydration) this.changedDuringHydration.add(namespaced);
    if (ownerId) this.changedDuringHydration.add(namespaced);
    for (const [key, entry] of this.entries) {
      if (entry.chunk.documentId === namespaced && (ownerId === undefined || entry.chunk.ownerId === ownerId)) this.remove(key);
    }
    persistenceQueue = persistenceQueue.then(() => true);
    return true;
  }

  index(documents: Document[], options: { maxTokens?: number; overlap?: number; persist?: boolean; ownerId?: string } = {}) {
    const prepared = documents.map((doc) => {
      const effectiveOwner = options.ownerId ?? doc.ownerId;
      const rawId = doc.id ?? randomUUID();
      const id = namespaceId(effectiveOwner, rawId);
      return { doc, id, effectiveOwner, pieces: chunkText(doc.content, options.maxTokens, options.overlap) };
    });
    if (this.hydration && options.persist !== false) for (const { id } of prepared) this.changedDuringHydration.add(id);
    // Re-indexing a document ID replaces its previous chunks rather than accumulating stale results.
    for (const { id } of prepared) {
      for (const [key, entry] of this.entries) if (entry.chunk.documentId === id) this.remove(key);
    }
    let chunksAdded = 0;
    for (const { doc, id, effectiveOwner, pieces } of prepared) {
      pieces.forEach((content, index) => {
        const key = `${id}:${index}`;
        const words = tokenize(content);
        const terms = new Map<string, number>();
        for (const word of words) terms.set(word, (terms.get(word) ?? 0) + 1);
        const chunk: Chunk = { id: key, documentId: id, title: doc.title, category: doc.category, content, tokenCount: countTokens(content), anchor: `[${encodeURIComponent(id)}:${index + 1}]`, ownerId: effectiveOwner };
        this.entries.set(key, { chunk, vector: embed(content), terms, length: words.length });
        for (const [term, frequency] of terms) {
          if (!this.postings.has(term)) this.postings.set(term, new Map());
          this.postings.get(term)!.set(key, frequency);
        }
        chunksAdded++;
      });
    }
    if (options.persist !== false && isSupabaseConfigured()) {
      const rows = prepared.map(({ doc, id, effectiveOwner }) => {
        const row: Record<string, unknown> = { id, title: doc.title, content: doc.content, tags: doc.category ? [doc.category] : [], updated_at: new Date().toISOString() };
        if (effectiveOwner !== undefined) row.owner_id = effectiveOwner;
        return row;
      });
      // Serialize writes so a later re-index cannot be overwritten by an earlier request.
      persistenceQueue = persistenceQueue.then(() => supabaseUpsert('kavora_rag_documents', rows)).catch(() => false);
    }
    return { documentsIndexed: documents.length, chunksIndexed: chunksAdded, vectorIndex: this.stats() };
  }

  async indexAndPersist(documents: Document[], options: { maxTokens?: number; overlap?: number; ownerId?: string } = {}): Promise<{ documentsIndexed: number; chunksIndexed: number; vectorIndex: { dimensions: number; vectors: number; terms: number }; persisted: boolean }> {
    assertRagDocumentLimits(documents);
    const effectiveOwner = options.ownerId;
    const withIds = documents.map((doc) => {
      const owner = effectiveOwner ?? doc.ownerId;
      const rawId = doc.id ?? randomUUID();
      return { ...doc, id: rawId, ownerId: owner };
    });
    if (effectiveOwner !== undefined) {
      await this.ensureHydrated(effectiveOwner);
      const resultingIds = new Set(this.listDocumentIdsForOwner(effectiveOwner));
      for (const doc of withIds) resultingIds.add(namespaceId(effectiveOwner, doc.id!));
      if (resultingIds.size > RAG_DOCUMENT_LIMITS.documentsPerOwner) {
        throw new RagQuotaError('RAG_DOCUMENT_QUOTA_EXCEEDED', 'Per-owner RAG document quota exceeded.', 413);
      }
    }
    if (!isSupabaseConfigured()) {
      if (process.env.NODE_ENV === 'production') throw new RagPersistenceError('PERSISTENCE_UNAVAILABLE', 'Durable RAG persistence is unavailable.');
      const result = this.index(withIds, { maxTokens: options.maxTokens, overlap: options.overlap, ownerId: effectiveOwner, persist: false });
      return { ...result, persisted: false };
    }
    const rows = withIds.map((doc) => {
      const owner = effectiveOwner ?? doc.ownerId;
      const id = namespaceId(owner, doc.id!);
      const row: Record<string, unknown> = { id, title: doc.title, content: doc.content, tags: doc.category ? [doc.category] : [], updated_at: new Date().toISOString() };
      if (owner !== undefined) row.owner_id = owner;
      return row;
    });
    await persistenceQueue;
    const ok = await supabaseUpsert('kavora_rag_documents', rows);
    if (!ok) throw new RagPersistenceError('PERSISTENCE_FAILED', 'RAG document persistence failed.');
    persistenceQueue = persistenceQueue.then(() => true);
    const result = this.index(withIds, { maxTokens: options.maxTokens, overlap: options.overlap, ownerId: effectiveOwner, persist: false });
    return { ...result, persisted: true };
  }

  async replaceForOwnerAndPersist(ownerId: string, documents: Document[]): Promise<{ documentsIndexed: number; chunksIndexed: number; vectorIndex: { dimensions: number; vectors: number; terms: number }; persisted: boolean; deleted: number }> {
    assertRagDocumentLimits(documents);
    await this.ensureHydrated(ownerId);
    const withIds = documents.map((doc) => ({ ...doc, id: doc.id ?? randomUUID(), ownerId }));

    if (!isSupabaseConfigured()) {
      if (process.env.NODE_ENV === 'production') throw new RagPersistenceError('PERSISTENCE_UNAVAILABLE', 'Durable RAG persistence is unavailable.');
      for (const [key, entry] of this.entries) if (entry.chunk.ownerId === ownerId) this.remove(key);
      const indexed = this.index(withIds, { ownerId, persist: false });
      return { ...indexed, persisted: false, deleted: 0 };
    }

    const rows = withIds.map((doc) => ({
      id: namespaceId(ownerId, doc.id!), owner_id: ownerId, title: doc.title,
      content: doc.content, tags: doc.category ? [doc.category] : [],
      updated_at: new Date().toISOString(),
    }));
    const operation = persistenceQueue.then(async () => {
      const result = await supabaseRpc<{ deleted: number; documentsIndexed: number }>(
        'kavora_replace_rag_documents', { p_owner_id: ownerId, p_documents: rows },
      );
      if (!result.ok || !Number.isSafeInteger(result.data?.deleted) || result.data.deleted < 0) {
        throw new RagPersistenceError('PERSISTENCE_FAILED', 'Atomic RAG replacement failed.');
      }
      for (const [key, entry] of this.entries) if (entry.chunk.ownerId === ownerId) this.remove(key);
      const indexed = this.index(withIds, { ownerId, persist: false });
      this.hydratedOwners.add(ownerId);
      return { ...indexed, persisted: true, deleted: result.data.deleted };
    });
    persistenceQueue = operation.then(() => true, () => false);
    return operation;
  }

  /** Delete only fully-qualified documents belonging to this owner, atomically. */
  async removeDocumentsAndPersist(ids: string[], ownerId: string): Promise<number> {
    if (!ownerId.trim() || ids.length > RAG_DOCUMENT_LIMITS.documentsPerOwner) {
      throw new RagPersistenceError('INVALID_RAG_DOCUMENT', 'Invalid owner or document deletion batch.');
    }
    const namespacedIds = [...new Set(ids.map((id) => namespaceId(ownerId, id)))];
    if (namespacedIds.some((id) => !id.startsWith(`${ownerId}:`) || id.length > 512)) {
      throw new RagPersistenceError('INVALID_RAG_DOCUMENT', 'Invalid owner-scoped document id.');
    }
    const operation = persistenceQueue.then(async () => {
      if (isSupabaseConfigured()) {
        const result = await supabaseRpc<number>('kavora_delete_rag_documents', {
          p_owner_id: ownerId, p_document_ids: namespacedIds,
        });
        if (!result.ok || !Number.isSafeInteger(result.data) || result.data < 0) {
          throw new RagPersistenceError('PERSISTENCE_FAILED', 'Atomic RAG deletion failed.');
        }
        for (const id of namespacedIds) {
          for (const [key, entry] of this.entries) {
            if (entry.chunk.documentId === id && entry.chunk.ownerId === ownerId) this.remove(key);
          }
        }
        return result.data;
      }
      if (process.env.NODE_ENV === 'production') {
        throw new RagPersistenceError('PERSISTENCE_UNAVAILABLE', 'Durable RAG persistence is unavailable.');
      }
      let deleted = 0;
      for (const id of namespacedIds) {
        for (const [key, entry] of this.entries) {
          if (entry.chunk.documentId === id && entry.chunk.ownerId === ownerId) {
            this.remove(key); deleted++;
          }
        }
      }
      return deleted;
    });
    persistenceQueue = operation.then(() => true, () => false);
    return operation;
  }

  async awaitPersistence(): Promise<boolean> {
    return persistenceQueue;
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
    // Fire-and-forget warm-up only: failures surface on the request-time
    // `ensureHydrated` path (503 PERSISTENCE_UNAVAILABLE), never as an
    // unhandled rejection at module scope or inside a read query.
    if (!this.entries.size) void this.hydrateFromSupabaseIfNeeded().catch(() => undefined);
    const start = performance.now();
    const topK = options.topK ?? 5, maxTokens = options.maxTokens ?? 2048;
    const entries = [...this.entries.values()].filter((e) => {
      if (options.category !== undefined && e.chunk.category !== options.category) return false;
      if (options.ownerId !== undefined && e.chunk.ownerId !== options.ownerId) return false;
      return true;
    });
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
    const ordered = options.useMMR ? maximalMarginalRelevance(ranked, (c) => c.rrfScore / (2 / 61), (c) => c.entry.vector, Math.min(ranked.length, Math.max(topK * 4, 64))) : ranked;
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

// Best-effort warm-up so the first request is not a cold start. Importing this
// module during `next build` page-data collection must never throw: building a
// route does not require a persistence backend, and a missing Supabase config in
// the build environment previously produced repeated `RagPersistenceError`
// logs. Request-time hydration (`ensureHydrated`) still fails closed with 503
// PERSISTENCE_UNAVAILABLE when persistence is required but unavailable.
const isBuildPhase = process.env.NEXT_PHASE === 'phase-production-build';
if (!isBuildPhase && isSupabaseConfigured()) {
  void ragStore.hydrateFromSupabaseIfNeeded().catch((error: unknown) => {
    console.warn(
      '[kavora] RAG warm-up hydration did not complete:',
      error instanceof Error ? error.message : error,
    );
  });
}

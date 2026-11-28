/** Deterministic, local feature-hashing embeddings. These are lexical, not model embeddings. */
export const VECTOR_DIMENSIONS = 128;

export function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
}

function hash(value: string): number {
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) h = Math.imul(h ^ value.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function normalize(vector: Float64Array): Float64Array {
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  return norm ? vector.map((value) => value / norm) : new Float64Array(vector.length);
}

export function embed(text: string): Float64Array {
  const vector = new Float64Array(VECTOR_DIMENSIONS);
  for (const token of tokenize(text)) {
    const features = [`w:${token}`];
    const padded = `^${token}$`;
    for (let n = 3; n <= 4; n++) {
      for (let i = 0; i + n <= padded.length; i++) features.push(`g:${padded.slice(i, i + n)}`);
    }
    for (const feature of features) {
      const h = hash(feature);
      vector[h % VECTOR_DIMENSIONS] += (h & 128 ? -1 : 1) / Math.sqrt(features.length);
    }
  }
  return normalize(vector);
}

export function cosineSimilarity(a: Float64Array, b: Float64Array): number {
  if (a.length !== b.length) throw new Error('Vectors must have equal dimensions.');
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i];
  }
  return aa && bb ? Math.max(-1, Math.min(1, dot / Math.sqrt(aa * bb))) : 0;
}

export function maximalMarginalRelevance<T>(
  candidates: T[], relevance: (item: T) => number, vector: (item: T) => Float64Array,
  limit: number, lambda = 0.7, duplicateThreshold = 0.95,
): T[] {
  const remaining = [...candidates];
  const selected: T[] = [];
  while (remaining.length && selected.length < limit) {
    let best = -1, bestScore = -Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const similarity = selected.length
        ? Math.max(...selected.map((item) => cosineSimilarity(vector(item), vector(remaining[i])))) : 0;
      if (similarity >= duplicateThreshold) continue;
      const score = lambda * relevance(remaining[i]) - (1 - lambda) * Math.max(0, similarity);
      if (score > bestScore) { best = i; bestScore = score; }
    }
    if (best === -1) break;
    selected.push(remaining.splice(best, 1)[0]);
  }
  return selected;
}

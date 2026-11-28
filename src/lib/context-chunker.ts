import { estimateMarkdownTokens } from "./token-estimator";

const HASH = String.fromCharCode(35);
const FENCE = "```";

export const DEFAULT_MAX_TOKENS_PER_CHUNK = 400;
export const DEFAULT_TOKEN_BUDGET = 1200;
export const DEFAULT_TOP_K = 5;

export interface SemanticChunk {
  id: string;
  heading: string;
  headingLevel: number;
  content: string;
  tokenCount: number;
  startLine: number;
  endLine: number;
  index: number;
}

export interface ChunkOptions {
  maxTokens?: number;
}

export interface RetrievalSource {
  id: string;
  title: string;
  content: string;
}

export interface ScoredChunk {
  chunk: SemanticChunk;
  sourceId: string;
  sourceTitle: string;
  score: number;
}

export interface RetrievalOptions {
  topK?: number;
  tokenBudget?: number;
  maxTokensPerChunk?: number;
}

export interface RankedSource {
  source: RetrievalSource;
  score: number;
}

const STOPWORDS = new Set<string>([
  "a",
  "an",
  "the",
  "and",
  "or",
  "but",
  "if",
  "then",
  "else",
  "for",
  "to",
  "of",
  "in",
  "on",
  "at",
  "by",
  "with",
  "from",
  "as",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "what",
  "how",
  "when",
  "where",
  "which",
  "who",
  "whom",
  "this",
  "that",
  "these",
  "those",
  "it",
  "its",
  "do",
  "does",
  "did",
  "can",
  "could",
  "should",
  "would",
  "will",
  "shall",
  "may",
  "might",
  "must",
  "have",
  "has",
  "had",
  "having",
  "not",
  "no",
  "yes",
  "so",
  "such",
  "than",
  "too",
  "very",
  "just",
  "about",
  "into",
  "over",
  "after",
  "before",
  "between",
  "through",
  "during",
  "each",
  "other",
  "more",
  "most",
  "some",
  "any",
  "all",
  "per",
  "via",
]);

interface LineEntry {
  text: string;
  lineNumber: number;
}

interface Section {
  heading: string;
  headingLevel: number;
  lines: LineEntry[];
}

interface Block {
  lines: LineEntry[];
  startLine: number;
  endLine: number;
  isCode: boolean;
}

function sanitizeMaxTokens(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_MAX_TOKENS_PER_CHUNK;
  }
  return Math.floor(value);
}

function sanitizeTopK(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_TOP_K;
  }
  return Math.floor(value);
}

function sanitizeBudget(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return DEFAULT_TOKEN_BUDGET;
  }
  return Math.floor(value);
}

export function estimateChunkTokens(text: string): number {
  if (typeof text !== "string" || !text.trim()) return 0;
  return estimateMarkdownTokens(text);
}

export function tokenize(text: string): string[] {
  if (typeof text !== "string" || !text.trim()) return [];
  const matches = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return matches.filter((token) => token.length >= 2 && !STOPWORDS.has(token));
}

export function buildDocumentFrequencies(documents: readonly string[]): Map<string, number> {
  const frequencies = new Map<string, number>();
  for (const document of documents) {
    if (typeof document !== "string") continue;
    const unique = new Set(tokenize(document));
    for (const term of unique) {
      frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
    }
  }
  return frequencies;
}

export function computeIdf(documentFrequency: number, totalDocs: number): number {
  const safeTotal = Math.max(1, totalDocs);
  const safeFrequency = Math.max(0, documentFrequency);
  return Math.log((safeTotal + 1) / (safeFrequency + 1)) + 1;
}

export function scoreChunkAgainstQuery(
  chunkText: string,
  queryTokens: readonly string[],
  idf: Map<string, number>,
  totalDocs: number,
): number {
  if (typeof chunkText !== "string" || !chunkText.trim()) return 0;
  if (!Array.isArray(queryTokens) || queryTokens.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const token of tokenize(chunkText)) {
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  let score = 0;
  for (const queryToken of new Set(queryTokens)) {
    const termFrequency = counts.get(queryToken) ?? 0;
    if (termFrequency > 0) {
      score += termFrequency * computeIdf(idf.get(queryToken) ?? 0, totalDocs);
    }
  }
  return score;
}

function parseHeading(line: string): { level: number; text: string } | null {
  const trimmed = line.trimStart();
  if (!trimmed.startsWith(HASH)) return null;
  let level = 0;
  while (level < trimmed.length && trimmed[level] === HASH) level += 1;
  if (level === 0 || level > 6) return null;
  const rest = trimmed.slice(level);
  if (rest.length > 0 && rest[0] !== " " && rest[0] !== "\t") return null;
  let text = rest.trim();
  while (text.endsWith(HASH)) {
    text = text.slice(0, -1).trimEnd();
  }
  if (!text) return null;
  return { level, text };
}

function isFenceLine(line: string): boolean {
  return line.trimStart().startsWith(FENCE);
}

function isBlankLine(line: string): boolean {
  return line.trim() === "";
}

function isListLine(line: string): boolean {
  const trimmed = line.trimStart();
  if (trimmed.startsWith("- ") || trimmed.startsWith("* ") || trimmed.startsWith("+ ")) {
    return true;
  }
  return /^\d+\.\s/.test(trimmed);
}

function splitBlocks(lines: readonly LineEntry[]): Block[] {
  const blocks: Block[] = [];
  let current: LineEntry[] = [];
  let currentIsCode = false;
  let inFence = false;

  const flush = () => {
    if (current.length === 0) return;
    blocks.push({
      lines: [...current],
      startLine: current[0].lineNumber,
      endLine: current[current.length - 1].lineNumber,
      isCode: currentIsCode,
    });
    current = [];
  };

  for (const line of lines) {
    const text = line.text;
    if (isFenceLine(text)) {
      if (!inFence) {
        flush();
        currentIsCode = true;
        inFence = true;
        current.push(line);
      } else {
        current.push(line);
        inFence = false;
        flush();
        currentIsCode = false;
      }
      continue;
    }
    if (inFence) {
      current.push(line);
      continue;
    }
    if (isBlankLine(text)) {
      flush();
      currentIsCode = false;
      continue;
    }
    if (isListLine(text)) {
      if (current.length > 0 && !currentIsCode && !isListLine(current[current.length - 1].text)) {
        flush();
      }
      current.push(line);
      continue;
    }
    if (current.length > 0 && isListLine(current[current.length - 1].text)) {
      flush();
      currentIsCode = false;
    }
    current.push(line);
  }
  flush();
  return blocks;
}

function splitLongLine(line: string, maxTokens: number): string[] {
  const charsPerChunk = Math.max(1, maxTokens * 4);
  const parts: string[] = [];
  for (let index = 0; index < line.length; index += charsPerChunk) {
    parts.push(line.slice(index, index + charsPerChunk));
  }
  return parts.length > 0 ? parts : [line];
}

function splitByLines(text: string, maxTokens: number): string[] {
  const lines = text.split("\n");
  const parts: string[] = [];
  let buffer: string[] = [];

  const flush = () => {
    if (buffer.length > 0) {
      parts.push(buffer.join("\n"));
      buffer = [];
    }
  };

  for (const line of lines) {
    if (estimateChunkTokens(line) > maxTokens) {
      flush();
      parts.push(...splitLongLine(line, maxTokens));
      continue;
    }
    const candidate = [...buffer, line].join("\n");
    if (buffer.length > 0 && estimateChunkTokens(candidate) > maxTokens) {
      flush();
    }
    buffer.push(line);
  }
  flush();
  return parts.length > 0 ? parts : [text];
}

function splitByWords(text: string, maxTokens: number): string[] {
  const words = text.split(/\s+/).filter((word) => word.length > 0);
  const parts: string[] = [];
  let buffer: string[] = [];

  const flush = () => {
    if (buffer.length > 0) {
      parts.push(buffer.join(" "));
      buffer = [];
    }
  };

  for (const word of words) {
    if (estimateChunkTokens(word) > maxTokens) {
      flush();
      parts.push(...splitLongLine(word, maxTokens));
      continue;
    }
    const candidate = [...buffer, word].join(" ");
    if (buffer.length > 0 && estimateChunkTokens(candidate) > maxTokens) {
      flush();
    }
    buffer.push(word);
  }
  flush();
  return parts.length > 0 ? parts : [text];
}

function splitBySentences(text: string, maxTokens: number): string[] {
  const sentences = text.match(/[^.!?]+[.!?]+["']?\s*/g) ?? [text];
  const parts: string[] = [];
  let buffer = "";

  const flush = () => {
    if (buffer.trim()) {
      parts.push(buffer.trim());
      buffer = "";
    }
  };

  for (const sentence of sentences) {
    const trimmed = sentence.trim();
    if (!trimmed) continue;
    if (estimateChunkTokens(trimmed) > maxTokens) {
      flush();
      parts.push(...splitByWords(trimmed, maxTokens));
      continue;
    }
    const candidate = buffer ? `${buffer} ${trimmed}` : trimmed;
    if (buffer && estimateChunkTokens(candidate) > maxTokens) {
      flush();
      buffer = trimmed;
    } else {
      buffer = candidate;
    }
  }
  flush();
  return parts.length > 0 ? parts : [text];
}

function splitBlockText(text: string, isCode: boolean, maxTokens: number): string[] {
  if (estimateChunkTokens(text) <= maxTokens) return [text];
  if (isCode) return splitByLines(text, maxTokens);
  return splitBySentences(text, maxTokens);
}

export function chunkDocument(content: string, options?: ChunkOptions): SemanticChunk[] {
  if (typeof content !== "string" || !content.trim()) return [];
  const maxTokens = sanitizeMaxTokens(options?.maxTokens);
  const rawLines = content.replace(/\r\n?/g, "\n").split("\n");

  const sections: Section[] = [];
  let current: Section = { heading: "General", headingLevel: 0, lines: [] };
  sections.push(current);
  let inFence = false;

  rawLines.forEach((raw, index) => {
    const lineNumber = index + 1;
    if (!inFence) {
      const heading = parseHeading(raw);
      if (heading) {
        current = { heading: heading.text, headingLevel: heading.level, lines: [] };
        sections.push(current);
        return;
      }
    }
    if (isFenceLine(raw)) inFence = !inFence;
    current.lines.push({ text: raw, lineNumber });
  });

  const chunks: SemanticChunk[] = [];
  let index = 0;
  for (const section of sections) {
    const blocks = splitBlocks(section.lines);
    for (const block of blocks) {
      const blockText = block.lines.map((entry) => entry.text).join("\n").trim();
      if (!blockText) continue;
      const parts = splitBlockText(blockText, block.isCode, maxTokens);
      for (const part of parts) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        chunks.push({
          id: `chunk-${index}`,
          heading: section.heading,
          headingLevel: section.headingLevel,
          content: trimmed,
          tokenCount: estimateChunkTokens(trimmed),
          startLine: block.startLine,
          endLine: block.endLine,
          index,
        });
        index += 1;
      }
    }
  }
  return chunks;
}

export function totalChunkTokens(chunks: readonly SemanticChunk[]): number {
  if (!Array.isArray(chunks) || chunks.length === 0) return 0;
  return chunks.reduce((sum, chunk) => sum + chunk.tokenCount, 0);
}

export function retrieveRelevantChunks(
  query: string,
  sources: readonly RetrievalSource[],
  options?: RetrievalOptions,
): ScoredChunk[] {
  if (typeof query !== "string" || !query.trim()) return [];
  if (!Array.isArray(sources) || sources.length === 0) return [];
  const queryTokens = [...new Set(tokenize(query))];
  if (queryTokens.length === 0) return [];

  const topK = sanitizeTopK(options?.topK);
  const tokenBudget = sanitizeBudget(options?.tokenBudget);
  const maxTokensPerChunk = sanitizeMaxTokens(options?.maxTokensPerChunk);

  interface Candidate {
    chunk: SemanticChunk;
    sourceId: string;
    sourceTitle: string;
  }

  const candidates: Candidate[] = [];
  for (const source of sources) {
    if (!source || typeof source.content !== "string" || !source.content.trim()) continue;
    const chunks = chunkDocument(source.content, { maxTokens: maxTokensPerChunk });
    for (const chunk of chunks) {
      candidates.push({ chunk, sourceId: source.id, sourceTitle: source.title });
    }
  }
  if (candidates.length === 0) return [];

  const idf = buildDocumentFrequencies(
    candidates.map(
      (candidate) =>
        `${candidate.sourceTitle}\n${candidate.chunk.heading}\n${candidate.chunk.content}`,
    ),
  );
  const totalDocs = candidates.length;

  const scored: ScoredChunk[] = [];
  for (const candidate of candidates) {
    const contentScore = scoreChunkAgainstQuery(candidate.chunk.content, queryTokens, idf, totalDocs);
    const headingScore = scoreChunkAgainstQuery(candidate.chunk.heading, queryTokens, idf, totalDocs);
    const titleScore = scoreChunkAgainstQuery(candidate.sourceTitle, queryTokens, idf, totalDocs);
    const score = contentScore + headingScore * 1.5 + titleScore * 2;
    if (score > 0) {
      scored.push({
        chunk: candidate.chunk,
        sourceId: candidate.sourceId,
        sourceTitle: candidate.sourceTitle,
        score,
      });
    }
  }

  scored.sort(
    (left, right) =>
      right.score - left.score ||
      left.chunk.tokenCount - right.chunk.tokenCount ||
      left.chunk.index - right.chunk.index,
  );

  const selected: ScoredChunk[] = [];
  let used = 0;
  for (const item of scored) {
    if (selected.length >= topK) break;
    if (used + item.chunk.tokenCount > tokenBudget) continue;
    selected.push(item);
    used += item.chunk.tokenCount;
  }
  return selected;
}

export function rankSourcesByQuery(
  query: string,
  sources: readonly RetrievalSource[],
): RankedSource[] {
  if (typeof query !== "string" || !query.trim()) return [];
  if (!Array.isArray(sources) || sources.length === 0) return [];
  const queryTokens = [...new Set(tokenize(query))];
  if (queryTokens.length === 0) return [];
  const idf = buildDocumentFrequencies(
    sources.map((source) => `${source.title}\n${source.content}`),
  );
  const totalDocs = sources.length;
  const ranked: RankedSource[] = [];
  for (const source of sources) {
    if (!source || typeof source.content !== "string") continue;
    const contentScore = scoreChunkAgainstQuery(source.content, queryTokens, idf, totalDocs);
    const titleScore = scoreChunkAgainstQuery(source.title, queryTokens, idf, totalDocs);
    const score = contentScore + titleScore * 2;
    if (score > 0) ranked.push({ source, score });
  }
  ranked.sort((left, right) => right.score - left.score);
  return ranked;
}

export function getRetrievalTokenCost(results: readonly ScoredChunk[]): number {
  if (!Array.isArray(results) || results.length === 0) return 0;
  return results.reduce((sum, result) => sum + result.chunk.tokenCount, 0);
}

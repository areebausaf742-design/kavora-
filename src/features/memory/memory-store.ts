import { estimateMarkdownTokens } from "@/lib/token-estimator";

export type MemoryCategory =
  | "Architecture"
  | "Codebase Rules"
  | "Domain Knowledge"
  | "Persona";

export const MEMORY_CATEGORIES: readonly MemoryCategory[] = [
  "Architecture",
  "Codebase Rules",
  "Domain Knowledge",
  "Persona",
] as const;

export const MEMORY_STORAGE_KEY = "kavora.memory.v1";
export const MEMORY_BUDGET_TOKENS = 4000;

export interface MemoryItem {
  id: string;
  title: string;
  category: MemoryCategory;
  content: string;
  pinned: boolean;
  tokenCount: number;
  updatedAt: string;
}

export interface CreateMemoryInput {
  title: string;
  category: MemoryCategory;
  content: string;
  pinned?: boolean;
}

const HASH = String.fromCharCode(35);
const FENCE_TS = "```tsx";
const FENCE_END = "```";
const DEFAULT_UPDATED_AT = "2026-11-28T00:00:00.000Z";

function md(lines: string[]): string {
  return lines.join("\n");
}

export function computeTokenCount(content: string): number {
  if (typeof content !== "string" || !content.trim()) return 0;
  return estimateMarkdownTokens(content);
}

const designContent = md([
  `${HASH}${HASH} Design Tokens`,
  "",
  "Kavora uses semantic design tokens for every visual decision. Surfaces, text, borders, and accents come from named tokens such as background, surface, elevated, border, text, muted text, and accent. Components must use these tokens through utility classes so dark and light themes stay consistent without overrides.",
  "",
  `${HASH}${HASH} Zero Raw Pixel Law`,
  "",
  "Never introduce raw color values or raw dimensional values in component sources. Prefer spacing, radius, type, and shadow tokens over literal measurements. When a new value is needed, add a token first and reference it by name. This keeps the interface calm, accessible, and easy to review.",
  "",
  "- Use semantic surface classes for panels and cards.",
  "- Use tabular numerals for every token count and budget meter.",
  "- Keep focus rings visible with the shared focus token.",
  "",
  `${HASH}${HASH} Example`,
  "",
  FENCE_TS,
  "export function Panel({ children }: { children: ReactNode }) {",
  "  return <section className=\"rounded-[var(--radius-lg)] border border-border bg-surface p-5\">{children}</section>;",
  "}",
  FENCE_END,
  "",
  "The example above uses radius, border, and surface tokens only. No literal color or literal size appears in the component.",
]);

const nextjsContent = md([
  `${HASH}${HASH} App Router Structure`,
  "",
  "Kavora uses the Next.js App Router. Routes live under the app directory as page files, shared layout wraps every route, and metadata is exported from server modules. Keep route folders small and colocate feature code under features so the router stays predictable.",
  "",
  `${HASH}${HASH} Server and Client Boundaries`,
  "",
  "Server components are the default. Mark a module as client only when it needs interaction, browser APIs, or local state. Keep data fetching in server components and pass serializable props to client islands. This keeps bundles small and rendering fast.",
  "",
  "- Export metadata from server pages for titles and descriptions.",
  "- Use loading and error boundaries at the route level.",
  "- Keep client components focused on interaction, not data fetching.",
  "",
  `${HASH}${HASH} Routing Rules`,
  "",
  "Use semantic route names that match the product language. The memory studio lives at the memory route and links back to the main workspace. Avoid nested layouts unless a section truly needs its own chrome.",
]);

const apiContent = md([
  `${HASH}${HASH} Authentication`,
  "",
  "API routes must validate every request before any business logic runs. Treat session data as untrusted until it passes schema validation. Never expose internal error details to clients. Return clear status codes and stable error shapes so the interface can render helpful feedback.",
  "",
  `${HASH}${HASH} Rate Limits`,
  "",
  "Rate limiting protects shared resources and keeps latency predictable. Apply limits per client and per route, return a retry hint when a limit is reached, and log limit events for review. Keep limits generous for normal use and strict for expensive operations.",
  "",
  "- Validate request bodies with a strict schema.",
  "- Limit payload size and reject oversized requests early.",
  "- Keep secrets on the server and never ship them to the browser.",
  "",
  `${HASH}${HASH} Error Contract`,
  "",
  "Every error response includes a stable code and a human readable message. The interface shows the message and keeps the code for support. Avoid leaking stack traces or internal identifiers in error payloads.",
]);

const executiveContent = md([
  `${HASH}${HASH} Voice`,
  "",
  "Write like a calm executive. Lead with the outcome, keep sentences short, and prefer plain words over jargon. Every update answers three questions in the first lines: what changed, why it matters, and what happens next.",
  "",
  `${HASH}${HASH} Structure`,
  "",
  "Use a short headline, a brief context paragraph, and a compact list of decisions or next steps. Keep lists parallel and scannable. End with one clear ask when a decision is needed.",
  "",
  "- Start with the result, then the reasoning.",
  "- Quantify impact with token counts, dates, or percentages when available.",
  "- Separate facts from recommendations.",
  "",
  `${HASH}${HASH} What to Avoid`,
  "",
  "Avoid hedging, filler, and long throat clearing. Do not bury the ask at the end of a long paragraph. If a detail does not change the decision, move it to an appendix or omit it.",
]);

const productContent = md([
  `${HASH}${HASH} Product Promise`,
  "",
  "Kavora is a calm workspace for clear work. The product helps people turn rough ideas into focused plans, remember important context, and ship with confidence. Every screen should feel quiet, legible, and purposeful.",
  "",
  `${HASH}${HASH} Principles`,
  "",
  "Design for focus first. Reduce chrome, keep hierarchy obvious, and let content breathe. Prefer fewer, stronger actions over many weak ones. Make state visible with honest labels and live counts so people always know where they stand.",
  "",
  "- Calm surfaces and high contrast text in every theme.",
  "- Fast, local first interactions with no spinner for instant actions.",
  "- Memory that is explicit, pinned, and budgeted.",
  "",
  `${HASH}${HASH} Success Signals`,
  "",
  "Success looks like shorter paths to a finished draft, fewer repeated explanations, and retrieval that surfaces the right context without flooding the prompt. Measure return visits, completed threads, and pinned memory reuse.",
]);

const testingContent = md([
  `${HASH}${HASH} Type Safety`,
  "",
  "TypeScript runs in strict mode across the codebase. Prefer explicit return types for shared utilities and narrow types for discriminated unions. Avoid loose types in public APIs. When a value can be missing, model it directly instead of relying on runtime checks everywhere.",
  "",
  `${HASH}${HASH} Testing`,
  "",
  "Pure utilities get direct unit tests for edge cases, ordering, and budgets. Components get interaction tests that render real UI and assert visible outcomes. Keep tests deterministic by clearing storage before each test and by avoiding timers unless the behavior truly needs them.",
  "",
  "- Test chunking, ranking, and token budgets with small fixtures.",
  "- Test CRUD and pinning as pure functions before testing the interface.",
  "- Assert on roles, labels, and visible text rather than internal state.",
  "",
  `${HASH}${HASH} Review Checklist`,
  "",
  "Before merging, confirm types pass, lint passes, tests pass, and the production build succeeds. Check that new files use semantic tokens only and that no existing files were changed outside the feature boundary.",
]);

function makeDefault(
  id: string,
  title: string,
  category: MemoryCategory,
  pinned: boolean,
  content: string,
): MemoryItem {
  return {
    id,
    title,
    category,
    content,
    pinned,
    tokenCount: computeTokenCount(content),
    updatedAt: DEFAULT_UPDATED_AT,
  };
}

export const DEFAULT_MEMORIES: readonly MemoryItem[] = [
  makeDefault(
    "mem-design-tokens",
    "Design Token & Zero-Raw-Pixel Law",
    "Codebase Rules",
    true,
    designContent,
  ),
  makeDefault(
    "mem-nextjs-router",
    "Next.js App Router Conventions",
    "Architecture",
    true,
    nextjsContent,
  ),
  makeDefault(
    "mem-api-security",
    "API Security & Rate-Limit Spec",
    "Architecture",
    false,
    apiContent,
  ),
  makeDefault(
    "mem-executive-style",
    "Executive Communication Style",
    "Persona",
    true,
    executiveContent,
  ),
  makeDefault(
    "mem-product-principles",
    "Kavora Product Principles",
    "Domain Knowledge",
    false,
    productContent,
  ),
  makeDefault(
    "mem-typescript-testing",
    "TypeScript & Testing Standards",
    "Codebase Rules",
    false,
    testingContent,
  ),
];

function cloneDefaults(): MemoryItem[] {
  return DEFAULT_MEMORIES.map((item) => ({ ...item }));
}

function isMemoryCategory(value: unknown): value is MemoryCategory {
  return (
    value === "Architecture" ||
    value === "Codebase Rules" ||
    value === "Domain Knowledge" ||
    value === "Persona"
  );
}

function isMemoryItem(value: unknown): value is MemoryItem {
  if (!value || typeof value !== "object") return false;
  const item = value as MemoryItem;
  return (
    typeof item.id === "string" &&
    item.id.length > 0 &&
    item.id.length <= 200 &&
    typeof item.title === "string" &&
    item.title.length > 0 &&
    item.title.length <= 500 &&
    isMemoryCategory(item.category) &&
    typeof item.content === "string" &&
    item.content.length <= 100000 &&
    typeof item.pinned === "boolean" &&
    typeof item.tokenCount === "number" &&
    Number.isFinite(item.tokenCount) &&
    item.tokenCount >= 0 &&
    typeof item.updatedAt === "string" &&
    item.updatedAt.length > 0
  );
}

export function parseMemories(raw: string | null): MemoryItem[] | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value) || value.length > 200) return null;
    if (!value.every(isMemoryItem)) return null;
    return value.map((item) => ({
      ...item,
      tokenCount: computeTokenCount(item.content),
    }));
  } catch {
    return null;
  }
}

export function loadMemories(): MemoryItem[] {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") {
      return cloneDefaults();
    }
    const raw = localStorage.getItem(MEMORY_STORAGE_KEY);
    if (!raw) return cloneDefaults();
    const parsed = parseMemories(raw);
    return parsed ?? cloneDefaults();
  } catch {
    return cloneDefaults();
  }
}

export function saveMemories(items: readonly MemoryItem[]): void {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return;
    localStorage.setItem(MEMORY_STORAGE_KEY, JSON.stringify(items));
  } catch {
    return;
  }
}

export function resetMemories(): MemoryItem[] {
  try {
    if (typeof window !== "undefined" && typeof localStorage !== "undefined") {
      localStorage.removeItem(MEMORY_STORAGE_KEY);
    }
  } catch {
    return cloneDefaults();
  }
  return cloneDefaults();
}

export function createMemoryItem(input: CreateMemoryInput, now?: string): MemoryItem {
  const title = input.title.trim() || "Untitled memory";
  const content = input.content;
  const stamp = now ?? new Date().toISOString();
  const randomPart = Math.random().toString(36).slice(2, 8);
  const id = `mem-${Date.now().toString(36)}-${randomPart}`;
  return {
    id,
    title,
    category: input.category,
    content,
    pinned: input.pinned ?? false,
    tokenCount: computeTokenCount(content),
    updatedAt: stamp,
  };
}

export function addMemory(
  items: readonly MemoryItem[],
  input: CreateMemoryInput,
  now?: string,
): MemoryItem[] {
  const item = createMemoryItem(input, now);
  return [...items, item];
}

export function updateMemory(
  items: readonly MemoryItem[],
  id: string,
  patch: Partial<Pick<MemoryItem, "title" | "category" | "content" | "pinned">>,
  now?: string,
): MemoryItem[] {
  return items.map((item) => {
    if (item.id !== id) return item;
    const next: MemoryItem = {
      ...item,
      ...patch,
      tokenCount:
        patch.content !== undefined ? computeTokenCount(patch.content) : item.tokenCount,
      updatedAt: now ?? new Date().toISOString(),
    };
    return next;
  });
}

export function removeMemory(items: readonly MemoryItem[], id: string): MemoryItem[] {
  return items.filter((item) => item.id !== id);
}

export function togglePinned(items: readonly MemoryItem[], id: string): MemoryItem[] {
  return items.map((item) => (item.id === id ? { ...item, pinned: !item.pinned } : item));
}

export function getPinnedTokenTotal(items: readonly MemoryItem[]): number {
  if (!Array.isArray(items) || items.length === 0) return 0;
  return items
    .filter((item) => item.pinned)
    .reduce((sum, item) => sum + item.tokenCount, 0);
}

export function getPinnedCount(items: readonly MemoryItem[]): number {
  if (!Array.isArray(items) || items.length === 0) return 0;
  return items.filter((item) => item.pinned).length;
}

export function filterMemories(
  items: readonly MemoryItem[],
  options?: { category?: MemoryCategory | "All"; query?: string },
): MemoryItem[] {
  if (!Array.isArray(items)) return [];
  const category = options?.category ?? "All";
  const query = (options?.query ?? "").trim().toLowerCase();
  return items.filter((item) => {
    if (category !== "All" && item.category !== category) return false;
    if (!query) return true;
    const haystack = `${item.title}\n${item.category}\n${item.content}`.toLowerCase();
    return query.split(/\s+/).every((term) => haystack.includes(term));
  });
}

export function findMemory(
  items: readonly MemoryItem[],
  id: string,
): MemoryItem | undefined {
  if (!Array.isArray(items)) return undefined;
  return items.find((item) => item.id === id);
}

export type MemoryEntry = MemoryItem;
export interface HybridSearchResult {
  chunkId: string;
  title?: string;
  text: string;
  fusedScore: number;
  vectorScore: number;
  bm25Score: number;
  source?: "server" | "local";
}

/** Server-side sync is opt-in via env kill switch. Local vault always works regardless. */
export function isServerSyncEnabled(): boolean {
  return process.env.NEXT_PUBLIC_KAVORA_MEMORY_SERVER_SYNC === "on" || process.env.KAVORA_MEMORY_SERVER_SYNC === "on";
}

/**
 * Sends a full snapshot for this owner. The server treats it as a replacement: documents absent
 * from the snapshot are deleted server-side. With an empty snapshot this clears this owner's
 * server index (best effort). Server routes are gated by KAVORA_MEMORY_SERVER_SYNC.
 */
export async function syncVaultToServerRag(entries: MemoryEntry[] = loadMemories()): Promise<{ indexedCount: number; chunkCount: number }> {
  const documents = entries.filter((entry) => entry.title.trim() && entry.content.trim()).map(({ id, title, category, content }) => ({ id, title, category, content }));
  try {
    const response = await fetch("/api/rag/index", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ documents }) });
    if (!response.ok) throw new Error("Vault indexing failed");
    const data = await response.json() as { documentsIndexed: number; chunksIndexed: number };
    return { indexedCount: data.documentsIndexed ?? 0, chunkCount: data.chunksIndexed ?? 0 };
  } catch (error) {
    if (documents.length === 0) return { indexedCount: 0, chunkCount: 0 };
    throw error instanceof Error ? error : new Error("Vault indexing failed");
  }
}

/** Deletes the given document ids from the server index for the current owner. */
export async function deleteServerDocuments(ids: readonly string[]): Promise<boolean> {
  if (!isServerSyncEnabled()) return false;
  const clean = ids.filter((id) => typeof id === "string" && id.trim());
  if (!clean.length) return true;
  const response = await fetch("/api/rag/index", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: clean }) });
  return response.ok;
}

export async function searchServerHybridRag(query: string, topK = 5): Promise<HybridSearchResult[]> {
  if (!query.trim()) return [];
  try {
    const response = await fetch("/api/rag/query", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query, topK, useMMR: true }) });
    if (!response.ok) throw new Error("Hybrid search unavailable");
    const data = await response.json() as { chunks: { id: string; title?: string; content: string; rrfScore: number; vectorScore: number; bm25Score: number }[] };
    if (!Array.isArray(data.chunks)) throw new Error("Invalid search response");
    return data.chunks.map((chunk) => ({ chunkId: chunk.id, title: chunk.title, text: chunk.content, fusedScore: chunk.rrfScore, vectorScore: chunk.vectorScore, bm25Score: chunk.bm25Score, source: "server" }));
  } catch {
    return filterMemories(loadMemories(), { query }).slice(0, topK).map((entry) => ({ chunkId: entry.id, title: entry.title, text: entry.content, fusedScore: 0, vectorScore: 0, bm25Score: 0, source: "local" }));
  }
}

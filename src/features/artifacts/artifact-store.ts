/**
 * Kavora artifact registry and line-by-line diff engine.
 *
 * Pure, dependency-free data plus a deterministic LCS diff so the studio can
 * render source, revision deltas, and specification summaries from the same
 * record. Thread artifacts saved by the workspace are lifted out of the
 * existing localStorage snapshot without mutating it.
 */
import { STORAGE_KEY, parseWorkspace } from '@/lib/workspace-storage';
import { estimateCodeTokens, estimateMarkdownTokens } from '@/lib/token-estimator';

export type ArtifactCategory =
  | 'TypeScript'
  | 'Architecture Spec'
  | 'SQL / Schema'
  | 'UI Component';

export type ArtifactSource = 'flagship' | 'thread';

export interface ArtifactItem {
  id: string;
  title: string;
  category: ArtifactCategory;
  language: string;
  code: string;
  summary: string;
  version: string;
  previousCode?: string;
  lineCount: number;
  tokenCount: number;
  updatedAt: string;
  source: ArtifactSource;
}

export const ARTIFACT_CATEGORIES = [
  'All',
  'TypeScript',
  'Architecture Spec',
  'SQL / Schema',
  'UI Component',
] as const;

export type ArtifactCategoryFilter = (typeof ARTIFACT_CATEGORIES)[number];

/** Count logical lines; an empty document has zero lines. */
export function countLines(code: string): number {
  if (typeof code !== 'string' || code.length === 0) return 0;
  return code.replace(/\r\n?/g, '\n').split('\n').length;
}

/** Estimate the token weight of an artifact using its category as the signal. */
export function estimateArtifactTokens(code: string, category: ArtifactCategory): number {
  if (typeof code !== 'string' || !code.trim()) return 0;
  return category === 'Architecture Spec'
    ? estimateMarkdownTokens(code)
    : estimateCodeTokens(code);
}

/** Derive the prior revision label, e.g. "2.0" becomes "1.0", "3.2" becomes "2.2". */
export function derivePreviousVersion(version: string): string {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(version.trim());
  if (!match) return version;
  const major = Math.max(1, Number.parseInt(match[1], 10) - 1);
  return match[2] ? `${major}.${match[2]}` : String(major);
}

/** True when the artifact carries a revision that can be compared. */
export function hasRevision(artifact: ArtifactItem): boolean {
  return typeof artifact.previousCode === 'string' && artifact.previousCode.length > 0;
}

const SPEC_TELEMETRY = [
  '# Agent Orchestration Architecture',
  '',
  '## Intent',
  'A single orchestrator owns the run loop, while every side effect is delegated to a',
  'named tool with an explicit budget. The model never mutates state directly.',
  '',
  '## Stages',
  '1. Intake — normalise the request, resolve the active thread and memory scope.',
  '2. Plan — decompose into ordered steps, each with a token budget and exit test.',
  '3. Execute — run one step at a time, appending to the execution ledger.',
  '4. Verify — replay assertions against the step result before advancing.',
  '5. Report — stream the summary with citations to ledger entries.',
  '',
  '## Boundaries',
  '- Orchestrator: sequencing, retries, cancellation, budget enforcement.',
  '- Tools: pure adapters; no shared mutable state between invocations.',
  '- Memory: read-only retrieval during a run; writes require an approval gate.',
  '',
  '## Failure Modes',
  '- Budget exhaustion mid-step: checkpoint, then resume from the last verified step.',
  '- Tool contract drift: reject the payload and surface a structured error event.',
  '- Duplicate side effects: idempotency keys are derived from the step identifier.',
].join('\n');

const SPEC_TELEMETRY_V1 = [
  '# Agent Orchestration Architecture',
  '',
  '## Intent',
  'The orchestrator calls the model and applies whatever the model returns.',
  '',
  '## Stages',
  '1. Intake — read the request.',
  '2. Execute — call tools as needed.',
  '3. Report — return the final answer.',
  '',
  '## Boundaries',
  '- Orchestrator: prompt assembly and tool dispatch.',
  '- Tools: free-form functions that may keep their own state.',
].join('\n');

const LEDGER_SERVICE = `import { randomUUID } from "node:crypto";

export type LedgerEntryKind = "tool" | "approval" | "error" | "checkpoint";

export interface LedgerEntry {
  id: string;
  runId: string;
  kind: LedgerEntryKind;
  label: string;
  tokens: number;
  createdAt: string;
  payload?: Record<string, unknown>;
}

export interface AppendInput {
  runId: string;
  kind: LedgerEntryKind;
  label: string;
  tokens?: number;
  payload?: Record<string, unknown>;
}

const MAX_ENTRIES_PER_RUN = 2000;

export class ExecutionLedger {
  private readonly runs = new Map<string, LedgerEntry[]>();

  append(input: AppendInput): LedgerEntry {
    const entry: LedgerEntry = {
      id: randomUUID(),
      runId: input.runId,
      kind: input.kind,
      label: input.label,
      tokens: Math.max(0, Math.trunc(input.tokens ?? 0)),
      createdAt: new Date().toISOString(),
      payload: input.payload,
    };
    const timeline = this.runs.get(input.runId) ?? [];
    this.runs.set(input.runId, [...timeline, entry].slice(-MAX_ENTRIES_PER_RUN));
    return entry;
  }

  list(runId: string): readonly LedgerEntry[] {
    return this.runs.get(runId) ?? [];
  }

  totalTokens(runId: string): number {
    return this.list(runId).reduce((sum, entry) => sum + entry.tokens, 0);
  }

  checkpoint(runId: string): LedgerEntry | null {
    const timeline = this.list(runId);
    for (let index = timeline.length - 1; index >= 0; index -= 1) {
      if (timeline[index].kind === "checkpoint") return timeline[index];
    }
    return null;
  }

  reset(runId: string): void {
    this.runs.delete(runId);
  }
}`;

const LEDGER_SERVICE_V1 = `export type LedgerKind = "tool" | "approval" | "error";

export interface LedgerEntry {
  id: string;
  runId: string;
  kind: LedgerKind;
  label: string;
  createdAt: string;
}

export class ExecutionLedger {
  readonly entries: LedgerEntry[] = [];

  append(entry: Omit<LedgerEntry, "id" | "createdAt">): LedgerEntry {
    const next: LedgerEntry = {
      ...entry,
      id: String(this.entries.length + 1),
      createdAt: new Date().toISOString(),
    };
    this.entries.push(next);
    return next;
  }

  totalTokens(): number {
    return this.entries.length;
  }
}`;

const TELEMETRY_SCHEMA = `create table if not exists context_turns (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references threads (id) on delete cascade,
  role text not null check (role in ('user', 'assistant', 'tool')),
  prompt_tokens integer not null default 0 check (prompt_tokens >= 0),
  completion_tokens integer not null default 0 check (completion_tokens >= 0),
  cached_tokens integer not null default 0 check (cached_tokens >= 0),
  model_id text not null default 'kavora',
  created_at timestamptz not null default now()
);

create index if not exists context_turns_thread_created_idx
  on context_turns (thread_id, created_at desc);

alter table context_turns enable row level security;

create policy "thread owners read their turns"
  on context_turns for select
  using (
    exists (
      select 1 from threads t
      where t.id = context_turns.thread_id
        and t.owner_id = auth.uid()
    )
  );

create or replace view context_window_usage as
select
  thread_id,
  sum(prompt_tokens) as prompt_tokens,
  sum(completion_tokens) as completion_tokens,
  sum(cached_tokens) as cached_tokens,
  sum(prompt_tokens + completion_tokens) as total_tokens,
  round(
    sum(prompt_tokens + completion_tokens)::numeric / 128000 * 100,
    2
  ) as window_percent
from context_turns
group by thread_id;`;

const TELEMETRY_SCHEMA_V2 = `create table if not exists context_turns (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references threads (id) on delete cascade,
  role text not null,
  prompt_tokens integer not null default 0,
  completion_tokens integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists context_turns_thread_idx
  on context_turns (thread_id);

create or replace view context_window_usage as
select
  thread_id,
  sum(prompt_tokens) as prompt_tokens,
  sum(completion_tokens) as completion_tokens,
  sum(prompt_tokens + completion_tokens) as total_tokens
from context_turns
group by thread_id;`;

const TELEMETRY_PANEL = `"use client";

import { formatCompactTokens } from "@/lib/token-estimator";

export interface TelemetrySample {
  label: string;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
}

export function TokenTelemetryPanel({ samples }: { samples: readonly TelemetrySample[] }) {
  const total = samples.reduce(
    (sum, sample) => sum + sample.promptTokens + sample.completionTokens,
    0,
  );
  const cached = samples.reduce((sum, sample) => sum + sample.cachedTokens, 0);
  const cacheRate = total === 0 ? 0 : Math.round((cached / total) * 100);

  return (
    <section aria-label="Token telemetry" className="flex flex-col gap-4 rounded-[var(--radius-lg)] border border-border bg-surface p-5">
      <header className="flex items-end justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h2 className="text-base font-semibold tracking-tight">Context telemetry</h2>
          <p className="text-xs text-muted-foreground">Live budget across the active run</p>
        </div>
        <p className="tabular-nums text-2xl font-semibold">{formatCompactTokens(total)}</p>
      </header>
      <dl className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-[var(--radius-md)] border border-border bg-background p-3">
          <dt className="text-xs text-muted-foreground">Prompt</dt>
          <dd className="tabular-nums text-sm font-medium">
            {formatCompactTokens(samples.reduce((sum, s) => sum + s.promptTokens, 0))}
          </dd>
        </div>
        <div className="rounded-[var(--radius-md)] border border-border bg-background p-3">
          <dt className="text-xs text-muted-foreground">Completion</dt>
          <dd className="tabular-nums text-sm font-medium">
            {formatCompactTokens(samples.reduce((sum, s) => sum + s.completionTokens, 0))}
          </dd>
        </div>
        <div className="rounded-[var(--radius-md)] border border-border bg-background p-3">
          <dt className="text-xs text-muted-foreground">Cache hit</dt>
          <dd className="tabular-nums text-sm font-medium">{cacheRate}%</dd>
        </div>
      </dl>
    </section>
  );
}`;

const TELEMETRY_PANEL_V2 = `import { formatCompactTokens, estimateTokens } from "@/lib/token-estimator";

export interface TelemetrySample {
  label: string;
  text: string;
}

export function TokenTelemetryPanel({ samples }: { samples: readonly TelemetrySample[] }) {
  const total = samples.reduce((sum, sample) => sum + estimateTokens(sample.text), 0);

  return (
    <section aria-label="Token telemetry" className="flex flex-col gap-3 rounded-[var(--radius-lg)] border border-border bg-surface p-4">
      <h2 className="text-base font-semibold">Token telemetry ({formatCompactTokens(total)})</h2>
      <ul className="flex flex-col gap-2">
        {samples.map((sample) => (
          <li key={sample.label} className="flex justify-between tabular-nums text-sm">
            <span>{sample.label}</span>
            <span>{formatCompactTokens(estimateTokens(sample.text))}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}`;

const RETRIEVAL_RANKER = `export interface RetrievalCandidate {
  id: string;
  heading: string;
  content: string;
  tokens: number;
}

export interface RankedChunk extends RetrievalCandidate {
  score: number;
  lexicalScore: number;
  recencyScore: number;
}

const STOP_WORDS = new Set(["the", "and", "for", "with", "that", "this", "from"]);

function tokenize(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\\s]/g, " ")
    .split(/\\s+/)
    .filter((word) => word.length > 2 && !STOP_WORDS.has(word));
}

function lexicalScore(query: string, candidate: RetrievalCandidate): number {
  const terms = tokenize(query);
  if (terms.length === 0) return 0;
  const haystack = tokenize(candidate.heading + " " + candidate.content);
  const unique = new Set(haystack);
  const hits = terms.filter((term) => unique.has(term)).length;
  return hits / terms.length;
}

export function rankCandidates(
  query: string,
  candidates: readonly RetrievalCandidate[],
  recencyWeight = 0.2,
): RankedChunk[] {
  return candidates
    .map((candidate, index) => {
      const lexical = lexicalScore(query, candidate);
      const recency = Math.max(0, 1 - index / Math.max(1, candidates.length));
      return {
        ...candidate,
        lexicalScore: Number(lexical.toFixed(3)),
        recencyScore: Number(recency.toFixed(3)),
        score: Number((lexical * (1 - recencyWeight) + recency * recencyWeight).toFixed(3)),
      };
    })
    .sort((a, b) => b.score - a.score || a.tokens - b.tokens);
}

export function selectChunks(
  ranked: readonly RankedChunk[],
  budgetTokens: number,
): RankedChunk[] {
  const selected: RankedChunk[] = [];
  let spent = 0;
  for (const chunk of ranked) {
    if (spent + chunk.tokens > budgetTokens) continue;
    selected.push(chunk);
    spent += chunk.tokens;
  }
  return selected;
}`;

const RETRIEVAL_RANKER_V1 = `export interface RetrievalCandidate {
  id: string;
  heading: string;
  content: string;
  tokens: number;
}

export function rankCandidates(
  query: string,
  candidates: readonly RetrievalCandidate[],
): RetrievalCandidate[] {
  const lowered = query.toLowerCase();
  return candidates
    .filter((candidate) => candidate.content.toLowerCase().includes(lowered))
    .sort((a, b) => a.tokens - b.tokens);
}

export function selectChunks(candidates: readonly RetrievalCandidate[], budget: number): RetrievalCandidate[] {
  return candidates.filter((candidate) => candidate.tokens <= budget);
}`;

const COMMAND_PALETTE = `"use client";

import { useEffect, useMemo, useRef, useState } from "react";

export interface PaletteCommand {
  id: string;
  label: string;
  group: string;
  keywords?: readonly string[];
  onSelect: () => void;
}

export function CommandPalette({
  commands,
  open,
  onClose,
}: {
  commands: readonly PaletteCommand[];
  open: boolean;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const results = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return commands;
    return commands.filter((command) => {
      const haystack = [command.label, command.group, ...(command.keywords ?? [])]
        .join(" ")
        .toLowerCase();
      return haystack.includes(needle);
    });
  }, [commands, query]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
    inputRef.current?.focus();
  }, [open]);

  if (!open) return null;

  return (
    <div role="dialog" aria-modal="true" aria-label="Command palette" className="fixed inset-0 z-50 flex items-start justify-center bg-foreground/20 p-6">
      <div className="w-full max-w-[var(--dialog-max-width)] overflow-hidden rounded-[var(--radius-lg)] border border-border bg-elevated shadow-[var(--shadow-lg)]">
        <input
          ref={inputRef}
          value={query}
          aria-label="Search commands"
          placeholder="Type a command or search"
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") setActiveIndex((index) => Math.min(index + 1, results.length - 1));
            if (event.key === "ArrowUp") setActiveIndex((index) => Math.max(index - 1, 0));
            if (event.key === "Enter") {
              results[activeIndex]?.onSelect();
              onClose();
            }
            if (event.key === "Escape") onClose();
          }}
          className="w-full border-b border-border bg-transparent px-4 py-3 text-sm outline-none"
        />
        <ul className="max-h-[var(--space-24)] overflow-y-auto p-2">
          {results.map((command, index) => (
            <li key={command.id}>
              <button
                type="button"
                data-active={index === activeIndex}
                onClick={() => {
                  command.onSelect();
                  onClose();
                }}
                className="flex w-full items-center justify-between rounded-[var(--radius-md)] px-3 py-2 text-left text-sm hover:bg-surface data-[active=true]:bg-surface"
              >
                <span>{command.label}</span>
                <span className="text-xs text-muted-foreground">{command.group}</span>
              </button>
            </li>
          ))}
          {results.length === 0 && <li className="px-3 py-2 text-sm text-muted-foreground">No commands match.</li>}
        </ul>
      </div>
    </div>
  );
}`;

const COMMAND_PALETTE_V1 = `import { useState } from "react";

interface Command {
  id: string;
  label: string;
}

export function CommandPalette({ commands }: { commands: readonly Command[] }) {
  const [query, setQuery] = useState("");
  const results = commands.filter((command) => command.label.includes(query));

  return (
    <div className="rounded-[var(--radius-md)] border border-border bg-elevated p-3">
      <input value={query} onChange={(event) => setQuery(event.target.value)} className="w-full bg-transparent text-sm" />
      <ul>
        {results.map((command) => (
          <li key={command.id} className="text-sm">{command.label}</li>
        ))}
      </ul>
    </div>
  );
}`;

interface FlagshipSeed {
  id: string;
  title: string;
  category: ArtifactCategory;
  language: string;
  code: string;
  previousCode?: string;
  summary: string;
  version: string;
  updatedAt: string;
}

const FLAGSHIP_SEEDS: readonly FlagshipSeed[] = [
  {
    id: 'execution-ledger-service',
    title: 'Execution Ledger Service',
    category: 'TypeScript',
    language: 'TypeScript',
    code: LEDGER_SERVICE,
    previousCode: LEDGER_SERVICE_V1,
    summary:
      'Append-only run ledger with capped timelines, token accounting, and checkpoint recovery for resumable agent runs.',
    version: '2.0',
    updatedAt: '2026-11-24',
  },
  {
    id: 'agent-orchestration-architecture',
    title: 'Agent Orchestration Architecture',
    category: 'Architecture Spec',
    language: 'Markdown',
    code: SPEC_TELEMETRY,
    previousCode: SPEC_TELEMETRY_V1,
    summary:
      'Five-stage orchestration contract with explicit tool boundaries, budget enforcement, and documented failure modes.',
    version: '2.0',
    updatedAt: '2026-11-22',
  },
  {
    id: 'context-window-schema',
    title: 'Context Window Telemetry Schema',
    category: 'SQL / Schema',
    language: 'SQL',
    code: TELEMETRY_SCHEMA,
    previousCode: TELEMETRY_SCHEMA_V2,
    summary:
      'Row-level-secured turn ledger with cached-token accounting and a window-utilisation view for the telemetry panel.',
    version: '3.0',
    updatedAt: '2026-11-26',
  },
  {
    id: 'token-telemetry-panel',
    title: 'Token Telemetry Panel',
    category: 'UI Component',
    language: 'TSX',
    code: TELEMETRY_PANEL,
    previousCode: TELEMETRY_PANEL_V2,
    summary:
      'Luxury telemetry card: prompt, completion, and cache-hit breakdown expressed in semantic tokens and tabular figures.',
    version: '2.1',
    updatedAt: '2026-11-25',
  },
  {
    id: 'hybrid-retrieval-ranker',
    title: 'Hybrid Retrieval Ranker',
    category: 'TypeScript',
    language: 'TypeScript',
    code: RETRIEVAL_RANKER,
    previousCode: RETRIEVAL_RANKER_V1,
    summary:
      'Lexical plus recency ranking with stop-word filtering and a greedy token-budget packer for memory retrieval.',
    version: '1.4',
    updatedAt: '2026-11-21',
  },
  {
    id: 'workspace-command-palette',
    title: 'Workspace Command Palette',
    category: 'UI Component',
    language: 'TSX',
    code: COMMAND_PALETTE,
    previousCode: COMMAND_PALETTE_V1,
    summary:
      'Keyboard-first palette with grouped commands, arrow-key navigation, focused search, and Escape dismissal.',
    version: '2.0',
    updatedAt: '2026-11-27',
  },
];

function materialise(seed: FlagshipSeed): ArtifactItem {
  return {
    id: seed.id,
    title: seed.title,
    category: seed.category,
    language: seed.language,
    code: seed.code,
    previousCode: seed.previousCode,
    summary: seed.summary,
    version: seed.version,
    lineCount: countLines(seed.code),
    tokenCount: estimateArtifactTokens(seed.code, seed.category),
    updatedAt: seed.updatedAt,
    source: 'flagship',
  };
}

export const FLAGSHIP_ARTIFACTS: readonly ArtifactItem[] = FLAGSHIP_SEEDS.map(materialise);

function inferCategory(language: string): ArtifactCategory {
  const normalised = language.toLowerCase();
  if (normalised.includes('sql')) return 'SQL / Schema';
  if (normalised.includes('md') || normalised.includes('markdown')) return 'Architecture Spec';
  if (normalised.includes('tsx') || normalised.includes('jsx') || normalised.includes('css')) {
    return 'UI Component';
  }
  return 'TypeScript';
}

function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'artifact';
}

/**
 * Lift artifacts that the user has already produced inside workspace threads
 * out of localStorage. Malformed payloads are ignored rather than thrown.
 */
export function extractThreadArtifacts(): ArtifactItem[] {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') return [];
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return [];
  }
  if (!raw) return [];

  const snapshot = parseWorkspace(raw);
  if (!snapshot) return [];

  const extracted: ArtifactItem[] = [];
  const seen = new Set<string>();

  for (const thread of snapshot.threads) {
    const messages = snapshot.conversations[thread.id] ?? [];
    for (const message of messages) {
      const artifact = message.artifact;
      if (!artifact || typeof artifact.code !== 'string' || !artifact.code.trim()) continue;
      const key = `${artifact.title}:${artifact.code.length}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const category = inferCategory(artifact.language ?? '');
      extracted.push({
        id: `thread-${slugify(artifact.id || artifact.title)}`,
        title: artifact.title,
        category,
        language: artifact.language || 'Text',
        code: artifact.code,
        summary: `Captured from the "${thread.title}" thread, last updated ${thread.updatedAt}.`,
        version: '1.0',
        lineCount: countLines(artifact.code),
        tokenCount: estimateArtifactTokens(artifact.code, category),
        updatedAt: thread.updatedAt,
        source: 'thread',
      });
    }
  }

  return extracted;
}

/** Stable empty snapshot so server rendering never observes browser storage. */
export const EMPTY_ARTIFACT_SNAPSHOT: readonly ArtifactItem[] = [];

let cachedRawSnapshot: string | null | undefined;
let cachedThreadArtifacts: ArtifactItem[] = [];

/**
 * Stable snapshot of thread artifacts for `useSyncExternalStore`.
 * The cached value is keyed by the raw storage payload, so repeated renders
 * return the same array reference while the underlying threads are unchanged.
 */
export function getThreadArtifactSnapshot(): readonly ArtifactItem[] {
  let raw: string | null = null;
  try {
    raw = typeof window === 'undefined' ? null : window.localStorage.getItem(STORAGE_KEY);
  } catch {
    raw = null;
  }
  if (cachedRawSnapshot === raw) return cachedThreadArtifacts;
  cachedRawSnapshot = raw;
  cachedThreadArtifacts = extractThreadArtifacts();
  return cachedThreadArtifacts;
}

/** Flagship library plus any artifacts recovered from workspace threads. */
export function loadArtifacts(): ArtifactItem[] {
  return [...FLAGSHIP_ARTIFACTS, ...extractThreadArtifacts()];
}

export interface ArtifactFilter {
  category?: ArtifactCategoryFilter | ArtifactCategory;
  query?: string;
}

/** Category and free-text filtering shared by the gallery and the tests. */
export function filterArtifacts(
  artifacts: readonly ArtifactItem[],
  { category = 'All', query = '' }: ArtifactFilter = {},
): ArtifactItem[] {
  const needle = typeof query === 'string' ? query.trim().toLowerCase() : '';
  return artifacts.filter((artifact) => {
    if (category !== 'All' && artifact.category !== category) return false;
    if (!needle) return true;
    return [artifact.title, artifact.summary, artifact.language, artifact.category, artifact.version]
      .join(' ')
      .toLowerCase()
      .includes(needle);
  });
}

export function getArtifactById(
  artifacts: readonly ArtifactItem[],
  id: string,
): ArtifactItem | undefined {
  return artifacts.find((artifact) => artifact.id === id);
}

export type DiffLineKind = 'added' | 'removed' | 'unchanged';

export interface DiffLine {
  kind: DiffLineKind;
  value: string;
  oldLineNumber: number | null;
  newLineNumber: number | null;
}

export interface DiffResult {
  lines: DiffLine[];
  addedLines: number;
  removedLines: number;
  unchangedLines: number;
  previousLineCount: number;
  currentLineCount: number;
  hasPrevious: boolean;
  previousVersion: string;
  currentVersion: string;
}

/** Split source into comparable lines, normalising CRLF and ignoring a trailing EOF newline. */
export function splitLines(code: string): string[] {
  if (typeof code !== 'string' || code.length === 0) return [];
  const normalised = code.replace(/\r\n?/g, '\n');
  const lines = normalised.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Memoised-cell guard so pathological inputs cannot blow up the diff. */
const MAX_DIFF_CELLS = 1_000_000;

function buildLcsTable(a: readonly string[], b: readonly string[]): number[][] {
  const table: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i][j] =
        a[i] === b[j]
          ? table[i + 1][j + 1] + 1
          : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  return table;
}

/**
 * Pure line-by-line diff of two revisions.
 *
 * Uses a longest-common-subsequence backtrack, so unchanged lines keep their
 * original and current line numbers while additions and deletions are emitted
 * in reading order. When either side is empty every line of the other side is
 * added or removed.
 */
export function diffLines(
  previousCode: string | undefined,
  currentCode: string,
  versions: { previousVersion?: string; currentVersion?: string } = {},
): DiffResult {
  const previous = splitLines(previousCode ?? '');
  const current = splitLines(currentCode ?? '');
  const hasPrevious = typeof previousCode === 'string' && previousCode.length > 0;

  const lines: DiffLine[] = [];
  const counts = { added: 0, removed: 0, unchanged: 0 };

  const push = (
    kind: DiffLineKind,
    value: string,
    oldLineNumber: number | null,
    newLineNumber: number | null,
  ) => {
    lines.push({ kind, value, oldLineNumber, newLineNumber });
    counts[kind] += 1;
  };

  if (!hasPrevious || previous.length === 0) {
    for (let index = 0; index < current.length; index += 1) {
      push('added', current[index], null, index + 1);
    }
  } else if (previous.length * current.length > MAX_DIFF_CELLS) {
    for (let index = 0; index < previous.length; index += 1) {
      push('removed', previous[index], index + 1, null);
    }
    for (let index = 0; index < current.length; index += 1) {
      push('added', current[index], null, index + 1);
    }
  } else {
    const table = buildLcsTable(previous, current);
    let i = 0;
    let j = 0;
    while (i < previous.length && j < current.length) {
      if (previous[i] === current[j]) {
        push('unchanged', previous[i], i + 1, j + 1);
        i += 1;
        j += 1;
      } else if (table[i + 1][j] >= table[i][j + 1]) {
        push('removed', previous[i], i + 1, null);
        i += 1;
      } else {
        push('added', current[j], null, j + 1);
        j += 1;
      }
    }
    while (i < previous.length) {
      push('removed', previous[i], i + 1, null);
      i += 1;
    }
    while (j < current.length) {
      push('added', current[j], null, j + 1);
      j += 1;
    }
  }

  return {
    lines,
    addedLines: counts.added,
    removedLines: counts.removed,
    unchangedLines: counts.unchanged,
    previousLineCount: previous.length,
    currentLineCount: current.length,
    hasPrevious,
    previousVersion: versions.previousVersion ?? derivePreviousVersion(versions.currentVersion ?? ''),
    currentVersion: versions.currentVersion ?? '',
  };
}

/** Diff a single artifact against its stored previous revision. */
export function diffArtifact(artifact: ArtifactItem): DiffResult {
  return diffLines(artifact.previousCode, artifact.code, {
    previousVersion: derivePreviousVersion(artifact.version),
    currentVersion: artifact.version,
  });
}

/** Create the next revision while preserving the current code as history. */
export function createRevision(
  artifact: ArtifactItem,
  changes: { title?: string; code: string; summary?: string },
  options: { id: string; updatedAt: string },
): ArtifactItem {
  const nextCode = changes.code;
  const category = artifact.category;
  return {
    ...artifact,
    id: options.id,
    title: changes.title?.trim() || artifact.title,
    code: nextCode,
    previousCode: artifact.code,
    summary: changes.summary?.trim() || artifact.summary,
    version: bumpVersion(artifact.version),
    lineCount: countLines(nextCode),
    tokenCount: estimateArtifactTokens(nextCode, category),
    updatedAt: options.updatedAt,
    source: artifact.source,
  };
}

/** Increment the minor revision, or the major when a patch-level label is supplied. */
export function bumpVersion(version: string): string {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(version.trim());
  if (!match) return '1.0';
  const major = Number.parseInt(match[1], 10);
  if (match[2] === undefined) return `${major + 1}`;
  return `${major}.${Number.parseInt(match[2], 10) + 1}`;
}

/**
 * Shared, client-safe types for Multi-Hop Deep Research.
 *
 * The wire protocol produced by `/api/research` (deep-research mode) and the
 * persisted shape stored on assistant messages both live here so the browser,
 * the workspace storage layer, and the server agree on exactly one schema.
 * Everything in this module is plain data + total functions: no Node APIs, no
 * provider formats, safe to import from client components.
 */
import type { WebSource } from '@/types/web-search';

/** Exact user-facing message when live synthesis is unavailable. Never report this as complete. */
export const RESEARCH_SYNTHESIS_UNAVAILABLE_MESSAGE =
  'Research synthesis unavailable — showing raw sources';

/**
 * User-facing message when the model produced only part of a brief (provider
 * failure or a mid-stream timeout). The collected sources are preserved and the
 * partial text must never be presented as a finished research report.
 */
export const RESEARCH_SYNTHESIS_INTERRUPTED_MESSAGE =
  'Research synthesis was interrupted — the brief below is incomplete';

/**
 * User-facing message when a run stops because it used the whole execution
 * budget its route is allowed (`maxDuration`). The same string is used by the
 * server engine and by the route's deadline watchdog, so a truncated run reads
 * the same whichever side noticed first. Never presented as a finished report.
 */
export const RESEARCH_DEADLINE_EXCEEDED_MESSAGE =
  'Deep research ran out of its execution budget before a brief was written. The sources found so far are kept; retry with a narrower question.';

/** Maximum sources persisted on one research message (citation anchors [1]-[8]). */
export const MAX_RESEARCH_SOURCES_PERSISTED = 8;

/** Minimum normalized length of a verbatim quote a claim may cite (anti-gaming floor). */
export const DEEP_RESEARCH_MIN_QUOTE_CHARS = 25;
/** Longest exact quote kept on a verified claim. */
export const MAX_VERIFIED_QUOTE_CHARS = 2_000;
/** Longest claim sentence kept on a verified claim. */
export const MAX_CLAIM_CHARS = 600;
/** Maximum verified claims persisted on one assistant message. */
export const MAX_VERIFIED_CLAIMS = 24;
/** Maximum domains a user may ban on one run. */
export const MAX_BANNED_DOMAINS = 20;
/** Maximum research hints kept on one message. */
export const MAX_HINTS = 10;
/** Maximum characters of a single steering hint. */
export const MAX_HINT_CHARS = 280;
/** Maximum domain entries tracked on one message. */
export const MAX_RESEARCH_DOMAINS = 40;
/** Maximum bytes we persist for a source snippet attached to a claim. */
export const MAX_CLAIM_SOURCE_CHARS = 2_000;

export type VerifiedClaimStatus = 'verified' | 'conflicting' | 'unverified';

/** One factual claim and the verbatim evidence backing (or failing to back) it. */
export type VerifiedClaim = {
  id: string;
  /** One-sentence claim, as written by the model. */
  claim: string;
  /** Verbatim quote from the fetched page. Programmatically checked server-side. */
  exactQuote: string;
  /** 1-based citation marker shared with the `[n]` markers in the brief. */
  citationIndex: number;
  sourceUrl: string;
  sourceTitle: string;
  sourceDomain: string;
  status: VerifiedClaimStatus;
  /** ISO timestamp of when the source page was fetched. */
  retrievedAt: string;
  /** Honest, human-readable reason when a claim could not be verified. */
  note?: string;
  /** Model-supplied topic slug used to group cross-source disagreements. */
  topic?: string;
};

export type ResearchRunStatus =
  | 'planning'
  | 'running'
  | 'verifying'
  | 'synthesizing'
  | 'complete'
  /** A brief exists but is known to be cut off (provider cap or mid-stream failure). */
  | 'partial'
  | 'error';

export type ResearchDomainStatus = 'reading' | 'read' | 'banned';

export type ResearchDomainEntry = {
  domain: string;
  title?: string;
  citationIndex?: number;
  status: ResearchDomainStatus;
  /** Sub-query id this read was serving, when known. */
  branchId?: string;
};

/**
 * Live panel state + persisted research summary for one assistant message.
 * While a run is in flight it is patched on every server event; once the run
 * completes it doubles as the persisted summary (badges survive reloads).
 */
export type ResearchState = {
  status: ResearchRunStatus;
  /** Server-generated run id; present only while/after a live run. */
  runId?: string;
  hop?: number;
  hopLabel?: string;
  subQueries?: Array<{ id: string; question: string; skipped?: boolean }>;
  domains?: ResearchDomainEntry[];
  bannedDomains?: string[];
  hints?: string[];
  /** Tavily searches actually used out of the per-run budget of 6. */
  searchesUsed?: number;
  sourcesRead?: number;
  /** True when the user stopped the run early and synthesis happened with partial evidence. */
  stoppedEarly?: boolean;
  verifiedCount?: number;
  conflictCount?: number;
  unverifiedCount?: number;
  /**
   * True when a brief was produced but is known to be incomplete (provider
   * failure mid-stream or a truncated output). Never shown as `complete`.
   */
  synthesisIncomplete?: boolean;
  /** Honest, coded reason when synthesis was incomplete. */
  error?: { code: string; message: string };
  startedAt?: string;
  completedAt?: string;
  /** Sources the run read, citation-ordered. Persisted so citations survive reloads. */
  sources?: WebSource[];
};

/** Server-side stages that can emit a heartbeat while the run is in flight. */
export type ResearchProgressStage =
  | 'planning'
  | 'searching'
  | 'reading'
  | 'evidence'
  | 'synthesis';

/** Server → client SSE events for a deep-research run (one JSON object per `data:` frame). */
export type DeepResearchEvent =
  | {
      type: 'plan';
      runId: string;
      query: string;
      /** Total planned hops (3). */
      hops: number;
      subQueries: Array<{ id: string; question: string }>;
    }
  | {
      type: 'hop_start';
      hop: number;
      label: string;
      /** True when the hop was skipped (e.g. Hop 1 already covered the gaps). */
      skipped?: boolean;
      reason?: string;
    }
  | {
      type: 'source_read';
      /** 1-based citation slot, or 0 when the page could not be read (no citation assigned). */
      citationIndex: number;
      hop: number;
      url: string;
      domain: string;
      title: string;
      snippet?: string;
      ok: boolean;
      /** Bytes of extracted full-page text kept for verification. */
      chars: number;
      /** When this run fetched the page (separate from the provider publication date). */
      retrievedAt: string;
      /** Provider-supplied publication date, when one was supplied. */
      publishedAt?: string;
      branchId?: string;
    }
  | { type: 'disproof_start'; queries: string[] }
  /**
   * Heartbeat + human-readable stage while the server works (planning, searches,
   * page reads, evidence assembly, synthesis). It carries no user content; it
   * exists so the client never mistakes a long silent stage for a dead stream.
   */
  | {
      type: 'progress';
      stage: ResearchProgressStage;
      message: string;
      /** 1-based hop currently running, when applicable. */
      hop?: number;
      /** Progress counters that the panel can show without inventing state. */
      sourcesRead?: number;
      searchesUsed?: number;
    }
  | { type: 'verifying'; claimCount: number }
  | { type: 'delta'; content: string }
  | {
      type: 'verified_claims';
      claims: VerifiedClaim[];
      summary: { verified: number; conflicting: number; unverified: number };
    }
  | {
      type: 'complete';
      runId: string;
      searchesUsed: number;
      sourcesRead: number;
      stoppedEarly: boolean;
      /**
       * True when a brief exists but the model stopped at its output cap. The
       * client must render it as an incomplete brief, never as a finished report.
       */
      incomplete?: boolean;
    }
  | { type: 'error'; code: string; message: string };

export type SteeringActionType = 'banDomain' | 'addHint' | 'skipBranch' | 'stopEarly';

/** One steering action sent by the user mid-flight. */
export type SteeringAction =
  | { action: 'banDomain'; domain: string }
  | { action: 'addHint'; hint: string }
  | { action: 'skipBranch'; subQueryId: string }
  | { action: 'stopEarly' };

/** A stored steering signal (server-side), delivered to the engine at the next poll point. */
export type SteeringSignal = SteeringAction & {
  id: string;
  receivedAt: string;
};

const CLAIM_STATUSES: readonly VerifiedClaimStatus[] = ['verified', 'conflicting', 'unverified'];
const RUN_STATUSES: readonly ResearchRunStatus[] = [
  'planning',
  'running',
  'verifying',
  'synthesizing',
  'complete',
  'partial',
  'error',
];
const DOMAIN_STATUSES: readonly ResearchDomainStatus[] = ['reading', 'read', 'banned'];

const stringOrUndefined = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' && value.length > 0 && value.length <= max ? value : undefined;

const intOrUndefined = (value: unknown, max: number): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max
    ? value
    : undefined;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function safeDeepResearchUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return null;
  if (/[\u0000-\u001f\u007f\s]/.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** Hostname for display: lowercase, no leading `www.`. Empty string when invalid. */
export function deepResearchDomain(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function sanitizeClaimTopic(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const topic = raw.toLowerCase().trim().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  return topic.length > 0 && topic.length <= 64 ? topic : undefined;
}

/** Validate untrusted claim records (server wire or restored storage). Drops anything unsafe. */
export function sanitizeVerifiedClaims(input: unknown): VerifiedClaim[] {
  if (!Array.isArray(input)) return [];
  const claims: VerifiedClaim[] = [];
  for (const item of input) {
    if (claims.length >= MAX_VERIFIED_CLAIMS) break;
    if (!isRecord(item)) continue;
    const url = safeDeepResearchUrl(item.url ?? item.sourceUrl);
    const claim = stringOrUndefined(item.claim, MAX_CLAIM_CHARS);
    const exactQuote = stringOrUndefined(item.exactQuote, MAX_VERIFIED_QUOTE_CHARS);
    const citationIndex = intOrUndefined(item.citationIndex, 10_000);
    const status =
      typeof item.status === 'string' && (CLAIM_STATUSES as readonly string[]).includes(item.status)
        ? (item.status as VerifiedClaimStatus)
        : null;
    if (!url || !claim || !exactQuote || citationIndex === undefined || citationIndex < 1 || !status) {
      continue;
    }
    const sourceTitle = stringOrUndefined(item.sourceTitle, 300) ?? deepResearchDomain(url);
    const sourceDomain = stringOrUndefined(item.sourceDomain, 253) ?? deepResearchDomain(url);
    const retrievedAt =
      typeof item.retrievedAt === 'string' && !Number.isNaN(Date.parse(item.retrievedAt))
        ? new Date(item.retrievedAt).toISOString()
        : new Date(0).toISOString();
    const note = stringOrUndefined(item.note, 300);
    const topic = sanitizeClaimTopic(item.topic);
    const id = stringOrUndefined(item.id, 64) ?? `claim-${citationIndex}-${claims.length + 1}`;
    claims.push({
      id,
      claim,
      exactQuote,
      citationIndex,
      sourceUrl: url,
      sourceTitle,
      sourceDomain,
      status,
      retrievedAt,
      ...(note ? { note } : {}),
      ...(topic ? { topic } : {}),
    });
  }
  return claims;
}

/** Validate a persisted or in-flight research state. Returns undefined when unusable. */
export function sanitizeResearchState(input: unknown): ResearchState | undefined {
  if (!isRecord(input)) return undefined;
  if (!(RUN_STATUSES as readonly unknown[]).includes(input.status)) return undefined;
  const state: ResearchState = { status: input.status as ResearchRunStatus };
  const runId = stringOrUndefined(input.runId, 128);
  if (runId) state.runId = runId;
  const hop = intOrUndefined(input.hop, 9);
  if (hop !== undefined) state.hop = hop;
  const hopLabel = stringOrUndefined(input.hopLabel, 120);
  if (hopLabel) state.hopLabel = hopLabel;
  if (Array.isArray(input.subQueries)) {
    const subQueries = input.subQueries.flatMap((item) => {
      if (!isRecord(item)) return [];
      const id = stringOrUndefined(item.id, 64);
      const question = stringOrUndefined(item.question, 500);
      if (!id || !question) return [];
      return [{ id, question, ...(item.skipped === true ? { skipped: true as const } : {}) }];
    });
    if (subQueries.length > 0) state.subQueries = subQueries.slice(0, 8);
  }
  if (Array.isArray(input.domains)) {
    const domains = input.domains.flatMap((item): ResearchDomainEntry[] => {
      if (!isRecord(item)) return [];
      const domain = stringOrUndefined(item.domain, 253);
      const status =
        typeof item.status === 'string' && (DOMAIN_STATUSES as readonly string[]).includes(item.status)
          ? (item.status as ResearchDomainStatus)
          : null;
      if (!domain || !status) return [];
      const title = stringOrUndefined(item.title, 300);
      const citationIndex = intOrUndefined(item.citationIndex, 10_000);
      const branchId = stringOrUndefined(item.branchId, 64);
      return [
        {
          domain,
          status,
          ...(title ? { title } : {}),
          ...(citationIndex !== undefined ? { citationIndex } : {}),
          ...(branchId ? { branchId } : {}),
        },
      ];
    });
    if (domains.length > 0) state.domains = domains.slice(0, MAX_RESEARCH_DOMAINS);
  }
  const bannedDomains = sanitizeDomainList(input.bannedDomains);
  if (bannedDomains.length > 0) state.bannedDomains = bannedDomains;
  if (Array.isArray(input.hints)) {
    const hints = input.hints.flatMap((item) =>
      typeof item === 'string' && item.trim().length > 0
        ? [item.trim().slice(0, MAX_HINT_CHARS)]
        : [],
    );
    if (hints.length > 0) state.hints = hints.slice(0, MAX_HINTS);
  }
  const searchesUsed = intOrUndefined(input.searchesUsed, 100);
  if (searchesUsed !== undefined) state.searchesUsed = searchesUsed;
  const sourcesRead = intOrUndefined(input.sourcesRead, 100);
  if (sourcesRead !== undefined) state.sourcesRead = sourcesRead;
  if (input.stoppedEarly === true) state.stoppedEarly = true;
  const verifiedCount = intOrUndefined(input.verifiedCount, MAX_VERIFIED_CLAIMS);
  if (verifiedCount !== undefined) state.verifiedCount = verifiedCount;
  const conflictCount = intOrUndefined(input.conflictCount, MAX_VERIFIED_CLAIMS);
  if (conflictCount !== undefined) state.conflictCount = conflictCount;
  const unverifiedCount = intOrUndefined(input.unverifiedCount, MAX_VERIFIED_CLAIMS);
  if (unverifiedCount !== undefined) state.unverifiedCount = unverifiedCount;
  if (input.synthesisIncomplete === true) state.synthesisIncomplete = true;
  if (isRecord(input.error)) {
    const code = stringOrUndefined(input.error.code, 64);
    const message = stringOrUndefined(input.error.message, 300);
    if (code && message) state.error = { code, message };
  }
  const startedAt = stringOrUndefined(input.startedAt, 64);
  if (startedAt && !Number.isNaN(Date.parse(startedAt))) state.startedAt = startedAt;
  const completedAt = stringOrUndefined(input.completedAt, 64);
  if (completedAt && !Number.isNaN(Date.parse(completedAt))) state.completedAt = completedAt;
  if (Array.isArray(input.sources)) {
    const sources: WebSource[] = [];
    for (const item of input.sources) {
      if (sources.length >= MAX_RESEARCH_SOURCES_PERSISTED) break;
      if (!isRecord(item)) continue;
      const url = safeDeepResearchUrl(item.url);
      const title = stringOrUndefined(item.title, 200);
      if (!url || !title) continue;
      const snippet = typeof item.snippet === 'string' ? item.snippet.slice(0, 500) : '';
      const domain = stringOrUndefined(item.domain, 253) ?? deepResearchDomain(url);
      sources.push({ title, url, domain, snippet });
    }
    if (sources.length > 0) state.sources = sources;
  }
  return state;
}

/** Normalize and validate a user-supplied domain (or domain-ish) ban target. */
export function sanitizeBanDomain(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let value = raw.trim().toLowerCase();
  if (!value) return null;
  // Accept bare domains, www.-prefixed domains, full URLs, or host/path typed by the user.
  if (/^https?:\/\//i.test(value)) {
    try {
      value = new URL(value).hostname;
    } catch {
      return null;
    }
  } else {
    // Strip a trailing path, query, or fragment from a schemeless host input.
    value = value.split('/')[0]!.split('?')[0]!.split('#')[0]!;
  }
  value = value.replace(/^\.+/, '').replace(/\.+$/, '').replace(/^www\./, '');
  if (value.length > 253 || !/^(?=.{1,253}$)[a-z0-9*]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$|^localhost$|^\d{1,3}(\.\d{1,3}){3}$/.test(value)) {
    return null;
  }
  return value;
}

export function sanitizeDomainList(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  for (const item of input) {
    const domain = sanitizeBanDomain(item);
    if (domain) seen.add(domain);
    if (seen.size >= MAX_BANNED_DOMAINS) break;
  }
  return [...seen];
}

export function sanitizeHint(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const hint = raw.replace(/\s+/g, ' ').trim().slice(0, MAX_HINT_CHARS);
  return hint.length >= 3 ? hint : null;
}

const EVENT_DELTA = 'delta';

/** Validate an untrusted wire event. Unknown/invalid events return null and are dropped. */
export function sanitizeDeepResearchEvent(raw: unknown): DeepResearchEvent | null {
  if (!isRecord(raw) || typeof raw.type !== 'string') return null;
  switch (raw.type) {
    case 'plan': {
      const runId = stringOrUndefined(raw.runId, 128);
      const query = stringOrUndefined(raw.query, 4_000);
      const subQueries = Array.isArray(raw.subQueries)
        ? raw.subQueries.flatMap((item) => {
            if (!isRecord(item)) return [];
            const id = stringOrUndefined(item.id, 64);
            const question = stringOrUndefined(item.question, 500);
            return id && question ? [{ id, question }] : [];
          })
        : [];
      if (!runId || !query || subQueries.length === 0) return null;
      const hops = intOrUndefined(raw.hops, 9) ?? 3;
      return { type: 'plan', runId, query, hops, subQueries };
    }
    case 'hop_start': {
      const hop = intOrUndefined(raw.hop, 9);
      const label = stringOrUndefined(raw.label, 160);
      if (hop === undefined || !label) return null;
      const reason = stringOrUndefined(raw.reason, 200);
      return {
        type: 'hop_start',
        hop,
        label,
        ...(raw.skipped === true ? { skipped: true } : {}),
        ...(reason ? { reason } : {}),
      };
    }
    case 'source_read': {
      const url = safeDeepResearchUrl(raw.url);
      const citationIndex = intOrUndefined(raw.citationIndex, 10_000) ?? 0;
      const hop = intOrUndefined(raw.hop, 9);
      const title = stringOrUndefined(raw.title, 300) ?? '';
      const domain = stringOrUndefined(raw.domain, 253) ?? (url ? deepResearchDomain(url) : '');
      if (!url || hop === undefined || !domain) {
        return null;
      }
      const retrievedAt =
        typeof raw.retrievedAt === 'string' && !Number.isNaN(Date.parse(raw.retrievedAt))
          ? new Date(raw.retrievedAt).toISOString()
          : new Date(0).toISOString();
      const snippet = stringOrUndefined(raw.snippet, MAX_CLAIM_SOURCE_CHARS);
      const branchId = stringOrUndefined(raw.branchId, 64);
      const chars = intOrUndefined(raw.chars, 10_000_000) ?? 0;
      const publishedAt =
        typeof raw.publishedAt === 'string' && !Number.isNaN(Date.parse(raw.publishedAt))
          ? new Date(raw.publishedAt).toISOString()
          : undefined;
      return {
        type: 'source_read',
        citationIndex,
        hop,
        url,
        domain,
        title,
        ok: raw.ok === true,
        chars,
        retrievedAt,
        ...(snippet ? { snippet } : {}),
        ...(publishedAt ? { publishedAt } : {}),
        ...(branchId ? { branchId } : {}),
      };
    }
    case 'disproof_start': {
      const queries = Array.isArray(raw.queries)
        ? raw.queries.flatMap((item) =>
            typeof item === 'string' && item.trim().length > 0
              ? [item.trim().slice(0, 300)]
              : [],
          )
        : [];
      if (queries.length === 0) return null;
      return { type: 'disproof_start', queries: queries.slice(0, 4) };
    }
    case 'progress': {
      const stage =
        raw.stage === 'planning' ||
        raw.stage === 'searching' ||
        raw.stage === 'reading' ||
        raw.stage === 'evidence' ||
        raw.stage === 'synthesis'
          ? raw.stage
          : null;
      const message = stringOrUndefined(raw.message, 160);
      if (!stage || !message) return null;
      const hop = intOrUndefined(raw.hop, 9);
      const sourcesRead = intOrUndefined(raw.sourcesRead, 100);
      const searchesUsed = intOrUndefined(raw.searchesUsed, 100);
      return {
        type: 'progress',
        stage,
        message,
        ...(hop !== undefined ? { hop } : {}),
        ...(sourcesRead !== undefined ? { sourcesRead } : {}),
        ...(searchesUsed !== undefined ? { searchesUsed } : {}),
      };
    }
    case 'verifying': {
      const claimCount = intOrUndefined(raw.claimCount, MAX_VERIFIED_CLAIMS) ?? 0;
      return { type: 'verifying', claimCount };
    }
    case EVENT_DELTA: {
      if (typeof raw.content !== 'string' || raw.content.length === 0) return null;
      return { type: 'delta', content: raw.content.slice(0, 8_000) };
    }
    case 'verified_claims': {
      const claims = sanitizeVerifiedClaims(raw.claims);
      const summaryRecord = isRecord(raw.summary) ? raw.summary : {};
      const verified = intOrUndefined(summaryRecord.verified, MAX_VERIFIED_CLAIMS) ??
        claims.filter((claim) => claim.status === 'verified').length;
      const conflicting = intOrUndefined(summaryRecord.conflicting, MAX_VERIFIED_CLAIMS) ??
        claims.filter((claim) => claim.status === 'conflicting').length;
      const unverified = intOrUndefined(summaryRecord.unverified, MAX_VERIFIED_CLAIMS) ??
        claims.filter((claim) => claim.status === 'unverified').length;
      return { type: 'verified_claims', claims, summary: { verified, conflicting, unverified } };
    }
    case 'complete': {
      const runId = stringOrUndefined(raw.runId, 128);
      if (!runId) return null;
      return {
        type: 'complete',
        runId,
        searchesUsed: intOrUndefined(raw.searchesUsed, 100) ?? 0,
        sourcesRead: intOrUndefined(raw.sourcesRead, 100) ?? 0,
        stoppedEarly: raw.stoppedEarly === true,
        ...(raw.incomplete === true ? { incomplete: true } : {}),
      };
    }
    case 'error': {
      const code = stringOrUndefined(raw.code, 64) ?? 'deep_research_failed';
      const message = stringOrUndefined(raw.message, 300) ?? 'Deep research could not finish.';
      return { type: 'error', code, message };
    }
    default:
      return null;
  }
}

/**
 * Programmatic verbatim-quote verification for Deep Research claims.
 *
 * Models routinely paraphrase or fabricate citations. This module treats the
 * model's `exactQuote` as a claim to be *checked*, never as evidence:
 *
 *  1. The quote must normalize (whitespace, line breaks, smart quotes, dashes,
 *     case) to a substring of the fetched full-page text — otherwise the claim
 *     is `unverified`, even if it sounds plausible.
 *  2. Quotes shorter than 25 normalized characters are rejected outright so a
 *     model cannot game the check with a token like "the".
 *  3. The claim and the quote must share at least one number, or at least one
 *     capitalized entity token, or enough content words (whichever the claim
 *     contains) — otherwise the claim is `unverified`.
 *  4. Claims that pass 1–3 but disagree with a claim from another source on the
 *     same topic are `conflicting`. Conflicts are never merged or smoothed over;
 *     every side stays visible with its own quote and source.
 *
 * Statuses are assigned honestly: `verified` (quote matched in the fetched
 * page), `conflicting` (matched quotes disagree across sources), `unverified`
 * (no matching quote found — never rendered as a citation).
 */
import {
  DEEP_RESEARCH_MIN_QUOTE_CHARS,
  MAX_CLAIM_CHARS,
  MAX_VERIFIED_CLAIMS,
  MAX_VERIFIED_QUOTE_CHARS,
  sanitizeClaimTopic,
  type VerifiedClaim,
} from '@/types/deep-research';

export interface ClaimToVerify {
  claim: string;
  exactQuote: string;
  /** 1-based citation index into `sources`. */
  sourceIndex: number;
  /** Optional model-supplied topic slug used to group cross-source disagreements. */
  topic?: string;
  /** Optional stance relative to the shared topic; disagreement across sources means conflict. */
  stance?: 'supports' | 'contradicts';
}

export interface EvidenceSourceText {
  citationIndex: number;
  url: string;
  title: string;
  domain: string;
  retrievedAt: string;
  /** Full extracted page text. Untrusted: used for substring matching only, never rendered as instructions. */
  fullText: string;
}

export interface VerifyClaimsInput {
  claims: readonly ClaimToVerify[];
  sources: readonly EvidenceSourceText[];
  now?: () => number;
  maxClaims?: number;
}

export interface VerifyClaimsResult {
  claims: VerifiedClaim[];
  summary: { verified: number; conflicting: number; unverified: number };
  /** Disagreement groups, one entry per topic shared by conflicting sources. */
  conflicts: Array<{ topic: string; citationIndexes: number[] }>;
}

const ZERO_WIDTH_RE = /[­​-‍﻿]/g;
const SMART_SINGLE_RE = /[‘’‚‛′‵ʼ]/g;
const SMART_DOUBLE_RE = /[“”„‟″‶‟«»]/g;
const DASH_RE = /[‐‑‒–—―−﹘﹣－]/g;
const ELLIPSIS_RE = /…/g;
const WHITESPACE_RE = /\s+/;

/**
 * Normalize text for verbatim comparison. Collapses whitespace (including line
 * breaks and tabs), maps smart quotes/apostrophes/dashes/ellipses to their ASCII
 * counterparts, strips zero-width characters, and case-folds. Deterministic and
 * total: the same input always produces the same output.
 */
export function normalizeForQuoteMatch(text: string): string {
  return text
    .replace(ZERO_WIDTH_RE, '')
    .replace(SMART_SINGLE_RE, "'")
    .replace(SMART_DOUBLE_RE, '"')
    .replace(DASH_RE, '-')
    .replace(ELLIPSIS_RE, '...')
    .replace(/\u00a0/g, ' ')
    .toLowerCase()
    .split(WHITESPACE_RE)
    .filter(Boolean)
    .join(' ')
    .trim();
}

const NUMBER_RE = /\d[\d,]*(?:\.\d+)?%?/g;
const ENTITY_RE = /\b[A-Z][A-Za-z0-9&.-]{2,}\b/g;
const WORD_RE = /[a-z0-9][a-z0-9-]{3,}/gi;

const CLAIM_STOP_WORDS = new Set([
  'about', 'after', 'also', 'among', 'because', 'been', 'being', 'between', 'both',
  'could', 'each', 'from', 'have', 'into', 'more', 'most', 'over', 'same', 'should',
  'some', 'such', 'than', 'that', 'the', 'their', 'them', 'these', 'this', 'those',
  'through', 'under', 'very', 'were', 'what', 'when', 'where', 'which', 'while',
  'with', 'would', 'according', 'reported', 'reports', 'latest', 'current',
]);

/** Numbers as they will be compared: commas dropped, trailing .0 removed. */
export function extractNumbers(text: string): string[] {
  const found = text.match(NUMBER_RE) ?? [];
  return [
    ...new Set(
      found.map((raw) =>
        raw
          .replace(/,/g, '')
          .replace(/\.0+%?$/, (m) => (m.endsWith('%') ? '%' : '')),
      ),
    ),
  ];
}

/** Capitalized tokens of length ≥ 3 (minus leading filler words). */
export function extractEntities(text: string): string[] {
  const found = text.match(ENTITY_RE) ?? [];
  return [...new Set(found.filter((token) => !CLAIM_STOP_WORDS.has(token.toLowerCase())))];
}

function contentWords(text: string): string[] {
  const found = text.toLowerCase().match(WORD_RE) ?? [];
  return [...new Set(found.filter((word) => !CLAIM_STOP_WORDS.has(word)))];
}

interface OverlapCheck {
  ok: boolean;
  reason?: string;
}

/**
 * Claim ↔ quote overlap. A claim full of numbers requires a shared number; a
 * claim full of capitalized entities requires a shared entity; a claim with
 * neither requires enough shared content words to rule out a lucky substring.
 */
export function checkEntityNumberOverlap(claim: string, quote: string): OverlapCheck {
  const normalizedQuote = normalizeForQuoteMatch(quote);
  const claimNumbers = extractNumbers(claim);
  if (claimNumbers.length > 0) {
    // Whole-number membership, not a substring test: `5` must not be satisfied by `2015`.
    const quoteNumbers = new Set(extractNumbers(quote));
    const shared = claimNumbers.some((number) => quoteNumbers.has(number));
    if (!shared) {
      return { ok: false, reason: 'No shared number between claim and quote.' };
    }
    return { ok: true };
  }
  const claimEntities = extractEntities(claim);
  if (claimEntities.length > 0) {
    // Word-bounded, so `USA` is not satisfied by `rusault`.
    const shared = claimEntities.some((entity) =>
      new RegExp(`(?<![a-z0-9])${entity.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`).test(normalizedQuote),
    );
    if (!shared) {
      return { ok: false, reason: 'No shared entity between claim and quote.' };
    }
    return { ok: true };
  }
  const words = contentWords(claim);
  if (words.length === 0) {
    return { ok: false, reason: 'Claim carries no checkable content.' };
  }
  const sharedCount = words.filter((word) => normalizedQuote.includes(word)).length;
  const required = Math.min(3, Math.ceil(words.length * 0.6));
  if (sharedCount < required) {
    return {
      ok: false,
      reason: `Only ${sharedCount} content word(s) shared between claim and quote.`,
    };
  }
  return { ok: true };
}

const clampText = (value: string, max: number): string => {
  const collapsed = value.replace(/\s+/g, ' ').trim();
  return collapsed.length > max ? `${collapsed.slice(0, max - 1)}…` : collapsed;
};

interface InternalClaim {
  claim: string;
  exactQuote: string;
  sourceIndex: number;
  topic?: string;
  stance?: 'supports' | 'contradicts';
}

function buildClaim(
  input: InternalClaim,
  status: VerifiedClaim['status'],
  sourcesByIndex: Map<number, EvidenceSourceText>,
  position: number,
  note?: string,
): VerifiedClaim | null {
  const source = sourcesByIndex.get(input.sourceIndex);
  if (!source) return null;
  const id = `claim-${input.sourceIndex}-${position + 1}`;
  return {
    id,
    claim: clampText(input.claim, MAX_CLAIM_CHARS),
    exactQuote: clampText(input.exactQuote, MAX_VERIFIED_QUOTE_CHARS),
    citationIndex: input.sourceIndex,
    sourceUrl: source.url,
    sourceTitle: clampText(source.title || source.domain, 300),
    sourceDomain: source.domain,
    status,
    retrievedAt: source.retrievedAt,
    ...(note ? { note } : {}),
    ...(input.topic ? { topic: input.topic } : {}),
  };
}

/**
 * Verify every claim against the fetched page texts. Deterministic: the same
 * inputs always yield the same statuses and notes.
 */
export function verifyClaims(input: VerifyClaimsInput): VerifyClaimsResult {
  const maxClaims = Math.max(1, Math.min(input.maxClaims ?? MAX_VERIFIED_CLAIMS, MAX_VERIFIED_CLAIMS));
  const sourcesByIndex = new Map<number, EvidenceSourceText>();
  for (const source of input.sources) {
    if (!sourcesByIndex.has(source.citationIndex)) sourcesByIndex.set(source.citationIndex, source);
  }

  // Malformed claims (missing text/quote/source index) are dropped outright:
  // they are not claims, and inventing a citation for them would be worse than dropping them.
  const accepted: InternalClaim[] = [];
  for (const raw of input.claims.slice(0, maxClaims)) {
    const claim = typeof raw?.claim === 'string' ? raw.claim.trim() : '';
    const exactQuote = typeof raw?.exactQuote === 'string' ? raw.exactQuote.trim() : '';
    const sourceIndex =
      typeof raw?.sourceIndex === 'number' && Number.isInteger(raw.sourceIndex)
        ? raw.sourceIndex
        : -1;
    const topic = sanitizeClaimTopic(raw?.topic);
    const stance = raw?.stance === 'supports' || raw?.stance === 'contradicts' ? raw.stance : undefined;
    if (!claim || !exactQuote || sourceIndex < 1) continue;
    if (!sourcesByIndex.has(sourceIndex)) continue;
    accepted.push({ claim, exactQuote, sourceIndex, ...(topic ? { topic } : {}), ...(stance ? { stance } : {}) });
  }

  // Pass 1: normalize + substring + overlap checks.
  const pass1 = accepted.map((claim) => {
    const source = sourcesByIndex.get(claim.sourceIndex)!;
    const normalizedQuote = normalizeForQuoteMatch(claim.exactQuote);
    if (normalizedQuote.length < DEEP_RESEARCH_MIN_QUOTE_CHARS) {
      return { claim, ok: false as const, note: `Quote is shorter than ${DEEP_RESEARCH_MIN_QUOTE_CHARS} characters.` };
    }
    const normalizedSource = normalizeForQuoteMatch(source.fullText);
    if (!normalizedSource.includes(normalizedQuote)) {
      return { claim, ok: false as const, note: 'Quote not found in the fetched page.' };
    }
    const overlap = checkEntityNumberOverlap(claim.claim, claim.exactQuote);
    if (!overlap.ok) {
      return { claim, ok: false as const, note: overlap.reason ?? 'Insufficient claim/quote overlap.' };
    }
    return { claim, ok: true as const };
  });

  // Pass 2: cross-source conflict detection within topic groups (only among
  // claims whose quotes matched, and only across distinct sources).
  const conflictingPositions = new Set<number>();
  const conflicts: Array<{ topic: string; citationIndexes: number[] }> = [];
  const byTopic = new Map<string, number[]>();
  pass1.forEach((entry, index) => {
    if (!entry.ok || !entry.claim.topic) return;
    const list = byTopic.get(entry.claim.topic) ?? [];
    list.push(index);
    byTopic.set(entry.claim.topic, list);
  });
  for (const [topic, indexes] of byTopic) {
    const distinctSources = new Set(indexes.map((index) => pass1[index]!.claim.sourceIndex));
    if (distinctSources.size < 2) continue;
    let disagrees = false;
    const stances = indexes.map((index) => pass1[index]!.claim.stance);
    if (stances.some((stance) => stance === 'supports') && stances.some((stance) => stance === 'contradicts')) {
      disagrees = true;
    } else {
      for (let i = 0; i < indexes.length && !disagrees; i += 1) {
        for (let j = i + 1; j < indexes.length; j += 1) {
          const first = pass1[indexes[i]!]!.claim;
          const second = pass1[indexes[j]!]!.claim;
          if (first.sourceIndex === second.sourceIndex) continue;
          const firstNumbers = extractNumbers(first.exactQuote);
          const secondNumbers = extractNumbers(second.exactQuote);
          if (firstNumbers.length === 0 || secondNumbers.length === 0) continue;
          if (firstNumbers.some((n) => secondNumbers.includes(n))) continue;
          // Different numbers for the same topic from different sources: check
          // the claims talk about the same subject before calling it a conflict.
          const sharedEntity = extractEntities(first.claim).some((entity) =>
            second.claim.toLowerCase().includes(entity.toLowerCase()),
          );
          if (sharedEntity) {
            disagrees = true;
            break;
          }
        }
      }
    }
    if (disagrees) {
      for (const index of indexes) conflictingPositions.add(index);
      conflicts.push({
        topic,
        citationIndexes: [...new Set(indexes.map((index) => pass1[index]!.claim.sourceIndex))].sort((a, b) => a - b),
      });
    }
  }

  const claims: VerifiedClaim[] = [];
  pass1.forEach((entry, index) => {
    const built = buildClaim(
      entry.claim,
      !entry.ok ? 'unverified' : conflictingPositions.has(index) ? 'conflicting' : 'verified',
      sourcesByIndex,
      index,
      !entry.ok
        ? entry.note
        : conflictingPositions.has(index)
          ? 'Matched quotes disagree across sources on this topic.'
          : undefined,
    );
    if (built) claims.push(built);
  });

  const summary = {
    verified: claims.filter((claim) => claim.status === 'verified').length,
    conflicting: claims.filter((claim) => claim.status === 'conflicting').length,
    unverified: claims.filter((claim) => claim.status === 'unverified').length,
  };
  return { claims, summary, conflicts };
}

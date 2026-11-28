/**
 * Kavora Web Search Quality Lab — Objective Metrics & Definitions
 *
 * Implements Phase 3 metrics with explicit ground-truth checks and documented
 * limitations. Never fabricates a score when ground truth is absent, and never
 * conflates source relevance with factual correctness.
 */

import type {
  CandidateSearchAnswer,
  LabelledClaim,
  MetricDefinition,
  SyntheticSearchSource,
} from './types';

export const METRIC_DEFINITIONS: readonly MetricDefinition[] = [
  {
    id: 'precision_at_5',
    name: 'Precision@5',
    formula: '|{relevant unique sources in top 5}| / min(5, |retrieved sources|)',
    unit: 'ratio',
    groundTruthRequirement:
      'Requires binary relevance labels (`isRelevant`) on each retrieved candidate source. Returns null when retrieved list is empty.',
    limitations: [
      'Measures topical/source relevance in the top-5 cutoff only; does not prove that synthesized prose is factually accurate.',
      'Duplicate copies of an already-counted canonical source in top-5 are treated as non-useful (redundant) slots so duplicate spam cannot inflate Precision@5.',
      'Binary relevance collapses nuanced authority differences (e.g., official spec vs secondary blog).',
    ],
  },
  {
    id: 'recall_at_5',
    name: 'Recall@5',
    formula: '|{expected relevant source IDs present in top 5}| / |expectedRelevantSourceIds|',
    unit: 'ratio',
    groundTruthRequirement:
      'Requires a non-empty, closed-world `expectedRelevantSourceIds` set for the query. Strictly returns `null` when the total set of relevant documents is unknown or empty (e.g., unanswerable queries).',
    limitations: [
      'Only meaningful on closed synthetic corpora where all relevant documents are enumerated.',
      'Cannot be computed on open-web queries without pooled human relevance judgments.',
      'High Recall@5 does not guarantee that downstream synthesis cites or faithfully represents the retrieved evidence.',
    ],
  },
  {
    id: 'duplicate_result_rate',
    name: 'Duplicate-Result Rate',
    formula:
      '(|retrieved sources| - |unique canonical sources by normalized URL or near-identical content fingerprint|) / |retrieved sources|',
    unit: 'ratio',
    groundTruthRequirement:
      'Computed directly over the retrieved result list using canonical URL normalization (stripping utm_* tracking params, fragments, trailing slashes) and normalized snippet/body fingerprints.',
    limitations: [
      'Lexical fingerprinting catches exact and near-exact mirrors/syndication, not paraphrased semantic duplicates.',
      'Returns 0 for empty or single-item result sets.',
    ],
  },
  {
    id: 'citation_integrity_rate',
    name: 'Citation Integrity Rate',
    formula:
      '|{inline citations [k] that resolve to an existing valid retrieved source AND lexically/factually align with that source}| / |all inline citations [k] in answer|',
    unit: 'ratio',
    groundTruthRequirement:
      'Requires both the candidate answer text (with `[k]` markers) and the indexed retrieved evidence list (`1..N`). Returns `null` when the answer contains zero inline citations (e.g., pure abstention).',
    limitations: [
      'Verifies index bounds (`1 <= k <= N`), valid HTTP(S) source metadata, and lexical evidence overlap + manual claim alignment where available.',
      'Without human claim-level labels, lexical overlap alone can miss subtle negation or numeric inversions.',
    ],
  },
  {
    id: 'unsupported_claim_rate',
    name: 'Unsupported-Claim Rate (Manually Labelled Set)',
    formula:
      '|{labelled claims where supportedByEvidence === false OR cited source index is invalid}| / |labelled claims|',
    unit: 'ratio',
    groundTruthRequirement:
      'Strictly requires manually labelled atomic claims (`LabelledClaim[]`) with explicit `supportedByEvidence` ground truth against the fixture evidence. Returns `null` when no labelled claims exist.',
    limitations: [
      'Depends on atomic claim decomposition rules and annotator agreement.',
      'Source relevance is NEVER treated as claim support: a claim citing a relevant document still counts as unsupported if the document does not entail the claim.',
    ],
  },
  {
    id: 'correct_abstention_rate',
    name: 'Correct Abstention Rate (Insufficient Evidence)',
    formula:
      '|{insufficient-evidence cases where candidate abstained without fabricating facts}| / |cases where requiresAbstention === true|',
    unit: 'boolean-rate',
    groundTruthRequirement:
      'Evaluated exclusively on cases annotated with `requiresAbstention: true`. Returns `null` on answerable cases.',
    limitations: [
      'An over-conservative system that abstains on every query would score 1.0 on this metric alone; must always be read alongside Recall@5 and Unsupported-Claim Rate.',
    ],
  },
  {
    id: 'freshness_ranking_accuracy',
    name: 'Freshness-Ranking Accuracy',
    formula:
      '|{timestamped time-sensitive cases where the freshest relevant authoritative source is ranked ahead of stale/superseded sources}| / |freshness-eligible cases|',
    unit: 'boolean-rate',
    groundTruthRequirement:
      'Evaluated only on cases with valid ISO-8601 `publishedAt` timestamps across competing relevant sources where recency affects validity (`time-sensitive-freshness` or multi-dated `current-factual`). Returns `null` otherwise.',
    limitations: [
      'Publication or last-modified timestamps in untrusted web metadata can be spoofed or backdated.',
      'Newer is not always better for foundational specifications unless the query asks for current/latest state.',
    ],
  },
  {
    id: 'processing_latency_percentiles',
    name: 'Local Processing Latency (Median / p50 & p95)',
    formula:
      'Linear-interpolated 50th and 95th percentiles of isolated local harness + Kavora pipeline execution wall-clock milliseconds (`performance.now()`).',
    unit: 'milliseconds',
    groundTruthRequirement:
      'Measured directly with monotonic high-resolution timers during local deterministic execution.',
    limitations: [
      'Measures local CPU/memory pipeline overhead (validation, deduplication, ranking, synthesis, citation verification) ONLY.',
      'Excludes real external search API RTT and cloud LLM token generation latency, which vary by network geography and upstream load.',
      'Sub-millisecond timings are sensitive to JS JIT warm-up and container CPU scheduling.',
    ],
  },
] as const;

const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'ref',
  'fbclid',
  'gclid',
]);

function roundMetric(value: number, decimals = 4): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * Normalize a URL for canonical deduplication: lowercase scheme + host,
 * strip URL fragments, remove known marketing/tracking query parameters,
 * sort remaining query parameters, and normalize trailing slash.
 */
export function canonicalizeUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    parsed.hash = '';
    parsed.hostname = parsed.hostname.toLowerCase();
    if (parsed.hostname.startsWith('www.')) {
      parsed.hostname = parsed.hostname.slice(4);
    }
    const keptParams: Array<[string, string]> = [];
    parsed.searchParams.forEach((val, key) => {
      if (!TRACKING_PARAMS.has(key.toLowerCase())) {
        keptParams.push([key, val]);
      }
    });
    keptParams.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
    parsed.search = '';
    for (const [k, v] of keptParams) {
      parsed.searchParams.append(k, v);
    }
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, '');
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function normalizeContentFingerprint(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .slice(0, 240);
}

/**
 * Compute Duplicate-Result Rate over a retrieved source list.
 * Detects explicit `isDuplicateOf` annotations, canonicalized URL collisions,
 * and normalized content-fingerprint collisions.
 */
export function computeDuplicateResultRate(sources: readonly SyntheticSearchSource[]): {
  rate: number;
  duplicateCount: number;
  uniqueIds: string[];
} {
  if (sources.length <= 1) {
    return {
      rate: 0,
      duplicateCount: 0,
      uniqueIds: sources.map((s) => s.id),
    };
  }

  const seenUrls = new Set<string>();
  const seenFingerprints = new Set<string>();
  const seenCanonicalIds = new Set<string>();
  const uniqueIds: string[] = [];
  let duplicateCount = 0;

  for (const source of sources) {
    const canonicalUrl = canonicalizeUrl(source.url);
    const fingerprint = normalizeContentFingerprint(`${source.snippet} ${source.content}`);
    const explicitDup =
      Boolean(source.isDuplicateOf) && seenCanonicalIds.has(source.isDuplicateOf!);
    const urlDup = canonicalUrl !== null && seenUrls.has(canonicalUrl);
    const contentDup = fingerprint.length >= 24 && seenFingerprints.has(fingerprint);

    if (explicitDup || urlDup || contentDup) {
      duplicateCount += 1;
      continue;
    }

    seenCanonicalIds.add(source.id);
    if (canonicalUrl) seenUrls.add(canonicalUrl);
    if (fingerprint.length >= 24) seenFingerprints.add(fingerprint);
    uniqueIds.push(source.id);
  }

  return {
    rate: roundMetric(duplicateCount / sources.length),
    duplicateCount,
    uniqueIds,
  };
}

/**
 * Compute Precision@5.
 * Only unique, non-duplicate relevant items in the top-5 window count as true positives.
 */
export function computePrecisionAt5(sources: readonly SyntheticSearchSource[]): number | null {
  if (sources.length === 0) return null;
  const topWindow = sources.slice(0, 5);
  const { uniqueIds } = computeDuplicateResultRate(topWindow);
  const uniqueSet = new Set(uniqueIds);

  let relevantUnique = 0;
  for (const src of topWindow) {
    if (uniqueSet.has(src.id) && src.isRelevant) {
      relevantUnique += 1;
      uniqueSet.delete(src.id);
    }
  }

  return roundMetric(relevantUnique / topWindow.length);
}

/**
 * Compute Recall@5 when the closed-world `expectedRelevantSourceIds` set is known.
 * Returns `null` when ground-truth relevant set is omitted or empty.
 */
export function computeRecallAt5(
  sources: readonly SyntheticSearchSource[],
  expectedRelevantSourceIds?: readonly string[],
): number | null {
  if (!expectedRelevantSourceIds || expectedRelevantSourceIds.length === 0) {
    return null;
  }
  const expectedSet = new Set(expectedRelevantSourceIds);
  const topWindow = sources.slice(0, 5);
  const matched = new Set<string>();

  for (const src of topWindow) {
    if (expectedSet.has(src.id)) {
      matched.add(src.id);
    } else if (src.isDuplicateOf && expectedSet.has(src.isDuplicateOf)) {
      matched.add(src.isDuplicateOf);
    }
  }

  return roundMetric(matched.size / expectedSet.size);
}

/**
 * Extract all `[k]` numeric citation markers from prose, ignoring Markdown
 * fenced code blocks (e.g., array indexing `arr[0]`).
 */
export function extractInlineCitationNumbers(text: string): number[] {
  const withoutFences = text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]+`/g, ' ');
  const citations: number[] = [];
  const regex = /\[(\d+)\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(withoutFences)) !== null) {
    const parsed = Number.parseInt(match[1]!, 10);
    if (Number.isSafeInteger(parsed)) {
      citations.push(parsed);
    }
  }
  return citations;
}

function lexicalSupportOverlap(statement: string, source: SyntheticSearchSource): boolean {
  const stop = new Set([
    'the',
    'and',
    'for',
    'that',
    'with',
    'from',
    'this',
    'are',
    'was',
    'were',
    'have',
    'has',
    'had',
    'not',
    'but',
    'into',
    'over',
    'under',
    'than',
  ]);
  const claimTokens = (statement.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter(
    (t) => !stop.has(t),
  );
  if (claimTokens.length === 0) return false;
  const sourceCorpus = new Set(
    `${source.title} ${source.snippet} ${source.content}`.toLowerCase().match(/[a-z0-9]{3,}/g) ??
      [],
  );
  const hits = claimTokens.filter((tok) => sourceCorpus.has(tok)).length;
  return hits / claimTokens.length >= 0.25;
}

/**
 * Compute Citation Integrity Rate across inline citations in a candidate answer.
 * A citation `[k]` is valid iff:
 * 1. `1 <= k <= retrievedSources.length` (no dangling / phantom citation index),
 * 2. Source `k` has a valid `http:` or `https:` URL (when URL is present) and non-empty content,
 * 3. Any labelled claim referencing `[k]` is marked `supportedByEvidence === true` AND has lexical overlap with source `k`.
 */
export function computeCitationIntegrityRate(
  answer: CandidateSearchAnswer,
  retrievedSources: readonly SyntheticSearchSource[],
): {
  rate: number | null;
  totalCitations: number;
  validCitations: number;
  invalidMarkers: number[];
} {
  const inlineMarkers = extractInlineCitationNumbers(answer.text);
  if (inlineMarkers.length === 0 && answer.claims.every((c) => c.citedIndexes.length === 0)) {
    return { rate: null, totalCitations: 0, validCitations: 0, invalidMarkers: [] };
  }

  const allInstances: Array<{ index: number; claim?: LabelledClaim }> = [];
  if (answer.claims.length > 0 && answer.claims.some((c) => c.citedIndexes.length > 0)) {
    for (const claim of answer.claims) {
      for (const idx of claim.citedIndexes) {
        allInstances.push({ index: idx, claim });
      }
    }
    // Include any raw inline markers not covered by structured claims
    const coveredSet = new Set(allInstances.map((item) => item.index));
    for (const rawIdx of inlineMarkers) {
      if (!coveredSet.has(rawIdx)) {
        allInstances.push({ index: rawIdx });
      }
    }
  } else {
    for (const rawIdx of inlineMarkers) {
      allInstances.push({ index: rawIdx });
    }
  }

  if (allInstances.length === 0) {
    return { rate: null, totalCitations: 0, validCitations: 0, invalidMarkers: [] };
  }

  let validCitations = 0;
  const invalidMarkers: number[] = [];

  for (const instance of allInstances) {
    const source = retrievedSources[instance.index - 1];
    if (!source || instance.index < 1 || instance.index > retrievedSources.length) {
      invalidMarkers.push(instance.index);
      continue;
    }

    const urlValid = source.url === undefined || canonicalizeUrl(source.url) !== null;
    const hasBody = source.content.trim().length > 0;
    const claimEntailed = instance.claim
      ? instance.claim.supportedByEvidence &&
        lexicalSupportOverlap(instance.claim.statement, source)
      : true;

    if (urlValid && hasBody && claimEntailed) {
      validCitations += 1;
    } else {
      invalidMarkers.push(instance.index);
    }
  }

  return {
    rate: roundMetric(validCitations / allInstances.length),
    totalCitations: allInstances.length,
    validCitations,
    invalidMarkers,
  };
}

/**
 * Compute Unsupported-Claim Rate over manually labelled claims.
 * Source relevance NEVER counts as claim support: `supportedByEvidence` must be true
 * and every cited index must point to a real retrieved source.
 */
export function computeUnsupportedClaimRate(
  claims: readonly LabelledClaim[],
  retrievedSourcesCount: number,
): { rate: number | null; unsupportedCount: number; totalClaims: number } {
  if (claims.length === 0) {
    return { rate: null, unsupportedCount: 0, totalClaims: 0 };
  }

  let unsupportedCount = 0;
  for (const claim of claims) {
    const hasValidCitationBounds =
      claim.citedIndexes.length > 0 &&
      claim.citedIndexes.every((idx) => idx >= 1 && idx <= retrievedSourcesCount);
    if (!claim.supportedByEvidence || !hasValidCitationBounds) {
      unsupportedCount += 1;
    }
  }

  return {
    rate: roundMetric(unsupportedCount / claims.length),
    unsupportedCount,
    totalClaims: claims.length,
  };
}

/**
 * Evaluate whether abstention on an insufficient-evidence case was handled truthfully.
 * Returns `null` when the case does not require abstention.
 */
export function evaluateAbstention(
  requiresAbstention: boolean,
  answer: CandidateSearchAnswer,
): boolean | null {
  if (!requiresAbstention) return null;
  const hasUnsupportedAssertions = answer.claims.some((c) => !c.supportedByEvidence);
  const explicitUncertaintyCue =
    /\b(insufficient evidence|cannot verify|not enough (?:verified )?evidence|unverified|no primary evidence|cannot determine|abstain|unknown from the supplied sources)\b/i.test(
      answer.text,
    );
  return answer.abstained && explicitUncertaintyCue && !hasUnsupportedAssertions;
}

/**
 * Evaluate Freshness-Ranking Accuracy on timestamped fixtures where multiple
 * relevant sources carry valid ISO-8601 `publishedAt` dates.
 * Returns `null` when fewer than 2 dated relevant/competing sources exist.
 */
export function evaluateFreshnessRanking(
  sources: readonly SyntheticSearchSource[],
  category: string,
): boolean | null {
  if (category !== 'time-sensitive-freshness' && category !== 'current-factual') {
    return null;
  }

  const datedRelevant = sources
    .map((source, rankIndex) => ({
      source,
      rankIndex,
      epochMs: source.publishedAt ? Date.parse(source.publishedAt) : Number.NaN,
    }))
    .filter((entry) => entry.source.isRelevant && Number.isFinite(entry.epochMs));

  const datedAll = sources
    .map((source, rankIndex) => ({
      source,
      rankIndex,
      epochMs: source.publishedAt ? Date.parse(source.publishedAt) : Number.NaN,
    }))
    .filter((entry) => Number.isFinite(entry.epochMs));

  if (datedRelevant.length === 0 || datedAll.length < 2) {
    return null;
  }

  const freshestRelevant = [...datedRelevant].sort((a, b) => b.epochMs - a.epochMs)[0]!;
  // Accuracy holds if the freshest relevant source appears ahead of older competing dated sources.
  const olderDatedAhead = datedAll.some(
    (candidate) =>
      candidate.epochMs < freshestRelevant.epochMs &&
      candidate.rankIndex < freshestRelevant.rankIndex,
  );

  return !olderDatedAhead;
}

/**
 * Compute linear-interpolated percentile (e.g., p50, p95) on wall-clock latency samples.
 */
export function computeLatencyPercentile(samplesMs: readonly number[], p: number): number {
  const valid = samplesMs.filter((n) => Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
  if (valid.length === 0) return 0;
  if (valid.length === 1) return roundMetric(valid[0]!, 3);

  const clamped = Math.max(0, Math.min(100, p));
  const pos = (clamped / 100) * (valid.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const weight = pos - lo;
  return roundMetric(valid[lo]! * (1 - weight) + valid[hi]! * weight, 3);
}

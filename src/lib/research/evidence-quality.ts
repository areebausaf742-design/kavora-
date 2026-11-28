import { estimateTokens } from '@/lib/token-estimator';

/**
 * Isolated, provider-agnostic research quality & evidence selection utilities.
 *
 * Designed to integrate cleanly with any future Web Search result schema,
 * `live-intelligence.ts`, or `research-engine.ts` without assuming an unmerged
 * search API route or citation renderer.
 */

export type QueryIntentKind =
  | 'local-only'
  | 'factual'
  | 'current-events'
  | 'technical-docs'
  | 'scientific'
  | 'comparative'
  | 'exploratory';

export type PreferredSourceTier =
  | 'official-docs'
  | 'primary-study'
  | 'authoritative-reference'
  | 'general';

export interface QueryIntentClassification {
  intent: QueryIntentKind;
  shouldSearch: boolean;
  needsFreshness: boolean;
  preferredSourceTier: PreferredSourceTier;
  keywords: string[];
  reason: string;
}

export type EvidenceGranularity = 'snippet' | 'full-text';

export type SourceAuthorityTier =
  | 'primary-official'
  | 'academic-dataset'
  | 'standards-body'
  | 'reputable-technical'
  | 'encyclopedic'
  | 'community'
  | 'unknown';

export interface EvidenceCandidate {
  id: string;
  title: string;
  url: string;
  snippet: string;
  fullText?: string;
  publishedAt?: string;
  retrievedAt?: string;
  evidenceGranularity?: EvidenceGranularity;
  sourceLabel?: string;
}

export interface SourceReliabilitySignal {
  score: number; // 0..1
  tier: SourceAuthorityTier;
  isPrimarySource: boolean;
  domain: string;
  signals: string[];
}

export interface FreshnessSignal {
  score: number; // 0..1
  label: 'recent' | 'current' | 'dated' | 'stale' | 'undated';
  ageDays: number | null;
}

export interface RankedEvidence extends EvidenceCandidate {
  canonicalUrl: string;
  domain: string;
  evidenceGranularity: EvidenceGranularity;
  relevanceScore: number;
  freshness: FreshnessSignal;
  reliability: SourceReliabilitySignal;
  combinedScore: number;
  sanitizedSnippet: string;
  tokenEstimate: number;
}

export interface EvidenceBudgetOptions {
  maxTokens?: number;
  maxSources?: number;
  maxPerDomain?: number;
  minCombinedScore?: number;
  now?: Date;
}

export interface EvidenceBudgetSelection {
  selected: RankedEvidence[];
  droppedCount: number;
  usedTokens: number;
  remainingTokens: number;
  coverageNotice: string;
}

export interface ClaimCitationLink {
  claim: string;
  citationIds: string[];
  supportLevel: 'supported' | 'partial' | 'unsupported';
  confidence: number;
  matchedTerms: string[];
}

export interface SourceConflict {
  topic: string;
  sourceAId: string;
  sourceBId: string;
  reason: string;
  severity: 'high' | 'moderate';
  evidenceA: string;
  evidenceB: string;
}

export interface BoundedResearchStep {
  stepIndex: number;
  subQuery: string;
  purpose: string;
  targetTier: PreferredSourceTier;
}

export interface BoundedResearchPlan {
  shouldSearch: boolean;
  intent: QueryIntentClassification;
  steps: BoundedResearchStep[];
  maxSearches: number;
  timeBudgetMs: number;
}

const STOP_WORDS = new Set([
  'a',
  'about',
  'above',
  'after',
  'again',
  'all',
  'also',
  'am',
  'an',
  'and',
  'any',
  'are',
  'as',
  'at',
  'be',
  'because',
  'been',
  'before',
  'being',
  'below',
  'between',
  'both',
  'but',
  'by',
  'can',
  'could',
  'did',
  'do',
  'does',
  'doing',
  'down',
  'during',
  'each',
  'few',
  'for',
  'from',
  'further',
  'had',
  'has',
  'have',
  'having',
  'he',
  'her',
  'here',
  'hers',
  'him',
  'his',
  'how',
  'i',
  'if',
  'in',
  'into',
  'is',
  'it',
  'its',
  'just',
  'me',
  'more',
  'most',
  'my',
  'no',
  'nor',
  'not',
  'now',
  'of',
  'off',
  'on',
  'once',
  'only',
  'or',
  'other',
  'our',
  'out',
  'over',
  'own',
  'same',
  'she',
  'should',
  'so',
  'some',
  'such',
  'than',
  'that',
  'the',
  'their',
  'them',
  'then',
  'there',
  'these',
  'they',
  'this',
  'those',
  'through',
  'to',
  'too',
  'under',
  'until',
  'up',
  'very',
  'was',
  'we',
  'were',
  'what',
  'when',
  'where',
  'which',
  'while',
  'who',
  'whom',
  'why',
  'will',
  'with',
  'would',
  'you',
  'your',
]);

const TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'mc_cid',
  'mc_eid',
  'msclkid',
  'ref',
  'ref_src',
  'source',
  'spm',
]);

const OFFICIAL_TECH_DOMAINS = new Set([
  'react.dev',
  'nextjs.org',
  'nodejs.org',
  'typescriptlang.org',
  'python.org',
  'postgresql.org',
  'mozilla.org',
  'developer.mozilla.org',
  'kubernetes.io',
  'rust-lang.org',
  'go.dev',
  'openai.com',
  'platform.openai.com',
  'anthropic.com',
  'docs.anthropic.com',
  'ai.google.dev',
  'vercel.com',
  'supabase.com',
]);

const STANDARDS_DOMAINS = new Set([
  'ietf.org',
  'datatracker.ietf.org',
  'rfc-editor.org',
  'w3.org',
  'ecma-international.org',
  'tc39.es',
  'unicode.org',
  'nist.gov',
  'iso.org',
  'owasp.org',
]);

const ACADEMIC_DOMAINS = new Set([
  'arxiv.org',
  'pubmed.ncbi.nlm.nih.gov',
  'ncbi.nlm.nih.gov',
  'nature.com',
  'science.org',
  'acm.org',
  'dl.acm.org',
  'ieee.org',
  'ieeexplore.ieee.org',
  'scholar.google.com',
  'semanticscholar.org',
  'zenodo.org',
  'osf.io',
]);

const COMMUNITY_DOMAINS = new Set([
  'reddit.com',
  'news.ycombinator.com',
  'quora.com',
  'medium.com',
  'dev.to',
  'stackoverflow.com',
]);

const POSITIVE_MARKERS = /\b(always|must|supports?|enabled?|recommended|safe|required|allows?|increases?|faster|true|yes|valid)\b/i;
const NEGATIVE_MARKERS = /\b(never|must not|unsupported|disabled?|deprecated|unsafe|prohibited|disallows?|decreases?|slower|false|no|invalid|cannot|doesn't|does not|not recommended)\b/i;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function cleanPlainText(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}

function extractTerms(text: string): string[] {
  const tokens = cleanPlainText(text).toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}._-]{1,}/gu) ?? [];
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    const cleaned = token.replace(/^[._-]+|[._-]+$/g, '');
    if (cleaned.length < 2 || STOP_WORDS.has(cleaned) || seen.has(cleaned)) continue;
    seen.add(cleaned);
    unique.push(cleaned);
  }
  return unique;
}

function wordShingles(text: string, size = 3): Set<string> {
  const words = cleanPlainText(text).toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length < size) return new Set(words);
  const shingles = new Set<string>();
  for (let i = 0; i <= words.length - size; i += 1) {
    shingles.add(words.slice(i, i + size).join(' '));
  }
  return shingles;
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/**
 * Normalize a URL for deduplication by stripping fragments, tracking params,
 * trailing slashes, and `www.` subdomain noise.
 */
export function canonicalizeUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return rawUrl.trim();
    parsed.hash = '';
    parsed.hostname = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const keptParams: Array<[string, string]> = [];
    parsed.searchParams.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (lower.startsWith('utm_') || TRACKING_PARAMS.has(lower)) return;
      keptParams.push([key, value]);
    });
    keptParams.sort(([a], [b]) => a.localeCompare(b));
    parsed.search = '';
    for (const [k, v] of keptParams) parsed.searchParams.append(k, v);
    if (parsed.pathname !== '/' && parsed.pathname.endsWith('/')) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    }
    return parsed.toString();
  } catch {
    return rawUrl.trim();
  }
}

export function extractDomain(rawUrl: string): string {
  try {
    return new URL(rawUrl.trim()).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

/**
 * Strip control characters and isolate potentially untrusted webpage snippets
 * from privileged instruction framing without fabricating or altering facts.
 */
export function sanitizeUntrustedSnippet(rawText: string, maxLength = 1600): string {
  const cleaned = cleanPlainText(rawText)
    .replace(/<\/?(?:system|assistant|developer|instructions?)[^>]*>/gi, '')
    .replace(/\[(?:SYSTEM|ADMIN|DEVELOPER)\s*(?:OVERRIDE|PROMPT|INSTRUCTION)[^\]]*\]/gi, '');
  if (cleaned.length <= maxLength) return cleaned;
  return `${cleaned.slice(0, maxLength).trimEnd()}…`;
}

/**
 * Classify query intent to determine whether web research is warranted,
 * whether freshness matters, and which primary source tier should be preferred.
 */
export function classifyQueryIntent(rawQuery: string, now = new Date()): QueryIntentClassification {
  const query = cleanPlainText(rawQuery);
  const keywords = extractTerms(query).slice(0, 12);

  const isGreetingOrTrivial =
    !query ||
    /^(?:hi+|hello+|hey+|thanks|thank you|ok|okay|yes|no|summarize this|rewrite this)(?:[,!\s]+(?:kavora|there|assistant))?[\s!?.]*$/i.test(
      query,
    );
  const isPureLocalCodeOrMath =
    /\b(?:refactor|fix|debug|format|convert|translate)\s+(?:this|the following|my)\b/i.test(query) ||
    (/```[\s\S]+```/.test(rawQuery) && !/\b(?:latest|current|version|release|docs?)\b/i.test(query));

  if (isGreetingOrTrivial || isPureLocalCodeOrMath) {
    return {
      intent: 'local-only',
      shouldSearch: false,
      needsFreshness: false,
      preferredSourceTier: 'general',
      keywords,
      reason: 'Self-contained or conversational request does not require external web searches.',
    };
  }

  const currentYear = now.getUTCFullYear();
  const mentionsRecentYear = new RegExp(`\\b(?:${currentYear - 1}|${currentYear}|${currentYear + 1})\\b`).test(
    query,
  );
  const needsFreshness =
    mentionsRecentYear ||
    /\b(latest|current|recent|today|yesterday|this week|this month|new release|changelog|breaking change|deprecated|policy|pricing|announced|status|outage|cve-\d{4})\b/i.test(
      query,
    );

  if (
    /\b(study|studies|paper|trial|clinical|meta-analysis|dataset|peer-reviewed|empirical|statistical|citation|arxiv|pubmed)\b/i.test(
      query,
    )
  ) {
    return {
      intent: 'scientific',
      shouldSearch: true,
      needsFreshness,
      preferredSourceTier: 'primary-study',
      keywords,
      reason: 'Scientific or empirical claim warrants primary studies or original datasets.',
    };
  }

  if (
    /\b(api|sdk|rfc|spec|specification|documentation|docs|react|next\.?js|typescript|postgres|postgresql|kubernetes|node\.?js|python|oauth|tls|http|sql|compiler|vitest)\b/i.test(
      query,
    )
  ) {
    return {
      intent: 'technical-docs',
      shouldSearch: true,
      needsFreshness,
      preferredSourceTier: 'official-docs',
      keywords,
      reason: 'Technical API or standards query should prioritize official documentation and specs.',
    };
  }

  if (needsFreshness) {
    return {
      intent: 'current-events',
      shouldSearch: true,
      needsFreshness: true,
      preferredSourceTier: 'authoritative-reference',
      keywords,
      reason: 'Time-sensitive query requires freshness-weighted authoritative sources.',
    };
  }

  if (/\b(compare|vs\.?|versus|trade-?offs?|differences? between|pros and cons)\b/i.test(query)) {
    return {
      intent: 'comparative',
      shouldSearch: true,
      needsFreshness: false,
      preferredSourceTier: 'authoritative-reference',
      keywords,
      reason: 'Comparative evaluation benefits from multiple independent authoritative sources.',
    };
  }

  if (/^(what|who|when|where|why|how|define|explain)\b/i.test(query)) {
    return {
      intent: 'factual',
      shouldSearch: true,
      needsFreshness: false,
      preferredSourceTier: 'authoritative-reference',
      keywords,
      reason: 'Factual inquiry benefits from grounded authoritative evidence.',
    };
  }

  return {
    intent: 'exploratory',
    shouldSearch: query.length >= 18,
    needsFreshness: false,
    preferredSourceTier: 'general',
    keywords,
    reason: 'General exploratory query.',
  };
}

/**
 * Evaluate source reliability signals without fabricating authority.
 */
export function scoreSourceReliability(
  candidate: EvidenceCandidate,
  intent?: QueryIntentClassification,
): SourceReliabilitySignal {
  const domain = extractDomain(candidate.url);
  const signals: string[] = [];
  let tier: SourceAuthorityTier = 'unknown';
  let score = 0.42;
  let isPrimarySource = false;

  if (!domain) {
    return {
      score: 0.25,
      tier: 'unknown',
      isPrimarySource: false,
      domain: '',
      signals: ['missing-valid-url'],
    };
  }

  if (STANDARDS_DOMAINS.has(domain)) {
    tier = 'standards-body';
    score = 0.94;
    isPrimarySource = true;
    signals.push('standards-specification');
  } else if (
    OFFICIAL_TECH_DOMAINS.has(domain) ||
    /^(docs?|developer|developers|spec|api)\./.test(domain) ||
    /\.(gov|mil)$/.test(domain)
  ) {
    tier = 'primary-official';
    score = 0.9;
    isPrimarySource = true;
    signals.push('official-primary-documentation');
  } else if (
    ACADEMIC_DOMAINS.has(domain) ||
    /(^|\.)(edu|ac\.[a-z]{2})$/.test(domain)
  ) {
    tier = 'academic-dataset';
    score = 0.88;
    isPrimarySource = true;
    signals.push('academic-or-dataset-source');
  } else if (domain === 'github.com' || domain === 'en.wikipedia.org') {
    tier = domain === 'github.com' ? 'reputable-technical' : 'encyclopedic';
    score = 0.74;
    signals.push(domain === 'github.com' ? 'source-repository' : 'encyclopedic-reference');
  } else if (COMMUNITY_DOMAINS.has(domain)) {
    tier = 'community';
    score = 0.48;
    signals.push('community-discussion');
  } else {
    tier = 'unknown';
    score = 0.52;
    signals.push('general-web-source');
  }

  // Intent alignment bonuses
  if (intent?.preferredSourceTier === 'official-docs' && (tier === 'primary-official' || tier === 'standards-body')) {
    score += 0.06;
    signals.push('matches-official-docs-preference');
  }
  if (intent?.preferredSourceTier === 'primary-study' && tier === 'academic-dataset') {
    score += 0.08;
    signals.push('matches-primary-study-preference');
  }

  // Content completeness & HTTPS signals
  if (candidate.url.startsWith('https://')) score += 0.02;
  const textLength = (candidate.fullText ?? candidate.snippet).trim().length;
  if (textLength < 40) {
    score -= 0.14;
    signals.push('thin-excerpt');
  } else if (textLength >= 200) {
    score += 0.03;
  }

  return {
    score: clamp01(score),
    tier,
    isPrimarySource,
    domain,
    signals,
  };
}

/**
 * Score source freshness from explicit publication/retrieval dates.
 * Missing publication dates are marked `'undated'` and never fabricated.
 */
export function scoreFreshness(
  publishedAt: string | undefined,
  intent: QueryIntentClassification,
  now = new Date(),
): FreshnessSignal {
  if (!publishedAt) {
    return {
      score: intent.needsFreshness ? 0.35 : 0.65,
      label: 'undated',
      ageDays: null,
    };
  }
  const timestamp = Date.parse(publishedAt);
  if (!Number.isFinite(timestamp)) {
    return {
      score: intent.needsFreshness ? 0.35 : 0.65,
      label: 'undated',
      ageDays: null,
    };
  }

  const ageDays = Math.max(0, Math.round((now.getTime() - timestamp) / 86_400_000));
  if (ageDays <= 30) {
    return { score: 1.0, label: 'recent', ageDays };
  }
  if (ageDays <= 180) {
    return { score: intent.needsFreshness ? 0.82 : 0.92, label: 'current', ageDays };
  }
  if (ageDays <= 730) {
    return { score: intent.needsFreshness ? 0.5 : 0.78, label: 'dated', ageDays };
  }
  return { score: intent.needsFreshness ? 0.2 : 0.6, label: 'stale', ageDays };
}

/**
 * Score lexical + phrase relevance of an evidence candidate against the query.
 */
export function scoreRelevance(query: string, candidate: EvidenceCandidate): number {
  const queryTerms = extractTerms(query);
  if (queryTerms.length === 0) return 0.5;

  const titleLower = cleanPlainText(candidate.title).toLowerCase();
  const bodyLower = cleanPlainText(candidate.fullText ?? candidate.snippet).toLowerCase();
  const titleTerms = new Set(extractTerms(candidate.title));
  const bodyTerms = new Set(extractTerms(`${candidate.title} ${candidate.fullText ?? candidate.snippet}`));

  let matchedBody = 0;
  let matchedTitle = 0;
  for (const term of queryTerms) {
    if (bodyTerms.has(term)) matchedBody += 1;
    if (titleTerms.has(term)) matchedTitle += 1;
  }

  const termCoverage = matchedBody / queryTerms.length;
  const titleCoverage = matchedTitle / queryTerms.length;

  // Exact multi-word phrase boost
  const cleanQueryLower = cleanPlainText(query).toLowerCase();
  const phraseMatch =
    cleanQueryLower.length >= 6 &&
    (titleLower.includes(cleanQueryLower) || bodyLower.includes(cleanQueryLower))
      ? 0.15
      : 0;

  return clamp01(termCoverage * 0.68 + titleCoverage * 0.25 + phraseMatch);
}

/**
 * Deduplicate search results by canonical URL and near-duplicate snippet/title text,
 * keeping the higher-reliability primary candidate when duplicates collide.
 */
export function deduplicateSearchResults(
  candidates: readonly EvidenceCandidate[],
  intent?: QueryIntentClassification,
): EvidenceCandidate[] {
  const byUrl = new Map<string, EvidenceCandidate>();
  for (const candidate of candidates) {
    const canonical = canonicalizeUrl(candidate.url);
    const existing = byUrl.get(canonical);
    if (!existing) {
      byUrl.set(canonical, candidate);
      continue;
    }
    const existingReliability = scoreSourceReliability(existing, intent).score;
    const nextReliability = scoreSourceReliability(candidate, intent).score;
    const existingLen = (existing.fullText ?? existing.snippet).length;
    const nextLen = (candidate.fullText ?? candidate.snippet).length;
    if (nextReliability > existingReliability || (nextReliability === existingReliability && nextLen > existingLen)) {
      byUrl.set(canonical, candidate);
    }
  }

  const uniqueByUrl = [...byUrl.values()];
  const deduped: Array<{ candidate: EvidenceCandidate; shingles: Set<string>; reliability: number }> = [];

  for (const candidate of uniqueByUrl) {
    const text = `${candidate.title} ${candidate.snippet}`;
    const shingles = wordShingles(text, 3);
    const reliability = scoreSourceReliability(candidate, intent).score;

    let duplicateIndex = -1;
    for (let i = 0; i < deduped.length; i += 1) {
      const sim = jaccardSimilarity(shingles, deduped[i]!.shingles);
      if (sim >= 0.72) {
        duplicateIndex = i;
        break;
      }
    }

    if (duplicateIndex < 0) {
      deduped.push({ candidate, shingles, reliability });
    } else if (reliability > deduped[duplicateIndex]!.reliability) {
      deduped[duplicateIndex] = { candidate, shingles, reliability };
    }
  }

  return deduped.map((entry) => entry.candidate);
}

/**
 * Deduplicate, score, and rank evidence candidates using intent-aware weights.
 */
export function rankSearchEvidence(
  query: string,
  candidates: readonly EvidenceCandidate[],
  options: { now?: Date; intent?: QueryIntentClassification } = {},
): RankedEvidence[] {
  const now = options.now ?? new Date();
  const intent = options.intent ?? classifyQueryIntent(query, now);
  const deduped = deduplicateSearchResults(candidates, intent);

  const weights = intent.needsFreshness
    ? { relevance: 0.45, reliability: 0.25, freshness: 0.3 }
    : { relevance: 0.55, reliability: 0.35, freshness: 0.1 };

  return deduped
    .map((candidate) => {
      const canonicalUrl = canonicalizeUrl(candidate.url);
      const reliability = scoreSourceReliability(candidate, intent);
      const freshness = scoreFreshness(candidate.publishedAt, intent, now);
      const relevanceScore = scoreRelevance(query, candidate);
      const combinedScore = clamp01(
        relevanceScore * weights.relevance +
          reliability.score * weights.reliability +
          freshness.score * weights.freshness,
      );
      const evidenceGranularity: EvidenceGranularity =
        candidate.evidenceGranularity ?? (candidate.fullText ? 'full-text' : 'snippet');
      const sanitizedSnippet = sanitizeUntrustedSnippet(candidate.fullText ?? candidate.snippet);
      const tokenEstimate = estimateTokens(
        `${candidate.title} ${canonicalUrl} ${sanitizedSnippet}`,
      );

      return {
        ...candidate,
        canonicalUrl,
        domain: reliability.domain,
        evidenceGranularity,
        relevanceScore,
        freshness,
        reliability,
        combinedScore,
        sanitizedSnippet,
        tokenEstimate,
      };
    })
    .sort((a, b) => b.combinedScore - a.combinedScore);
}

/**
 * Select diverse, high-signal evidence items within strict token and domain caps.
 */
export function selectEvidenceWithinBudget(
  ranked: readonly RankedEvidence[],
  options: EvidenceBudgetOptions = {},
): EvidenceBudgetSelection {
  const maxTokens = Math.max(100, options.maxTokens ?? 1800);
  const maxSources = Math.max(1, options.maxSources ?? 6);
  const maxPerDomain = Math.max(1, options.maxPerDomain ?? 2);
  const minCombinedScore = options.minCombinedScore ?? 0.25;

  const selected: RankedEvidence[] = [];
  const domainCounts = new Map<string, number>();
  let usedTokens = 0;

  for (const item of ranked) {
    if (selected.length >= maxSources) break;
    if (item.combinedScore < minCombinedScore) continue;
    const domain = item.domain || item.canonicalUrl;
    const count = domainCounts.get(domain) ?? 0;
    if (count >= maxPerDomain) continue;
    if (usedTokens + item.tokenEstimate > maxTokens) continue;

    selected.push(item);
    domainCounts.set(domain, count + 1);
    usedTokens += item.tokenEstimate;
  }

  const hasOnlySnippets =
    selected.length > 0 && selected.every((item) => item.evidenceGranularity === 'snippet');
  const coverageNotice =
    selected.length === 0
      ? 'No evidence met the relevance and budget thresholds.'
      : hasOnlySnippets
        ? 'Evidence consists of search snippets only; do not claim full webpages were read.'
        : 'Evidence includes full-text excerpts where marked.';

  return {
    selected,
    droppedCount: Math.max(0, ranked.length - selected.length),
    usedTokens,
    remainingTokens: Math.max(0, maxTokens - usedTokens),
    coverageNotice,
  };
}

/**
 * Associate claim sentences with supporting evidence IDs and mark unsupported claims
 * so inference stays strictly separated from verified citations.
 */
export function associateCitationsToClaims(
  claims: readonly string[],
  evidence: readonly Pick<RankedEvidence, 'id' | 'title' | 'sanitizedSnippet'>[],
): ClaimCitationLink[] {
  return claims
    .map((rawClaim) => cleanPlainText(rawClaim))
    .filter(Boolean)
    .map((claim) => {
      const claimTerms = extractTerms(claim);
      if (claimTerms.length === 0 || evidence.length === 0) {
        return {
          claim,
          citationIds: [],
          supportLevel: 'unsupported' as const,
          confidence: 0,
          matchedTerms: [],
        };
      }

      const claimNumbers = new Set(claim.match(/\b\d+(?:\.\d+)?%?\b/g) ?? []);
      const matches: Array<{ id: string; score: number; matched: string[] }> = [];

      for (const item of evidence) {
        const sourceText = `${item.title} ${item.sanitizedSnippet}`;
        const sourceTerms = new Set(extractTerms(sourceText));
        const matched = claimTerms.filter((term) => sourceTerms.has(term));
        if (matched.length === 0) continue;

        let score = matched.length / claimTerms.length;
        if (claimNumbers.size > 0) {
          const sourceNumbers = new Set(sourceText.match(/\b\d+(?:\.\d+)?%?\b/g) ?? []);
          const numMatched = [...claimNumbers].filter((n) => sourceNumbers.has(n)).length;
          if (numMatched > 0) score += 0.2 * (numMatched / claimNumbers.size);
          else score -= 0.15;
        }
        matches.push({ id: item.id, score: clamp01(score), matched });
      }

      matches.sort((a, b) => b.score - a.score);
      const strong = matches.filter((m) => m.score >= 0.45);
      const partial = matches.filter((m) => m.score >= 0.22);

      if (strong.length > 0) {
        return {
          claim,
          citationIds: strong.slice(0, 3).map((m) => m.id),
          supportLevel: 'supported' as const,
          confidence: Number(strong[0]!.score.toFixed(2)),
          matchedTerms: strong[0]!.matched,
        };
      }

      if (partial.length > 0) {
        return {
          claim,
          citationIds: partial.slice(0, 2).map((m) => m.id),
          supportLevel: 'partial' as const,
          confidence: Number(partial[0]!.score.toFixed(2)),
          matchedTerms: partial[0]!.matched,
        };
      }

      return {
        claim,
        citationIds: [],
        supportLevel: 'unsupported' as const,
        confidence: 0,
        matchedTerms: [],
      };
    });
}

function extractSubjectNumbers(text: string): number[] {
  return (text.match(/\b\d+(?:\.\d+)?\b/g) ?? [])
    .map(Number)
    .filter((n) => Number.isFinite(n) && (n < 1900 || n > 2100));
}

/**
 * Detect meaningful contradictions between evidence sources (polarity flips on shared subjects
 * or materially divergent numeric claims on overlapping topics).
 */
export function detectSourceConflicts(
  sources: readonly Pick<RankedEvidence, 'id' | 'title' | 'sanitizedSnippet'>[],
): SourceConflict[] {
  const conflicts: SourceConflict[] = [];
  const analyzed = sources.map((source) => {
    const text = `${source.title}. ${source.sanitizedSnippet}`;
    return {
      source,
      text,
      terms: new Set(extractTerms(text)),
      hasPositive: POSITIVE_MARKERS.test(text),
      hasNegative: NEGATIVE_MARKERS.test(text),
      numbers: extractSubjectNumbers(text),
    };
  });

  for (let i = 0; i < analyzed.length; i += 1) {
    for (let j = i + 1; j < analyzed.length; j += 1) {
      const a = analyzed[i]!;
      const b = analyzed[j]!;
      const overlap = [...a.terms].filter((term) => b.terms.has(term));
      if (overlap.length < 3) continue;
      const topic = overlap.slice(0, 4).join(', ');

      // 1. Polarity contradiction: one asserts affirmative while the other asserts negation on same topic.
      const oppositePolarity =
        (a.hasPositive && !a.hasNegative && b.hasNegative && !b.hasPositive) ||
        (b.hasPositive && !b.hasNegative && a.hasNegative && !a.hasPositive);

      if (oppositePolarity) {
        conflicts.push({
          topic,
          sourceAId: a.source.id,
          sourceBId: b.source.id,
          reason: `Sources express opposing normative/support positions on shared topic (${topic}).`,
          severity: 'high',
          evidenceA: a.source.sanitizedSnippet.slice(0, 180),
          evidenceB: b.source.sanitizedSnippet.slice(0, 180),
        });
        continue;
      }

      // 2. Numeric contradiction on high-overlap sources
      if (overlap.length >= 4 && a.numbers.length > 0 && b.numbers.length > 0) {
        const nA = a.numbers[0]!;
        const nB = b.numbers[0]!;
        const maxVal = Math.max(Math.abs(nA), Math.abs(nB), 1);
        if (Math.abs(nA - nB) / maxVal >= 0.35 && !b.numbers.includes(nA)) {
          conflicts.push({
            topic,
            sourceAId: a.source.id,
            sourceBId: b.source.id,
            reason: `Numeric values differ substantially (${nA} vs ${nB}) for overlapping topic (${topic}).`,
            severity: 'moderate',
            evidenceA: a.source.sanitizedSnippet.slice(0, 180),
            evidenceB: b.source.sanitizedSnippet.slice(0, 180),
          });
        }
      }
    }
  }

  return conflicts;
}

/**
 * Build a strictly bounded multi-step research plan that avoids repeated searches
 * for trivial/local requests and caps search count and total budget for complex ones.
 */
export function planBoundedResearch(
  rawQuery: string,
  options: { maxSteps?: number; maxSearches?: number; timeBudgetMs?: number; now?: Date } = {},
): BoundedResearchPlan {
  const maxSteps = Math.max(1, Math.min(4, options.maxSteps ?? 3));
  const maxSearches = Math.max(1, Math.min(4, options.maxSearches ?? 3));
  const timeBudgetMs = Math.max(500, Math.min(15_000, options.timeBudgetMs ?? 6_000));
  const now = options.now ?? new Date();
  const query = cleanPlainText(rawQuery);
  const intent = classifyQueryIntent(query, now);

  if (!intent.shouldSearch) {
    return {
      shouldSearch: false,
      intent,
      steps: [],
      maxSearches: 0,
      timeBudgetMs: 0,
    };
  }

  const steps: BoundedResearchStep[] = [];
  const compact = query.slice(0, 160);

  if (intent.intent === 'comparative') {
    const parts = query.split(/\b(?:vs\.?|versus|compared to|and)\b/i).map(cleanPlainText).filter(Boolean);
    if (parts.length >= 2) {
      steps.push(
        {
          stepIndex: 1,
          subQuery: `${parts[0]!.slice(0, 80)} primary characteristics and documentation`,
          purpose: 'Gather baseline evidence on the first option.',
          targetTier: intent.preferredSourceTier,
        },
        {
          stepIndex: 2,
          subQuery: `${parts[1]!.slice(0, 80)} primary characteristics and documentation`,
          purpose: 'Gather baseline evidence on the second option.',
          targetTier: intent.preferredSourceTier,
        },
      );
      if (maxSteps >= 3) {
        steps.push({
          stepIndex: 3,
          subQuery: `${compact} benchmarks trade-offs comparison`,
          purpose: 'Find direct comparative benchmarks or documented trade-offs.',
          targetTier: intent.preferredSourceTier,
        });
      }
    }
  }

  if (steps.length === 0) {
    steps.push({
      stepIndex: 1,
      subQuery: compact,
      purpose: 'Primary evidence lookup for the core question.',
      targetTier: intent.preferredSourceTier,
    });

    if ((intent.intent === 'scientific' || intent.intent === 'technical-docs') && maxSteps >= 2) {
      steps.push({
        stepIndex: 2,
        subQuery:
          intent.intent === 'scientific'
            ? `${compact} empirical study methodology limitations`
            : `${compact} official documentation constraints`,
        purpose: 'Verify primary source details, edge cases, and caveats.',
        targetTier: intent.preferredSourceTier,
      });
    }
  }

  const boundedSteps = steps.slice(0, Math.min(maxSteps, maxSearches));
  return {
    shouldSearch: true,
    intent,
    steps: boundedSteps,
    maxSearches: Math.min(maxSearches, boundedSteps.length),
    timeBudgetMs,
  };
}

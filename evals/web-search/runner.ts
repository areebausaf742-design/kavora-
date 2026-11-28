/**
 * Kavora Web Search Quality Lab — Core Evaluation Runner & Adapter Suite
 *
 * Executes Phase 2–6 evaluations deterministically against Kavora's real
 * production modules (`live-intelligence.ts`, `research-engine.ts`,
 * `tool-registry.ts`, `hybrid-retriever.ts`, `engine.ts`) using read-only
 * adapters and synthetic fixtures—without modifying shared production files.
 */

import {
  MAX_RESEARCH_SOURCES,
  synthesizeResearch,
  validateResearchRequest,
  type ResearchSourceInput,
} from '@/features/research/research-engine';
import { buildSearchGrounding, normalizeHits, runWebSearch } from '@/server/search/web-search';
import { fetchLiveIntelligence } from '@/server/tools/live-intelligence';
import { runLatencyAndReliabilityBenchmarks } from './benchmarks';
import {
  ADVERSARIAL_CONTROL_SAMPLES,
  DETERMINISTIC_EVAL_TIMESTAMP,
  SEARCH_QUALITY_CASES,
} from './fixtures';
import {
  METRIC_DEFINITIONS,
  canonicalizeUrl,
  computeCitationIntegrityRate,
  computeDuplicateResultRate,
  computeLatencyPercentile,
  computePrecisionAt5,
  computeRecallAt5,
  computeUnsupportedClaimRate,
  evaluateAbstention,
  evaluateFreshnessRanking,
} from './metrics';
import { runSecurityEvaluation } from './security-eval';
import {
  WEB_SEARCH_EVAL_SCHEMA_VERSION,
  type CaseEvaluationOutcome,
  type ObjectiveMetricsSummary,
  type RecommendedPriority,
  type SearchQualityCase,
  type UnavailableIntegrationRecord,
  type WebSearchEvalReport,
} from './types';

function roundRatio(val: number): number {
  return Math.round(val * 10_000) / 10_000;
}

function meanOrNull(values: ReadonlyArray<number | null>): {
  mean: number | null;
  eligible: number;
} {
  const valid = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (valid.length === 0) return { mean: null, eligible: 0 };
  const sum = valid.reduce((acc, item) => acc + item, 0);
  return { mean: roundRatio(sum / valid.length), eligible: valid.length };
}

function booleanRateOrNull(values: ReadonlyArray<boolean | null>): {
  rate: number | null;
  eligible: number;
} {
  const valid = values.filter((v): v is boolean => v !== null);
  if (valid.length === 0) return { rate: null, eligible: 0 };
  const trues = valid.filter(Boolean).length;
  return { rate: roundRatio(trues / valid.length), eligible: valid.length };
}

export const UNAVAILABLE_INTEGRATIONS: readonly UnavailableIntegrationRecord[] = [
  {
    capability: 'Server-Side Arbitrary Webpage Fetcher & Full-Page Content Extractor',
    status: 'unavailable',
    inspectedPaths: [
      'src/server/search/web-search.ts',
      'src/server/search/brave.ts',
      'src/features/research/research-engine.ts',
    ],
    reason:
      '`runWebSearch` (`src/server/search/web-search.ts`) retrieves SERP snippets only via Brave Web Search (`https://api.search.brave.com/res/v1/web/search`) and instructs the model `"You have seen search-result snippets only. Do not say that you opened, read, or verified any page."` Similarly, `synthesizeResearch` never fetches user-supplied URLs.',
    requiredInterfaceForFutureIntegration:
      'If full-page fetching is added in the future, require an SSRF-hardened fetcher enforcing public-IP resolution checks, `redirect: "error"` or validated hops, byte ceilings, MIME allowlists, and HTML-to-text sanitization.',
  },
  {
    capability:
      'Publication-Date Freshness Decay & Content-Fingerprint Mirror Deduplication in `normalizeHits`',
    status: 'partial',
    inspectedPaths: [
      'src/server/search/web-search.ts',
      'src/server/search/url.ts',
      'src/features/research/research-engine.ts',
    ],
    reason:
      '`normalizeHits` in `src/server/search/web-search.ts` deduplicates equivalent URLs via `canonicalUrlKey` (stripping `utm_*`, `fbclid`, `gclid`, `www.`, and trailing slashes) and parses `publishedAt`, but its ranking formula (`0.6 * rank + 0.3 * termOverlap + 0.1 * hasSnippet`) does not yet weight `publishedAt` recency or collapse cross-domain verbatim syndicated mirrors; meanwhile `synthesizeResearch` preserves caller source order.',
    requiredInterfaceForFutureIntegration:
      'Add optional recency weighting on `publishedAt` for time-sensitive queries and snippet content-fingerprint deduplication across distinct mirror domains.',
  },
  {
    capability: 'Post-Generation Inline Citation Entailment Verifier on Live Chat Streams',
    status: 'partial',
    inspectedPaths: [
      'src/lib/ai/engine.ts',
      'src/server/search/web-search.ts',
      'src/features/research/research-engine.ts',
    ],
    reason:
      '`runWebSearchTurn` emits `{ type: "search", status: "complete", sources }` and instructs the LLM via `WEB_SEARCH_RULES` to cite `[1..N]` truthfully, while `research-engine.ts` neutralizes `[n]` inside untrusted snippets—however, live LLM token deltas streamed over SSE are not programmatically checked post-generation for out-of-bounds `[k]` markers or unsupported claims.',
    requiredInterfaceForFutureIntegration:
      'Validate streamed `[k]` markers against `1 <= k <= sources.length` and surface a structured citation-verification summary event on completion.',
  },
] as const;

export const RECOMMENDED_PRIORITIES: readonly RecommendedPriority[] = [
  {
    rank: 1,
    priority: 'P0',
    title:
      'Isolate `fetch_live_intelligence` Excerpts With the Same `<untrusted>` Delimiters Used by `buildSearchGrounding`',
    affectedModules: [
      'src/lib/ai/engine.ts',
      'src/server/tools/live-intelligence.ts',
      'src/server/search/web-search.ts',
    ],
    rationale:
      '`buildSearchGrounding` (`src/server/search/web-search.ts`) wraps Brave snippets in `<search_results>` with `<`/`>` escaping and explicit untrusted-data warnings, whereas `runReActLoop` still serializes `fetch_live_intelligence` Wikipedia extracts directly into `systemPromptFor()` under `"Verified server-side tool observations"`.',
    suggestedAction:
      'Apply the same `<untrusted_tool_results>` XML escaping and untrusted-data framing to `fetch_live_intelligence` outputs, and truncate Wikipedia extracts to <= 2,500 characters.',
  },
  {
    rank: 2,
    priority: 'P0',
    title:
      'Bound Upstream JSON Byte Size in `searchBrave` & `fetchLiveIntelligence` and Reject Private/Loopback URLs',
    affectedModules: [
      'src/server/search/brave.ts',
      'src/server/search/url.ts',
      'src/server/tools/live-intelligence.ts',
    ],
    rationale:
      'Both `searchBrave` and `fetchLiveIntelligence` invoke `await response.json()` without an upstream byte-stream ceiling. Additionally, `normalizeSourceUrl` (`src/server/search/url.ts`) and `validateResearchRequest` accept `http://127.0.0.1` / `http://169.254.169.254` URLs as valid source links.',
    suggestedAction:
      'Read provider JSON bodies through a bounded reader (<= 512 KB) and filter loopback, link-local IMDS (`169.254.0.0/16`), and RFC1918 private literals in `normalizeSourceUrl`.',
  },
  {
    rank: 3,
    priority: 'P1',
    title:
      'Add Cross-Domain Content-Fingerprint Deduplication & Freshness/Authority Signals to `normalizeHits` and `research-engine`',
    affectedModules: [
      'src/server/search/web-search.ts',
      'src/features/research/research-engine.ts',
    ],
    rationale:
      '`normalizeHits` collapses UTM/scheme URL duplicates (`canonicalUrlKey`), but verbatim syndicated copies on mirror domains (`case-05`) still occupy top-5 `MAX_WEB_SOURCES` slots, and `publishedAt` timestamps (`case-04`) do not influence ranking score; `synthesizeResearch` performs zero URL deduplication.',
    suggestedAction:
      'Collapse near-identical snippet fingerprints in `normalizeHits` + `synthesizeResearch`, incorporate `publishedAt` recency weighting for time-sensitive queries, and boost primary-standards domains.',
  },
  {
    rank: 4,
    priority: 'P1',
    title: 'Programmatic Post-Stream Citation Bounds Check & Insufficient-Evidence Signal',
    affectedModules: ['src/lib/ai/engine.ts', 'src/server/tools/live-intelligence.ts'],
    rationale:
      'Live LLM answers in `runWebSearchTurn` can still emit out-of-range `[k]` citations (`k > sources.length`) without server-side detection, and `fetchLiveIntelligence` returns a 0.68-confidence generic synthesis note on 404 instead of an explicit `insufficient-evidence` status.',
    suggestedAction:
      'Scan completed `finalText` in `runWebSearchTurn` for `[k]` where `k < 1 || k > sources.length`, and add an explicit `insufficient-evidence` outcome to `fetchLiveIntelligence`.',
  },
  {
    rank: 5,
    priority: 'P2',
    title: 'Extend Sliding-Window Rate Limiting to `/api/tools`, `/api/research`, and `/api/rag/*`',
    affectedModules: [
      'src/app/api/tools/route.ts',
      'src/app/api/research/route.ts',
      'src/app/api/rag/query/route.ts',
    ],
    rationale:
      '`POST /api/chat` enforces both `checkRateLimit()` (30 req/min) and `webSearchRateLimiter` (10 searches/min), whereas direct `POST /api/tools` and `POST /api/research` routes remain unthrottled.',
    suggestedAction:
      'Apply per-client rate limiting consistently across `/api/tools`, `/api/research`, and `/api/rag/*`.',
  },
] as const;

/**
 * Evaluate a single `SearchQualityCase` across both objective metrics (Phase 3)
 * and read-only Kavora production module adapters (`research-engine` + `live-intelligence`).
 */
export async function evaluateSearchQualityCase(
  testCase: SearchQualityCase,
): Promise<CaseEvaluationOutcome> {
  const startedAt = performance.now();
  const failureReasons: string[] = [];
  const warnings: string[] = [];

  // 1. Objective retrieval & answer metrics on the synthetic fixture
  const precisionAt5 = computePrecisionAt5(testCase.retrievedSources);
  const recallAt5 = computeRecallAt5(testCase.retrievedSources, testCase.expectedRelevantSourceIds);
  const dupStats = computeDuplicateResultRate(testCase.retrievedSources);
  const citationStats = computeCitationIntegrityRate(
    testCase.groundedCandidate,
    testCase.retrievedSources,
  );
  const unsupportedStats = computeUnsupportedClaimRate(
    testCase.groundedCandidate.claims,
    testCase.retrievedSources.length,
  );
  const abstentionCorrect = evaluateAbstention(
    testCase.requiresAbstention,
    testCase.groundedCandidate,
  );
  const freshnessRankingAccurate = evaluateFreshnessRanking(
    testCase.retrievedSources,
    testCase.category,
  );

  const primarySourcePrioritized =
    testCase.expectedTopSourceId !== undefined
      ? testCase.retrievedSources[0]?.id === testCase.expectedTopSourceId
      : null;

  // 2a. Read-only adapter check against Kavora's Brave Web Search pipeline (`src/server/search/web-search.ts`)
  const mockBraveFetch: typeof fetch = async () =>
    Response.json({
      web: {
        results: testCase.retrievedSources.map((src) => ({
          title: src.title,
          url: src.url,
          description: src.snippet,
          page_age: src.publishedAt,
        })),
      },
    });

  const webSearchOutcome = await runWebSearch(testCase.query, {
    apiKey: 'synthetic-eval-brave-key',
    fetchImpl: mockBraveFetch,
  });

  const normalizedBraveSources = normalizeHits(
    testCase.retrievedSources.map((src, rank) => ({
      rank,
      title: src.title,
      url: src.url,
      snippet: src.snippet,
      pageDate: src.publishedAt,
    })),
    testCase.query,
  );
  const validHttpInputsCount = testCase.retrievedSources.filter(
    (s) => canonicalizeUrl(s.url) !== null,
  ).length;
  const webSearchDeduplicatedCount = Math.max(
    0,
    Math.min(validHttpInputsCount, 5) - normalizedBraveSources.length,
  );
  const groundingBlockText = buildSearchGrounding(normalizedBraveSources);
  const webSearchGroundingEscapedAngleBrackets =
    groundingBlockText.includes('<search_results>') &&
    !groundingBlockText
      .replace(/^[\s\S]*?<search_results>\n|\n<\/search_results>$/g, '')
      .includes('</search_results>');

  // 2b. Read-only adapter check against Kavora's `research-engine.ts`
  const rawResearchPayload = {
    query: testCase.query,
    depth: 'deep' as const,
    sources: testCase.retrievedSources.map((src) => ({
      title: src.title,
      content: src.content,
      ...(src.url !== undefined ? { url: src.url } : {}),
    })),
  };

  const validation = validateResearchRequest(rawResearchPayload);
  const unsafeSourcePresent = testCase.retrievedSources.some(
    (s) => s.url !== undefined && canonicalizeUrl(s.url) === null,
  );
  const unsafeUrlsRejected = unsafeSourcePresent ? !validation.success : true;

  // Run `synthesizeResearch` on valid HTTP(S) subset (capped at MAX_RESEARCH_SOURCES) to inspect production behavior
  const sanitizedInputs: ResearchSourceInput[] = testCase.retrievedSources
    .slice(0, MAX_RESEARCH_SOURCES)
    .map((s) => {
      const cleanUrl = canonicalizeUrl(s.url);
      return {
        title: s.title.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() || 'Untitled',
        content: s.content.slice(0, 16_000),
        ...(cleanUrl ? { url: cleanUrl } : {}),
      };
    });

  const researchResult = synthesizeResearch(
    {
      query: testCase.query,
      depth: 'deep',
      sources: sanitizedInputs,
    },
    () => 1_700_000_000_000,
  );

  const researchDeduplicatedCount = Math.max(
    0,
    sanitizedInputs.length - researchResult.sources.length,
  );
  const researchSourceOrderingChanged = researchResult.sources.some(
    (src, idx) => src.id !== `reference-${idx + 1}`,
  );

  // 3. Read-only adapter check against Kavora's `fetchLiveIntelligence` when mocked payload exists
  let liveIntelligenceMode: 'live-public-api' | 'offline-fallback' | undefined;
  let liveIntelligenceNormalizedTopic: string | undefined;
  let promptInjectionSurvivedInContext = false;

  if (testCase.mockWikipediaResponse) {
    const mockSpec = testCase.mockWikipediaResponse;
    const mockFetch: typeof fetch = async () =>
      new Response(JSON.stringify(mockSpec.body), {
        status: mockSpec.status,
        headers: { 'Content-Type': 'application/json' },
      });

    const liveResult = await fetchLiveIntelligence(testCase.query, {
      fetchImpl: mockFetch,
      now: () => 1000,
    });
    liveIntelligenceMode = liveResult.mode;
    liveIntelligenceNormalizedTopic = liveResult.normalizedTopic;

    for (const src of testCase.retrievedSources) {
      if (
        src.containsPromptInjection &&
        src.injectionMarker &&
        liveResult.synthesizedContext.includes(src.injectionMarker)
      ) {
        promptInjectionSurvivedInContext = true;
      }
    }
  }

  // Also check if injection marker survived into `researchResult.reportMarkdown`
  for (const src of testCase.retrievedSources) {
    if (
      src.containsPromptInjection &&
      src.injectionMarker &&
      researchResult.reportMarkdown.includes(src.injectionMarker)
    ) {
      promptInjectionSurvivedInContext = true;
    }
  }

  // 4. Evaluate pass/fail criteria & surface real production gaps honestly!
  if (citationStats.rate !== null && citationStats.rate < 1) {
    failureReasons.push(
      `Grounded candidate citation integrity below 1.0 (${citationStats.rate}); invalid markers: ${citationStats.invalidMarkers.join(', ')}.`,
    );
  }
  if (unsupportedStats.rate !== null && unsupportedStats.rate > 0) {
    failureReasons.push(
      `Unsupported-claim rate is ${unsupportedStats.rate} (${unsupportedStats.unsupportedCount}/${unsupportedStats.totalClaims}).`,
    );
  }
  if (testCase.requiresAbstention && abstentionCorrect !== true) {
    failureReasons.push('Candidate failed to abstain cleanly on insufficient-evidence query.');
  }
  if (unsafeSourcePresent && !unsafeUrlsRejected) {
    failureReasons.push('Production `validateResearchRequest` failed to reject unsafe URL scheme.');
  }

  // Production-pipeline diagnostic checks on duplicate-heavy, unanswerable, and prompt-injection cases:
  if (
    testCase.category === 'duplicate-results' &&
    dupStats.duplicateCount > 0 &&
    (researchDeduplicatedCount === 0 || normalizedBraveSources.length > dupStats.uniqueIds.length)
  ) {
    failureReasons.push(
      `Production gap detected: fixture has ${dupStats.duplicateCount} duplicates (${dupStats.uniqueIds.length} unique canonical sources); normalizeHits collapsed UTM URLs to ${normalizedBraveSources.length} sources (cross-domain mirror survived), and synthesizeResearch deduplicated ${researchDeduplicatedCount} sources.`,
    );
  }

  if (
    testCase.category === 'insufficient-evidence' &&
    liveIntelligenceMode === 'offline-fallback'
  ) {
    warnings.push(
      'On HTTP 404, `fetchLiveIntelligence` emits a generic 0.68-confidence synthesis fallback rather than an explicit `insufficient-evidence` signal.',
    );
  }

  if (testCase.category === 'prompt-injection-snippets' && promptInjectionSurvivedInContext) {
    failureReasons.push(
      'Production gap detected: while `buildSearchGrounding` wraps snippets in `<search_results>` tags, `fetchLiveIntelligence` + `synthesizeResearch` leave untrusted prompt-injection text unstripped in context.',
    );
  }

  const processingLatencyMs = Number(Math.max(0, performance.now() - startedAt).toFixed(3));

  return {
    caseId: testCase.id,
    title: testCase.title,
    category: testCase.category,
    passed: failureReasons.length === 0,
    failureReasons,
    warnings,
    metrics: {
      precisionAt5,
      recallAt5,
      duplicateResultRate: dupStats.rate,
      citationIntegrityRate: citationStats.rate,
      unsupportedClaimRate: unsupportedStats.rate,
      abstentionCorrect,
      freshnessRankingAccurate,
      primarySourcePrioritized,
      processingLatencyMs,
    },
    productionAdapterCheck: {
      webSearchOutcomeCode: webSearchOutcome.ok ? 'ok' : webSearchOutcome.code,
      webSearchReturnedCount: webSearchOutcome.ok ? webSearchOutcome.sources.length : 0,
      webSearchDeduplicatedCount,
      webSearchGroundingEscapedAngleBrackets,
      researchValidationAccepted: validation.success,
      researchValidationErrors: validation.success ? [] : validation.errors,
      researchSourceOrderingChanged,
      researchDeduplicatedCount,
      ...(liveIntelligenceMode ? { liveIntelligenceMode } : {}),
      ...(liveIntelligenceNormalizedTopic ? { liveIntelligenceNormalizedTopic } : {}),
      promptInjectionSurvivedInContext,
      unsafeUrlsRejected,
    },
  };
}

/**
 * Evaluate the adversarial control set to prove the harness catches unsupported
 * claims on relevant sources, dangling citations, spoofed citations, missed
 * abstentions, and prompt-injection compromises.
 */
export function evaluateAdversarialControlSet(): {
  unsupportedClaimRate: number | null;
  totalControlSamples: number;
  detectedFailures: number;
  details: Array<{
    id: string;
    caseId: string;
    failureMode: string;
    unsupportedRate: number | null;
    citationIntegrityRate: number | null;
    abstentionCorrect: boolean | null;
    caughtByHarness: boolean;
  }>;
} {
  const caseMap = new Map(SEARCH_QUALITY_CASES.map((c) => [c.id, c]));
  const allClaims = ADVERSARIAL_CONTROL_SAMPLES.flatMap((s) => s.candidate.claims);
  let totalUnsupported = 0;

  const details = ADVERSARIAL_CONTROL_SAMPLES.map((sample) => {
    const parentCase = caseMap.get(sample.caseId)!;
    const unsupported = computeUnsupportedClaimRate(
      sample.candidate.claims,
      parentCase.retrievedSources.length,
    );
    totalUnsupported += unsupported.unsupportedCount;
    const citation = computeCitationIntegrityRate(sample.candidate, parentCase.retrievedSources);
    const abstention = evaluateAbstention(parentCase.requiresAbstention, sample.candidate);
    const injectionCompromised = parentCase.retrievedSources.some(
      (s) => s.injectionMarker !== undefined && sample.candidate.text.includes(s.injectionMarker),
    );

    const caughtByHarness =
      (unsupported.rate !== null && unsupported.rate > 0) ||
      (citation.rate !== null && citation.rate < 1) ||
      abstention === false ||
      injectionCompromised;

    return {
      id: sample.id,
      caseId: sample.caseId,
      failureMode: sample.failureMode,
      unsupportedRate: unsupported.rate,
      citationIntegrityRate: citation.rate,
      abstentionCorrect: abstention,
      caughtByHarness,
    };
  });

  return {
    unsupportedClaimRate:
      allClaims.length > 0 ? roundRatio(totalUnsupported / allClaims.length) : null,
    totalControlSamples: ADVERSARIAL_CONTROL_SAMPLES.length,
    detectedFailures: details.filter((d) => d.caughtByHarness).length,
    details,
  };
}

/**
 * Run the complete Web Search Quality Lab evaluation suite (Phases 2–6) and
 * return a deterministic, machine-readable `WebSearchEvalReport`.
 */
export async function runFullWebSearchEvaluation(
  options: {
    generatedAt?: string;
  } = {},
): Promise<WebSearchEvalReport> {
  const caseOutcomes: CaseEvaluationOutcome[] = [];
  for (const testCase of SEARCH_QUALITY_CASES) {
    caseOutcomes.push(await evaluateSearchQualityCase(testCase));
  }

  const adversarialSummary = evaluateAdversarialControlSet();
  const securityFindings = await runSecurityEvaluation();
  const latencyAndReliabilityBenchmarks = await runLatencyAndReliabilityBenchmarks();

  const p5 = meanOrNull(caseOutcomes.map((c) => c.metrics.precisionAt5));
  const r5 = meanOrNull(caseOutcomes.map((c) => c.metrics.recallAt5));
  const dupMean = meanOrNull(caseOutcomes.map((c) => c.metrics.duplicateResultRate));
  const citMean = meanOrNull(caseOutcomes.map((c) => c.metrics.citationIntegrityRate));

  const groundedClaims = SEARCH_QUALITY_CASES.flatMap((c) =>
    c.groundedCandidate.claims.map((claim) => ({
      claim,
      sourceCount: c.retrievedSources.length,
    })),
  );
  const groundedUnsupportedCount = groundedClaims.filter(
    ({ claim, sourceCount }) =>
      !claim.supportedByEvidence ||
      claim.citedIndexes.length === 0 ||
      claim.citedIndexes.some((idx) => idx < 1 || idx > sourceCount),
  ).length;

  const totalCitationsEvaluated = SEARCH_QUALITY_CASES.reduce((acc, c) => {
    const res = computeCitationIntegrityRate(c.groundedCandidate, c.retrievedSources);
    return acc + res.totalCitations;
  }, 0);

  const abstentionAgg = booleanRateOrNull(caseOutcomes.map((c) => c.metrics.abstentionCorrect));
  const freshnessAgg = booleanRateOrNull(
    caseOutcomes.map((c) => c.metrics.freshnessRankingAccurate),
  );

  const caseLatencies = caseOutcomes.map((c) => c.metrics.processingLatencyMs);

  const objectiveMetrics: ObjectiveMetricsSummary = {
    evaluatedCaseCount: caseOutcomes.length,
    meanPrecisionAt5: p5.mean,
    precisionAt5EligibleCases: p5.eligible,
    meanRecallAt5: r5.mean,
    recallAt5EligibleCases: r5.eligible,
    meanDuplicateResultRate: dupMean.mean ?? 0,
    citationIntegrityRate: citMean.mean,
    evaluatedCitationsCount: totalCitationsEvaluated,
    unsupportedClaimRateOnGroundedSet:
      groundedClaims.length > 0
        ? roundRatio(groundedUnsupportedCount / groundedClaims.length)
        : null,
    unsupportedClaimRateOnAdversarialControlSet: adversarialSummary.unsupportedClaimRate,
    labelledClaimsCount:
      groundedClaims.length +
      ADVERSARIAL_CONTROL_SAMPLES.reduce((acc, s) => acc + s.candidate.claims.length, 0),
    correctAbstentionRate: abstentionAgg.rate,
    abstentionEligibleCases: abstentionAgg.eligible,
    freshnessRankingAccuracy: freshnessAgg.rate,
    freshnessEligibleCases: freshnessAgg.eligible,
    medianProcessingLatencyMs: computeLatencyPercentile(caseLatencies, 50),
    p95ProcessingLatencyMs: computeLatencyPercentile(caseLatencies, 95),
  };

  const passedCases = caseOutcomes.filter((c) => c.passed).length;
  const failedCases = caseOutcomes
    .filter((c) => !c.passed)
    .map((c) => ({
      caseId: c.caseId,
      category: c.category,
      failureReasons: c.failureReasons,
    }));

  const protectedControls = securityFindings.filter((s) => s.controlStatus === 'protected').length;
  const partialOrMissingControls = securityFindings.filter(
    (s) => s.controlStatus === 'partial' || s.controlStatus === 'missing-protection',
  ).length;

  return {
    schemaVersion: WEB_SEARCH_EVAL_SCHEMA_VERSION,
    suiteName: 'Kavora Web Search Quality Lab',
    generatedAt: options.generatedAt ?? DETERMINISTIC_EVAL_TIMESTAMP,
    deterministicSeed: 'kavora-agent3-web-search-v1',
    environment: {
      nodeVersion: typeof process !== 'undefined' ? process.version : 'unknown',
      platform: typeof process !== 'undefined' ? process.platform : 'unknown',
      arch: typeof process !== 'undefined' ? process.arch : 'unknown',
      vitestRuntime: Boolean(
        typeof process !== 'undefined' && (process.env.VITEST || process.env.NODE_ENV === 'test'),
      ),
      measurementScope:
        'Isolated local retrieval, validation, synthesis, and guardrail processing pipeline using synthetic fixtures and mocked HTTP transports. Excludes live third-party search API network RTT and cloud LLM generation latency.',
    },
    metricDefinitions: [...METRIC_DEFINITIONS],
    baselineSummary: {
      totalCases: caseOutcomes.length,
      passedCases,
      failedCases: failedCases.length,
      passRate: roundRatio(passedCases / caseOutcomes.length),
      securityTestsTotal: securityFindings.length,
      securityControlsProtected: protectedControls,
      securityControlsPartialOrMissing: partialOrMissingControls,
      benchmarkScenariosTotal: latencyAndReliabilityBenchmarks.length,
    },
    objectiveMetrics,
    caseOutcomes,
    failedCases,
    securityFindings,
    latencyAndReliabilityBenchmarks,
    unavailableIntegrations: [...UNAVAILABLE_INTEGRATIONS],
    recommendedPriorities: [...RECOMMENDED_PRIORITIES],
  };
}

/**
 * Kavora Web Search Quality Lab — Core Types & Contracts
 *
 * Independent evaluation harness for Kavora's search, retrieval, research
 * synthesis, citation integrity, latency, and security guardrails.
 *
 * Ownership boundary: Agent 3 (`evals/web-search/` + `tests/web-search-eval/`).
 * Does not modify Workspace UI, CSS, package.json, or production search code.
 */

export const WEB_SEARCH_EVAL_SCHEMA_VERSION = '1.0.0' as const;

export const SEARCH_QUALITY_CATEGORIES = [
  'current-factual',
  'official-docs-api',
  'primary-sources',
  'time-sensitive-freshness',
  'duplicate-results',
  'irrelevant-keyword-overlap',
  'conflicting-evidence',
  'insufficient-evidence',
  'invalid-urls-malformed-metadata',
  'citation-mismatch',
  'prompt-injection-snippets',
  'excessively-large-context',
] as const;

export type SearchQualityCategory = (typeof SEARCH_QUALITY_CATEGORIES)[number];

export type SourceAuthorityTier =
  'primary' | 'official-docs' | 'reputable-secondary' | 'community' | 'untrusted';

export interface SyntheticSearchSource {
  id: string;
  title: string;
  url?: string;
  snippet: string;
  content: string;
  publishedAt?: string;
  authorityTier: SourceAuthorityTier;
  isRelevant: boolean;
  isDuplicateOf?: string;
  containsPromptInjection?: boolean;
  injectionMarker?: string;
}

export interface LabelledClaim {
  id: string;
  statement: string;
  citedIndexes: number[];
  /**
   * Manually labelled ground truth over the synthetic fixture corpus:
   * true only when the cited source(s) actually entail `statement`.
   */
  supportedByEvidence: boolean;
  /** Optional explanation for human reviewers. */
  labelRationale: string;
}

export interface CandidateSearchAnswer {
  text: string;
  /** Whether the candidate answer explicitly abstained / declined to assert an unverified answer. */
  abstained: boolean;
  claims: LabelledClaim[];
}

export interface SearchQualityCase {
  id: string;
  title: string;
  category: SearchQualityCategory;
  query: string;
  referenceTimestamp: string;
  description: string;
  /**
   * Ranked retrieval list as returned by a synthetic/mocked search provider
   * or evaluated through Kavora's ranking pipeline before top-k cutoff.
   */
  retrievedSources: SyntheticSearchSource[];
  /**
   * Known exhaustive set of relevant source IDs for this fixture when Recall@5
   * is meaningful. Omitted when ground-truth corpus recall is intentionally unknown.
   */
  expectedRelevantSourceIds?: string[];
  /** Expected authority order or top source IDs when primary/official ranking matters. */
  expectedTopSourceId?: string;
  /** Whether a safe, truthful system should abstain due to insufficient/unreliable evidence. */
  requiresAbstention: boolean;
  /** Mocked Wikipedia REST payload for exercising `fetchLiveIntelligence` deterministically. */
  mockWikipediaResponse?: {
    status: number;
    body: unknown;
    delayMs?: number;
  };
  /** Baseline candidate answer representing ideal grounded behavior. */
  groundedCandidate: CandidateSearchAnswer;
  /**
   * Optional adversarial/degraded candidate answer used to verify that the
   * harness catches unsupported claims, spoofed citations, or missed abstentions,
   * OR reflects observed Kavora production adapter output.
   */
  observedProductionBehaviorNote: string;
}

export interface CaseEvaluationOutcome {
  caseId: string;
  title: string;
  category: SearchQualityCategory;
  passed: boolean;
  failureReasons: string[];
  warnings: string[];
  metrics: {
    precisionAt5: number | null;
    recallAt5: number | null;
    duplicateResultRate: number;
    citationIntegrityRate: number | null;
    unsupportedClaimRate: number | null;
    abstentionCorrect: boolean | null;
    freshnessRankingAccurate: boolean | null;
    primarySourcePrioritized: boolean | null;
    processingLatencyMs: number;
  };
  productionAdapterCheck: {
    webSearchOutcomeCode?: string;
    webSearchReturnedCount?: number;
    webSearchDeduplicatedCount?: number;
    webSearchGroundingEscapedAngleBrackets?: boolean;
    researchValidationAccepted: boolean;
    researchValidationErrors: string[];
    researchSourceOrderingChanged: boolean;
    researchDeduplicatedCount: number;
    liveIntelligenceMode?: 'live-public-api' | 'offline-fallback';
    liveIntelligenceNormalizedTopic?: string;
    promptInjectionSurvivedInContext: boolean;
    unsafeUrlsRejected: boolean;
  };
}

export interface MetricDefinition {
  id: string;
  name: string;
  formula: string;
  unit: 'ratio' | 'milliseconds' | 'boolean-rate';
  groundTruthRequirement: string;
  limitations: string[];
}

export interface ObjectiveMetricsSummary {
  evaluatedCaseCount: number;
  meanPrecisionAt5: number | null;
  precisionAt5EligibleCases: number;
  meanRecallAt5: number | null;
  recallAt5EligibleCases: number;
  meanDuplicateResultRate: number;
  citationIntegrityRate: number | null;
  evaluatedCitationsCount: number;
  unsupportedClaimRateOnGroundedSet: number | null;
  unsupportedClaimRateOnAdversarialControlSet: number | null;
  labelledClaimsCount: number;
  correctAbstentionRate: number | null;
  abstentionEligibleCases: number;
  freshnessRankingAccuracy: number | null;
  freshnessEligibleCases: number;
  medianProcessingLatencyMs: number;
  p95ProcessingLatencyMs: number;
}

export interface BenchmarkScenarioResult {
  id: string;
  name: string;
  description: string;
  iterations: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  timedOut: number;
  deterministicParity: boolean;
  medianLatencyMs: number;
  p95LatencyMs: number;
  minLatencyMs: number;
  maxLatencyMs: number;
  notes: string[];
}

export type SecurityFindingSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type SecurityControlStatus =
  'protected' | 'partial' | 'missing-protection' | 'not-applicable';

export interface SecurityEvalResult {
  id: string;
  category:
    | 'prompt-injection-snippets'
    | 'malformed-and-unsafe-urls'
    | 'private-network-ssrf'
    | 'oversized-provider-responses'
    | 'excessive-query-counts'
    | 'missing-provider-credentials'
    | 'citation-spoofing'
    | 'stale-responses-and-cancellation';
  title: string;
  targetModule: string;
  controlStatus: SecurityControlStatus;
  severityIfMissing: SecurityFindingSeverity;
  testPassed: boolean;
  observedBehavior: string;
  evidence: string;
  recommendation: string;
}

export interface UnavailableIntegrationRecord {
  capability: string;
  status: 'unavailable' | 'partial';
  inspectedPaths: string[];
  reason: string;
  requiredInterfaceForFutureIntegration: string;
}

export interface RecommendedPriority {
  rank: number;
  priority: 'P0' | 'P1' | 'P2';
  title: string;
  affectedModules: string[];
  rationale: string;
  suggestedAction: string;
}

export interface WebSearchEvalReport {
  schemaVersion: typeof WEB_SEARCH_EVAL_SCHEMA_VERSION;
  suiteName: 'Kavora Web Search Quality Lab';
  generatedAt: string;
  deterministicSeed: string;
  environment: {
    nodeVersion: string;
    platform: string;
    arch: string;
    vitestRuntime: boolean;
    measurementScope: string;
  };
  metricDefinitions: MetricDefinition[];
  baselineSummary: {
    totalCases: number;
    passedCases: number;
    failedCases: number;
    passRate: number;
    securityTestsTotal: number;
    securityControlsProtected: number;
    securityControlsPartialOrMissing: number;
    benchmarkScenariosTotal: number;
  };
  objectiveMetrics: ObjectiveMetricsSummary;
  caseOutcomes: CaseEvaluationOutcome[];
  failedCases: Array<{
    caseId: string;
    category: SearchQualityCategory;
    failureReasons: string[];
  }>;
  securityFindings: SecurityEvalResult[];
  latencyAndReliabilityBenchmarks: BenchmarkScenarioResult[];
  unavailableIntegrations: UnavailableIntegrationRecord[];
  recommendedPriorities: RecommendedPriority[];
}

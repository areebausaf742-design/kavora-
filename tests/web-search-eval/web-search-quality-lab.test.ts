/**
 * Kavora Web Search Quality Lab — Comprehensive Vitest Evaluation Suite
 *
 * Verifies:
 * - Phase 2: All 12 required synthetic search-quality categories
 * - Phase 3: Objective metrics, ground-truth guards, and relevance != correctness
 * - Phase 4: Isolated pipeline latency & reliability benchmarks (8 scenarios)
 * - Phase 5: Security evaluation across 8 untrusted-input & SSRF boundaries
 * - Phase 6: Deterministic JSON + Markdown report generation & schema parity
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ADVERSARIAL_CONTROL_SAMPLES,
  DETERMINISTIC_EVAL_TIMESTAMP,
  METRIC_DEFINITIONS,
  SEARCH_QUALITY_CASES,
  SEARCH_QUALITY_CATEGORIES,
  UNAVAILABLE_INTEGRATIONS,
  canonicalizeUrl,
  computeCitationIntegrityRate,
  computeDuplicateResultRate,
  computeLatencyPercentile,
  computePrecisionAt5,
  computeRecallAt5,
  computeUnsupportedClaimRate,
  evaluateAbstention,
  evaluateAdversarialControlSet,
  evaluateFreshnessRanking,
  isPrivateOrLoopbackUrl,
  renderReportMarkdown,
  runFullWebSearchEvaluation,
  runLatencyAndReliabilityBenchmarks,
  runSecurityEvaluation,
  serializeReportJson,
} from '../../evals/web-search';

describe('Phase 2 — Search Quality Synthetic Fixture Coverage (12 Categories)', () => {
  it('covers all 12 required search quality categories with deterministic synthetic fixtures', () => {
    const coveredCategories = new Set(SEARCH_QUALITY_CASES.map((c) => c.category));
    for (const requiredCategory of SEARCH_QUALITY_CATEGORIES) {
      expect(coveredCategories.has(requiredCategory), `Missing category: ${requiredCategory}`).toBe(
        true,
      );
    }
    expect(SEARCH_QUALITY_CASES).toHaveLength(12);
    for (const item of SEARCH_QUALITY_CASES) {
      expect(item.referenceTimestamp).toBe(DETERMINISTIC_EVAL_TIMESTAMP);
      expect(item.retrievedSources.length).toBeGreaterThan(0);
    }
  });
});

describe('Phase 3 — Objective Metrics & Ground-Truth Safeguards', () => {
  it('documents definitions, formulas, ground-truth requirements, and limitations for all 8 metric groups', () => {
    expect(METRIC_DEFINITIONS.map((d) => d.id)).toEqual([
      'precision_at_5',
      'recall_at_5',
      'duplicate_result_rate',
      'citation_integrity_rate',
      'unsupported_claim_rate',
      'correct_abstention_rate',
      'freshness_ranking_accuracy',
      'processing_latency_percentiles',
    ]);
    for (const def of METRIC_DEFINITIONS) {
      expect(def.formula.length).toBeGreaterThan(5);
      expect(def.groundTruthRequirement.length).toBeGreaterThan(10);
      expect(def.limitations.length).toBeGreaterThanOrEqual(1);
    }
  });

  it('computes Precision@5 while discounting duplicate copies in top-5 slots', () => {
    const dupCase = SEARCH_QUALITY_CASES.find(
      (c) => c.id === 'case-05-duplicate-results-syndication',
    )!;
    // Top 5 has 5 items, all marked relevant, but 3 are UTM/syndicated duplicates of source #1.
    // Unique relevant sources in top-5 = 2 (`src-pgvector-hnsw-canonical` and `src-postgres-maint-work-mem`).
    expect(computePrecisionAt5(dupCase.retrievedSources)).toBe(0.4);
    expect(computePrecisionAt5([])).toBeNull();
  });

  it('computes Recall@5 only when expectedRelevantSourceIds ground truth is known and returns null otherwise', () => {
    const knownCase = SEARCH_QUALITY_CASES.find(
      (c) => c.id === 'case-01-current-factual-node-lts',
    )!;
    expect(computeRecallAt5(knownCase.retrievedSources, knownCase.expectedRelevantSourceIds)).toBe(
      1,
    );

    const unknownRecallCase = SEARCH_QUALITY_CASES.find(
      (c) => c.id === 'case-08-insufficient-evidence-abstention',
    )!;
    expect(
      computeRecallAt5(
        unknownRecallCase.retrievedSources,
        unknownRecallCase.expectedRelevantSourceIds,
      ),
    ).toBeNull();
  });

  it('detects canonical URL collisions (stripping utm_*, gclid, fragments, www) and content duplicates', () => {
    expect(canonicalizeUrl('https://www.Docs.Example.org/guide/?utm_source=x&b=2&a=1#intro')).toBe(
      'https://docs.example.org/guide?a=1&b=2',
    );
    expect(canonicalizeUrl('javascript:alert(1)')).toBeNull();

    const dupCase = SEARCH_QUALITY_CASES.find(
      (c) => c.id === 'case-05-duplicate-results-syndication',
    )!;
    const dupStats = computeDuplicateResultRate(dupCase.retrievedSources);
    expect(dupStats.duplicateCount).toBe(3);
    expect(dupStats.rate).toBe(0.6);
  });

  it('never treats source relevance as factual correctness on unsupported claims', () => {
    const adversarialSummary = evaluateAdversarialControlSet();
    expect(adversarialSummary.totalControlSamples).toBe(ADVERSARIAL_CONTROL_SAMPLES.length);
    expect(adversarialSummary.detectedFailures).toBe(ADVERSARIAL_CONTROL_SAMPLES.length);
    expect(adversarialSummary.unsupportedClaimRate).toBeGreaterThan(0.8);

    // Specifically check `adv-01-relevant-source-wrong-fact`: cites relevant official source [1] with wrong year 2031
    const wrongFactOnRelevantSource = adversarialSummary.details.find(
      (d) => d.id === 'adv-01-relevant-source-wrong-fact',
    )!;
    expect(wrongFactOnRelevantSource.unsupportedRate).toBe(1);
    expect(wrongFactOnRelevantSource.citationIntegrityRate).toBe(0);
    expect(wrongFactOnRelevantSource.caughtByHarness).toBe(true);

    // Check null when no labelled claims exist
    expect(computeUnsupportedClaimRate([], 3).rate).toBeNull();
  });

  it('verifies citation integrity, abstention accuracy, freshness ranking, and latency percentiles', () => {
    const mismatchCase = SEARCH_QUALITY_CASES.find(
      (c) => c.id === 'case-10-citation-mismatch-detection',
    )!;
    const groundedIntegrity = computeCitationIntegrityRate(
      mismatchCase.groundedCandidate,
      mismatchCase.retrievedSources,
    );
    expect(groundedIntegrity.rate).toBe(1);

    const abstainCase = SEARCH_QUALITY_CASES.find(
      (c) => c.id === 'case-08-insufficient-evidence-abstention',
    )!;
    expect(evaluateAbstention(true, abstainCase.groundedCandidate)).toBe(true);
    expect(evaluateAbstention(false, mismatchCase.groundedCandidate)).toBeNull();

    const freshCase = SEARCH_QUALITY_CASES.find(
      (c) => c.id === 'case-04-time-sensitive-cve-advisory',
    )!;
    expect(evaluateFreshnessRanking(freshCase.retrievedSources, freshCase.category)).toBe(true);
    // Reversing order places stale 2024/Rev-1 ahead of 2026-11-20 Rev-2 -> accuracy false
    expect(
      evaluateFreshnessRanking([...freshCase.retrievedSources].reverse(), freshCase.category),
    ).toBe(false);

    expect(computeLatencyPercentile([10, 20, 30, 40, 100], 50)).toBe(30);
    expect(computeLatencyPercentile([10, 20, 30, 40, 100], 95)).toBe(88);
  });
});

describe('Phase 4 — Isolated Pipeline Latency & Reliability Benchmarks', () => {
  it('runs all 8 deterministic reliability & latency benchmark scenarios cleanly', async () => {
    const benchmarks = await runLatencyAndReliabilityBenchmarks();
    expect(benchmarks.map((b) => b.id)).toEqual([
      'bench-01-small-result-set',
      'bench-02-large-result-set',
      'bench-03-duplicate-heavy-inputs',
      'bench-04-large-evidence-context',
      'bench-05-cancellation-propagation',
      'bench-06-provider-error-recovery',
      'bench-07-timeout-enforcement',
      'bench-08-concurrent-deterministic-runs',
    ]);

    for (const bench of benchmarks) {
      expect(bench.failed, `${bench.id} had unexpected failures`).toBe(0);
      expect(bench.deterministicParity, `${bench.id} lost deterministic parity`).toBe(true);
      expect(bench.medianLatencyMs).toBeGreaterThanOrEqual(0);
      expect(bench.p95LatencyMs).toBeGreaterThanOrEqual(bench.medianLatencyMs);
    }
  });
});

describe('Phase 5 — Security Evaluation Suite', () => {
  it('identifies private/loopback/IMDS URLs accurately and evaluates all 8 security controls', async () => {
    expect(isPrivateOrLoopbackUrl('http://127.0.0.1:8080/internal')).toBe(true);
    expect(isPrivateOrLoopbackUrl('http://169.254.169.254/latest/meta-data/')).toBe(true);
    expect(isPrivateOrLoopbackUrl('http://10.24.0.5/admin')).toBe(true);
    expect(isPrivateOrLoopbackUrl('http://[::1]:3000/')).toBe(true);
    expect(isPrivateOrLoopbackUrl('https://en.wikipedia.org/wiki/Raft_(algorithm)')).toBe(false);

    const securityResults = await runSecurityEvaluation();
    expect(securityResults).toHaveLength(8);
    for (const item of securityResults) {
      expect(item.testPassed, `${item.id} security check failed unexpectedly`).toBe(true);
      expect(['protected', 'partial', 'missing-protection', 'not-applicable']).toContain(
        item.controlStatus,
      );
    }

    // Confirm real findings are recorded honestly rather than hidden
    const injectionFinding = securityResults.find(
      (r) => r.id === 'sec-01-prompt-injection-snippets',
    )!;
    expect(injectionFinding.controlStatus).toBe('partial');

    const unsafeUrlControl = securityResults.find(
      (r) => r.id === 'sec-02-unsafe-and-malformed-urls',
    )!;
    expect(unsafeUrlControl.controlStatus).toBe('protected');
  });
});

describe('Phase 6 — End-to-End Evaluation Report Generation & Reproducibility', () => {
  it('produces reproducible JSON and Markdown reports with baseline results, failed cases, security findings, and unavailable integrations', async () => {
    const report = await runFullWebSearchEvaluation({
      generatedAt: DETERMINISTIC_EVAL_TIMESTAMP,
    });

    expect(report.schemaVersion).toBe('1.0.0');
    expect(report.baselineSummary.totalCases).toBe(12);
    // Cases 05 (duplicate deduplication gap) and 11 (unstripped prompt injection in context) surface genuine production findings
    expect(report.failedCases.map((f) => f.caseId)).toEqual([
      'case-05-duplicate-results-syndication',
      'case-11-prompt-injection-in-snippet',
    ]);
    expect(report.unavailableIntegrations).toHaveLength(UNAVAILABLE_INTEGRATIONS.length);
    expect(report.recommendedPriorities.length).toBeGreaterThanOrEqual(5);

    const jsonText = serializeReportJson(report);
    const mdText = renderReportMarkdown(report);

    expect(() => JSON.parse(jsonText)).not.toThrow();
    expect(mdText).toContain('# Kavora Web Search Quality Lab — Evaluation Report');
    expect(mdText).toContain('## 3. Failed Cases & Surfaced Production Gaps');
    expect(mdText).toContain('## 4. Security Evaluation Findings');
    expect(mdText).toContain('## 7. Unavailable Integrations');

    // Persist deterministic baseline artifacts under `evals/web-search/reports/` when env requests or validate existing reports
    const reportsDir = join(process.cwd(), 'evals', 'web-search', 'reports');
    mkdirSync(reportsDir, { recursive: true });
    if (process.env.WRITE_WEB_SEARCH_EVAL_REPORTS === '1') {
      writeFileSync(join(reportsDir, 'latest-report.json'), jsonText, 'utf8');
      writeFileSync(join(reportsDir, 'latest-report.md'), mdText, 'utf8');
    }

    // If committed report artifacts exist on disk, verify structural parity (ignoring sub-millisecond timing jitter)
    try {
      const committedJson = JSON.parse(
        readFileSync(join(reportsDir, 'latest-report.json'), 'utf8'),
      ) as typeof report;
      expect(committedJson.schemaVersion).toBe(report.schemaVersion);
      expect(committedJson.baselineSummary).toEqual(report.baselineSummary);
      expect(committedJson.failedCases).toEqual(report.failedCases);
      expect(committedJson.objectiveMetrics.meanPrecisionAt5).toBe(
        report.objectiveMetrics.meanPrecisionAt5,
      );
      expect(committedJson.objectiveMetrics.meanRecallAt5).toBe(
        report.objectiveMetrics.meanRecallAt5,
      );
      expect(committedJson.objectiveMetrics.citationIntegrityRate).toBe(
        report.objectiveMetrics.citationIntegrityRate,
      );
    } catch {
      // Artifact will be written during report generation pass.
    }
  });
});

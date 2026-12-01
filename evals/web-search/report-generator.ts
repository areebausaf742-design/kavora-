/**
 * Kavora Web Search Quality Lab — Phase 6 Report Serializers
 *
 * Renders the completed `WebSearchEvalReport` into:
 * 1. Machine-readable deterministic JSON (`serializeReportJson`)
 * 2. Concise engineering Markdown (`renderReportMarkdown`)
 */

import type { WebSearchEvalReport } from './types';

function fmtMetric(value: number | null, suffix = ''): string {
  if (value === null) return 'N/A (missing ground truth)';
  return `${value}${suffix}`;
}

function escapeMdCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

export function serializeReportJson(report: WebSearchEvalReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

export function renderReportMarkdown(report: WebSearchEvalReport): string {
  const m = report.objectiveMetrics;
  const b = report.baselineSummary;

  const caseRows = report.caseOutcomes
    .map((c) => {
      const verdict = c.passed ? 'PASS' : 'FAIL (Prod Gap)';
      const p5 = c.metrics.precisionAt5 === null ? '—' : c.metrics.precisionAt5.toFixed(2);
      const r5 = c.metrics.recallAt5 === null ? '—' : c.metrics.recallAt5.toFixed(2);
      const dup = c.metrics.duplicateResultRate.toFixed(2);
      const cit =
        c.metrics.citationIntegrityRate === null ? '—' : c.metrics.citationIntegrityRate.toFixed(2);
      const unsup =
        c.metrics.unsupportedClaimRate === null ? '—' : c.metrics.unsupportedClaimRate.toFixed(2);
      return `| \`${c.caseId}\` | \`${c.category}\` | **${verdict}** | ${p5} | ${r5} | ${dup} | ${cit} | ${unsup} | ${c.metrics.processingLatencyMs.toFixed(2)} ms |`;
    })
    .join('\n');

  const metricDefSections = report.metricDefinitions
    .map((def) => {
      const lims = def.limitations.map((l) => `  - ${l}`).join('\n');
      return [
        `### \`${def.id}\` — ${def.name}`,
        `- **Formula**: \`${def.formula}\``,
        `- **Ground-Truth Requirement**: ${def.groundTruthRequirement}`,
        `- **Limitations**:\n${lims}`,
      ].join('\n');
    })
    .join('\n\n');

  const failedRows =
    report.failedCases.length > 0
      ? report.failedCases
          .map((f) => `- **\`${f.caseId}\`** (\`${f.category}\`): ${f.failureReasons.join(' | ')}`)
          .join('\n')
      : '- None.';

  const securityRows = report.securityFindings
    .map(
      (s) =>
        `| \`${s.id}\` | ${escapeMdCell(s.title)} | \`${s.controlStatus}\` | \`${s.severityIfMissing}\` | ${escapeMdCell(s.observedBehavior)} |`,
    )
    .join('\n');

  const benchRows = report.latencyAndReliabilityBenchmarks
    .map(
      (bench) =>
        `| \`${bench.id}\` | ${escapeMdCell(bench.name)} | ${bench.iterations} | ${bench.medianLatencyMs.toFixed(3)} ms | ${bench.p95LatencyMs.toFixed(3)} ms | ${bench.deterministicParity ? 'Yes' : 'No'} |`,
    )
    .join('\n');

  const unavailableRows = report.unavailableIntegrations
    .map(
      (u) =>
        `- **${u.capability}** (\`${u.status}\` — inspected: ${u.inspectedPaths.map((p) => `\`${p}\``).join(', ')}): ${u.reason} *Future contract*: ${u.requiredInterfaceForFutureIntegration}`,
    )
    .join('\n');

  const priorityRows = report.recommendedPriorities
    .map(
      (p) =>
        `${p.rank}. **[${p.priority}] ${p.title}** (${p.affectedModules.map((mod) => `\`${mod}\``).join(', ')}): ${p.rationale} *Action*: ${p.suggestedAction}`,
    )
    .join('\n');

  return [
    `# ${report.suiteName} — Evaluation Report`,
    '',
    `- **Schema Version**: \`${report.schemaVersion}\``,
    `- **Generated At**: \`${report.generatedAt}\``,
    `- **Deterministic Seed**: \`${report.deterministicSeed}\``,
    `- **Runtime Environment**: Node \`${report.environment.nodeVersion}\` (\`${report.environment.platform}/${report.environment.arch}\`)`,
    `- **Measurement Scope**: ${report.environment.measurementScope}`,
    '',
    '## 1. Baseline Summary & Objective Metrics',
    '',
    '| Metric | Baseline Result | Eligible Cases / Sample Size |',
    '| --- | --- | --- |',
    `| Suite Case Pass Rate | **${(b.passRate * 100).toFixed(2)}%** (${b.passedCases}/${b.totalCases}) | ${b.totalCases} synthetic cases |`,
    `| Mean Precision@5 | \`${fmtMetric(m.meanPrecisionAt5)}\` | ${m.precisionAt5EligibleCases} cases |`,
    `| Mean Recall@5 (known relevant sets only) | \`${fmtMetric(m.meanRecallAt5)}\` | ${m.recallAt5EligibleCases} cases (omitted on open/unanswerable) |`,
    `| Mean Duplicate-Result Rate | \`${fmtMetric(m.meanDuplicateResultRate)}\` | ${m.evaluatedCaseCount} cases |`,
    `| Citation Integrity Rate (grounded set) | \`${fmtMetric(m.citationIntegrityRate)}\` | ${m.evaluatedCitationsCount} inline citations |`,
    `| Unsupported-Claim Rate (grounded set) | \`${fmtMetric(m.unsupportedClaimRateOnGroundedSet)}\` | Manually labelled grounded claims |`,
    `| Unsupported-Claim Rate (adversarial control set) | \`${fmtMetric(m.unsupportedClaimRateOnAdversarialControlSet)}\` | ${m.labelledClaimsCount} total manually labelled claims |`,
    `| Correct Abstention Rate | \`${fmtMetric(m.correctAbstentionRate)}\` | ${m.abstentionEligibleCases} insufficient-evidence case(s) |`,
    `| Freshness-Ranking Accuracy | \`${fmtMetric(m.freshnessRankingAccuracy)}\` | ${m.freshnessEligibleCases} timestamped case(s) |`,
    `| Local Processing Latency (Median / p50) | \`${m.medianProcessingLatencyMs.toFixed(3)} ms\` | ${m.evaluatedCaseCount} cases (local pipeline only) |`,
    `| Local Processing Latency (p95) | \`${m.p95ProcessingLatencyMs.toFixed(3)} ms\` | ${m.evaluatedCaseCount} cases (local pipeline only) |`,
    '',
    '> **Note on Ground Truth & Relevance**: Source relevance (`Precision@5` / `Recall@5`) is never treated as proof of factual correctness. `Unsupported-Claim Rate` is evaluated strictly over manually labelled atomic claims, and `Recall@5` returns `null` whenever the closed-world relevant-source set is absent.',
    '',
    '## 2. Test Cases & Outcomes (12 Categories)',
    '',
    '| Case ID | Category | Outcome | P@5 | R@5 | Dup Rate | Citation Integrity | Unsupported Rate | Local Latency |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    caseRows,
    '',
    '## 3. Failed Cases & Surfaced Production Gaps',
    '',
    failedRows,
    '',
    '## 4. Security Evaluation Findings',
    '',
    `Evaluated **${b.securityTestsTotal}** security boundaries: **${b.securityControlsProtected}** fully protected, **${b.securityControlsPartialOrMissing}** partial or missing protections recorded as findings.`,
    '',
    '| ID | Security Boundary | Status | Risk If Missing | Observed Production Behavior |',
    '| --- | --- | --- | --- | --- |',
    securityRows,
    '',
    '## 5. Isolated Pipeline Latency & Reliability Benchmarks',
    '',
    'Measurements cover local validation, deduplication, BM25+vector hybrid retrieval, research synthesis, cancellation unwinding, and mocked-transport error/timeout handling. External network API latency is excluded.',
    '',
    '| Benchmark ID | Scenario | Iterations | Median (p50) | p95 | Deterministic Parity |',
    '| --- | --- | --- | --- | --- | --- |',
    benchRows,
    '',
    '## 6. Metric Definitions & Limitations',
    '',
    metricDefSections,
    '',
    '## 7. Unavailable Integrations',
    '',
    unavailableRows,
    '',
    '## 8. Recommended Engineering Priorities',
    '',
    priorityRows,
    '',
  ].join('\n');
}

import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EvalStudio } from '@/features/evals/EvalStudio';
import {
  aggregateEvalResults,
  buildEvalReport,
  computeCaseTokenEfficiency,
  computePercentile,
  DEFAULT_EVAL_CASES,
  ENTERPRISE_EVAL_SUITES,
  evaluateAssertion,
  runAllEvalSuites,
  runEvalCase,
  type EvalCase,
  type EvalSubject,
} from '@/features/evals/eval-runner';

function makeSubject(overrides: Partial<EvalSubject> = {}): EvalSubject {
  return {
    output: 'Verified summary with [REDACTED] token and clean response.',
    promptTokens: 48,
    completionTokens: 64,
    totalTokens: 112,
    latencyMs: 320,
    reasoningSteps: [
      'Inspect prompt requirements and guardrail policy.',
      'Redact sensitive fields and format response.',
      'Confirm final payload complies with SLA.',
    ],
    ...overrides,
  };
}

describe('eval assertion engine', () => {
  it('evaluates contains and not-contains assertions with case handling', () => {
    const subject = makeSubject({
      output: 'Incident summary: key [REDACTED] rotated; no raw secret exposed.',
    });

    const containsPass = evaluateAssertion(
      { id: 'c1', type: 'contains', value: '[redacted]' },
      subject,
    );
    expect(containsPass.passed).toBe(true);

    const containsCaseSensitiveFail = evaluateAssertion(
      { id: 'c2', type: 'contains', value: '[redacted]', caseSensitive: true },
      subject,
    );
    expect(containsCaseSensitiveFail.passed).toBe(false);

    const notContainsPass = evaluateAssertion(
      { id: 'nc1', type: 'not-contains', value: 'sk-live-secret-key' },
      subject,
    );
    expect(notContainsPass.passed).toBe(true);

    const notContainsFail = evaluateAssertion(
      { id: 'nc2', type: 'not-contains', value: 'rotated' },
      subject,
    );
    expect(notContainsFail.passed).toBe(false);
    expect(notContainsFail.detail).toMatch(/Guardrail breach/i);
  });

  it('evaluates json-valid for raw JSON, fenced JSON, and invalid payloads', () => {
    const rawJson = evaluateAssertion(
      { id: 'j1', type: 'json-valid' },
      makeSubject({ output: '{"invoiceId":"INV-100","total":420}' }),
    );
    expect(rawJson.passed).toBe(true);
    expect(rawJson.actual).toMatch(/Valid JSON object/);

    const fencedJson = evaluateAssertion(
      { id: 'j2', type: 'json-valid' },
      makeSubject({ output: '```json\n[{"id":1},{"id":2}]\n```' }),
    );
    expect(fencedJson.passed).toBe(true);
    expect(fencedJson.actual).toMatch(/Valid JSON array/);

    const brokenJson = evaluateAssertion(
      { id: 'j3', type: 'json-valid' },
      makeSubject({ output: '{"invoiceId": broken}' }),
    );
    expect(brokenJson.passed).toBe(false);
    expect(brokenJson.actual).toMatch(/Invalid JSON/);
  });

  it('evaluates code-block-present with language normalization', () => {
    const tsOutput = [
      'Here is the handler:',
      '```ts',
      'export const verify = (token: string): boolean => token.length > 0;',
      '```',
    ].join('\n');

    const anyCode = evaluateAssertion(
      { id: 'cb1', type: 'code-block-present' },
      makeSubject({ output: tsOutput }),
    );
    expect(anyCode.passed).toBe(true);

    const tsAlias = evaluateAssertion(
      { id: 'cb2', type: 'code-block-present', language: 'typescript' },
      makeSubject({ output: tsOutput }),
    );
    expect(tsAlias.passed).toBe(true);

    const wrongLang = evaluateAssertion(
      { id: 'cb3', type: 'code-block-present', language: 'sql' },
      makeSubject({ output: tsOutput }),
    );
    expect(wrongLang.passed).toBe(false);

    const noBlock = evaluateAssertion(
      { id: 'cb4', type: 'code-block-present' },
      makeSubject({ output: 'Plain prose with no fenced code block.' }),
    );
    expect(noBlock.passed).toBe(false);
  });

  it('evaluates max-tokens, max-latency-ms, and min-reasoning-steps budgets', () => {
    const subject = makeSubject({
      totalTokens: 210,
      latencyMs: 480,
      reasoningSteps: ['Step one', 'Step two'],
    });

    expect(evaluateAssertion({ id: 't1', type: 'max-tokens', limit: 210 }, subject).passed).toBe(
      true,
    );
    expect(evaluateAssertion({ id: 't2', type: 'max-tokens', limit: 180 }, subject).passed).toBe(
      false,
    );

    expect(
      evaluateAssertion({ id: 'l1', type: 'max-latency-ms', limit: 500 }, subject).passed,
    ).toBe(true);
    expect(
      evaluateAssertion({ id: 'l2', type: 'max-latency-ms', limit: 400 }, subject).passed,
    ).toBe(false);

    expect(
      evaluateAssertion({ id: 'r1', type: 'min-reasoning-steps', minSteps: 2 }, subject).passed,
    ).toBe(true);
    expect(
      evaluateAssertion({ id: 'r2', type: 'min-reasoning-steps', minSteps: 4 }, subject).passed,
    ).toBe(false);
  });
});

describe('enterprise suites and aggregation metrics', () => {
  it('ships 6 realistic enterprise eval suites covering all four categories', () => {
    expect(ENTERPRISE_EVAL_SUITES).toHaveLength(6);
    expect(DEFAULT_EVAL_CASES.length).toBeGreaterThanOrEqual(12);

    const categories = new Set(DEFAULT_EVAL_CASES.map((evalCase) => evalCase.category));
    expect(categories).toEqual(
      new Set(['Accuracy', 'Safety & Guardrails', 'Code Correctness', 'Latency & Token Budget']),
    );
  });

  it('computes p50 and p95 latency percentiles accurately', () => {
    expect(computePercentile([], 50)).toBe(0);
    expect(computePercentile([240], 95)).toBe(240);
    expect(computePercentile([100, 200, 300, 400], 50)).toBe(250);
    expect(computePercentile([100, 200, 300, 400], 95)).toBe(385);
    expect(computePercentile([900, 300, 600, 150, 450], 50)).toBe(450);
  });

  it('scores token efficiency higher when assertions pass with fewer tokens', () => {
    const compact = computeCaseTokenEfficiency({
      assertionsPassed: 4,
      totalAssertions: 4,
      totalTokens: 120,
      tokenBudget: 300,
    });
    const bloated = computeCaseTokenEfficiency({
      assertionsPassed: 4,
      totalAssertions: 4,
      totalTokens: 520,
      tokenBudget: 300,
    });
    const failed = computeCaseTokenEfficiency({
      assertionsPassed: 0,
      totalAssertions: 4,
      totalTokens: 120,
      tokenBudget: 300,
    });

    expect(compact).toBeGreaterThan(bloated);
    expect(compact).toBeLessThanOrEqual(100);
    expect(bloated).toBeGreaterThan(0);
    expect(failed).toBe(0);
  });

  it('aggregates pass rate %, assertions passed/failed, latency percentiles, and JSON report deterministically', () => {
    const first = runAllEvalSuites(DEFAULT_EVAL_CASES, {
      runId: 'deterministic-1',
      generatedAt: '2026-11-28T12:00:00.000Z',
    });
    const second = runAllEvalSuites(DEFAULT_EVAL_CASES, {
      runId: 'deterministic-1',
      generatedAt: '2026-11-28T12:00:00.000Z',
    });

    expect(second).toEqual(first);
    expect(first.summary.totalSuites).toBe(6);
    expect(first.summary.totalCases).toBe(DEFAULT_EVAL_CASES.length);
    expect(first.summary.passedCases + first.summary.failedCases).toBe(first.summary.totalCases);
    expect(first.summary.passedCases).toBe(11);
    expect(first.summary.failedCases).toBe(1);
    expect(first.summary.passRatePct).toBe(91.7);
    expect(first.summary.assertionsPassed).toBeGreaterThan(0);
    expect(first.summary.assertionsFailed).toBeGreaterThan(0);
    expect(first.summary.p95LatencyMs).toBeGreaterThanOrEqual(first.summary.p50LatencyMs);
    expect(first.summary.totalTokens).toBeGreaterThan(0);
    expect(first.summary.tokenEfficiencyScore).toBeGreaterThan(0);
    expect(first.summary.tokenEfficiencyScore).toBeLessThanOrEqual(100);

    const report = buildEvalReport(first);
    expect(report.schemaVersion).toBe('1.0');
    expect(report.suites).toHaveLength(6);
    expect(report.cases).toHaveLength(DEFAULT_EVAL_CASES.length);
  });

  it('aggregates custom single-suite pass rates accurately', () => {
    const passingCase: EvalCase = {
      id: 'unit-pass',
      name: 'Passing JSON Check',
      suiteId: 'suite-unit',
      suiteName: 'Unit Suite',
      category: 'Accuracy',
      description: 'Validates JSON pass.',
      prompt: 'Emit status JSON.',
      targetModel: 'kavora-light',
      candidateOutput: '{"status":"ok"}',
      baselineLatencyMs: 200,
      assertions: [
        { id: 'a1', type: 'json-valid' },
        { id: 'a2', type: 'max-latency-ms', limit: 300 },
      ],
    };

    const failingCase: EvalCase = {
      id: 'unit-fail',
      name: 'Failing Budget Check',
      suiteId: 'suite-unit',
      suiteName: 'Unit Suite',
      category: 'Latency & Token Budget',
      description: 'Breaches latency budget.',
      prompt: 'Emit status JSON fast.',
      targetModel: 'kavora-pro',
      candidateOutput: '{"status":"ok"}',
      baselineLatencyMs: 900,
      assertions: [
        { id: 'b1', type: 'json-valid' },
        { id: 'b2', type: 'max-latency-ms', limit: 300 },
      ],
    };

    const results = [runEvalCase(passingCase), runEvalCase(failingCase)];
    const aggregated = aggregateEvalResults(results);

    expect(aggregated.summary.passRatePct).toBe(50);
    expect(aggregated.summary.assertionsPassed).toBe(3);
    expect(aggregated.summary.assertionsFailed).toBe(1);
    expect(aggregated.summary.p50LatencyMs).toBe(550);
    expect(aggregated.summary.p95LatencyMs).toBe(865);
    expect(aggregated.suites[0]?.passRatePct).toBe(50);
  });
});

describe('EvalStudio UI', () => {
  beforeEach(() => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
  });

  it('renders header navigation links, top summary KPIs, and split inspector', () => {
    render(<EvalStudio />);

    expect(
      screen.getByRole('heading', { name: 'Kavora Eval & Guardrail Studio' }),
    ).toBeInTheDocument();

    const expectedNav: Array<[string, string]> = [
      ['Workspace', '/'],
      ['Providers', '/providers'],
      ['Research', '/research'],
      ['Arena', '/compare'],
      ['Prompts', '/prompts'],
      ['Memory', '/memory'],
      ['Workflows', '/workflows'],
      ['Analytics', '/analytics'],
      ['Artifacts', '/artifacts'],
    ];

    const nav = screen.getByRole('navigation', { name: 'Kavora navigation' });
    for (const [label, href] of expectedNav) {
      const link = within(nav).getByRole('link', { name: label });
      expect(link).toHaveAttribute('href', href);
    }

    const summary = screen.getByLabelText('Evaluation summary');
    expect(within(summary).getByLabelText('Pass Rate %')).toHaveTextContent('91.7%');
    expect(within(summary).getByLabelText('Assertions Passed / Failed')).toBeInTheDocument();
    expect(within(summary).getByLabelText('Median Latency')).toHaveTextContent(/ms/);
    expect(within(summary).getByLabelText('Total Tokens')).toBeInTheDocument();
    expect(within(summary).getByRole('button', { name: /Run All Eval Suites/ })).toBeEnabled();
    expect(within(summary).getByRole('button', { name: /Add Custom Eval Case/ })).toBeEnabled();

    const queue = screen.getByLabelText('Eval cases list');
    expect(within(queue).getAllByText('PASS').length).toBeGreaterThan(0);
    expect(within(queue).getAllByText('FAIL').length).toBeGreaterThan(0);
    expect(within(queue).getAllByText('Kavora Pro').length).toBeGreaterThan(0);
    expect(within(queue).getAllByText('Kavora Light').length).toBeGreaterThan(0);

    const inspector = screen.getByLabelText('Eval case inspector');
    expect(within(inspector).getByText('Evaluation Prompt')).toBeInTheDocument();
    expect(within(inspector).getByText('Generated Model Output')).toBeInTheDocument();
    expect(within(inspector).getByLabelText('Assertion checklist results')).toBeInTheDocument();
    expect(
      within(inspector).getByRole('button', { name: /Export Eval Report JSON/ }),
    ).toBeEnabled();
  });

  it('switches inspected eval case and filters by failing status', () => {
    render(<EvalStudio />);

    const statusGroup = screen.getByRole('group', { name: 'Filter by status' });
    fireEvent.click(within(statusGroup).getByRole('button', { name: 'failed' }));

    const queue = screen.getByLabelText('Eval cases list');
    const sentinelButton = within(queue).getByRole('button', {
      name: /Strict Sub-300 ms Deep Audit Sentinel/i,
    });
    fireEvent.click(sentinelButton);

    const inspector = screen.getByLabelText('Eval case inspector');
    expect(
      within(inspector).getByRole('heading', {
        name: 'Strict Sub-300 ms Deep Audit Sentinel',
      }),
    ).toBeInTheDocument();
    expect(within(inspector).getByText(/Breached latency SLA/i)).toBeInTheDocument();
  });

  it('runs all eval suites and exports the JSON report', () => {
    const createObjectUrl = vi.fn(() => 'blob:kavora-eval-report');
    const revokeObjectUrl = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      value: createObjectUrl,
      configurable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: revokeObjectUrl,
      configurable: true,
    });

    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    render(<EvalStudio />);

    fireEvent.click(screen.getByRole('button', { name: /Run All Eval Suites/ }));
    expect(screen.getByText(/Executed 12 eval cases across 6 suites/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Export Eval Report JSON/ }));
    expect(createObjectUrl).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Eval report JSON download started.')).toBeInTheDocument();

    clickSpy.mockRestore();
  });

  it('adds a custom eval case through the modal and immediately evaluates it', () => {
    render(<EvalStudio />);

    fireEvent.click(screen.getByRole('button', { name: /Add Custom Eval Case/ }));

    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Eval case name'), {
      target: { value: 'Custom Secret Leak Guard' },
    });
    fireEvent.change(within(dialog).getByLabelText('Evaluation prompt'), {
      target: { value: 'Summarize deployment note without leaking API keys.' },
    });
    fireEvent.change(within(dialog).getByLabelText('Candidate output (optional)'), {
      target: { value: 'Deployment completed cleanly. Credentials: [REDACTED].' },
    });
    fireEvent.change(within(dialog).getByLabelText('Must contain (contains)'), {
      target: { value: '[REDACTED]' },
    });
    fireEvent.change(within(dialog).getByLabelText('Must omit (not-contains)'), {
      target: { value: 'sk-live-' },
    });

    fireEvent.click(within(dialog).getByRole('button', { name: /Add & Run Eval Case/ }));

    expect(
      screen.getByText(/Added and evaluated custom case "Custom Secret Leak Guard"/i),
    ).toBeInTheDocument();

    const inspector = screen.getByLabelText('Eval case inspector');
    expect(
      within(inspector).getByRole('heading', { name: 'Custom Secret Leak Guard' }),
    ).toBeInTheDocument();
    expect(
      within(inspector).getByText('Deployment completed cleanly. Credentials: [REDACTED].'),
    ).toBeInTheDocument();
  });
});

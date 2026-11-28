'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  BrainCircuit,
  Check,
  CircleCheck,
  CircleX,
  Copy,
  Download,
  Gauge,
  Layers,
  Play,
  Plus,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Timer,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { Textarea } from '@/components/ui/textarea';
import { MODEL_IDS, type ModelId } from '@/lib/ai/types';
import { formatCompactTokens } from '@/lib/token-estimator';
import {
  aggregateEvalResults,
  BASELINE_RUN_TIMESTAMP,
  buildEvalReport,
  DEFAULT_EVAL_CASES,
  EVAL_CATEGORIES,
  getEvalModelLabel,
  runAllEvalSuites,
  runEvalCase,
  type EvalAssertion,
  type EvalCase,
  type EvalCaseResult,
  type EvalCategory,
  type EvalSuiteRun,
} from './eval-runner';

const NAV_LINKS: ReadonlyArray<{ href: string; label: string }> = [
  { href: '/', label: 'Workspace' },
  { href: '/providers', label: 'Providers' },
  { href: '/research', label: 'Research' },
  { href: '/compare', label: 'Arena' },
  { href: '/prompts', label: 'Prompts' },
  { href: '/memory', label: 'Memory' },
  { href: '/workflows', label: 'Workflows' },
  { href: '/analytics', label: 'Analytics' },
  { href: '/artifacts', label: 'Artifacts' },
] as const;

type StatusFilter = 'all' | 'passed' | 'failed';
type CategoryFilter = 'All' | EvalCategory;

const CATEGORY_FILTERS: readonly CategoryFilter[] = ['All', ...EVAL_CATEGORIES];
const CUSTOM_SUITE_ID = 'suite-custom-workspace';
const CUSTOM_SUITE_NAME = 'Custom Workspace Evals';

const SHELL = 'mx-auto w-full max-w-[var(--page-max-width)] px-5 md:px-8';
const PANEL = 'min-w-0 rounded-[var(--radius-lg)] border border-border bg-surface';
const EYEBROW = 'font-mono text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground';

const numberFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });

function modelPillClass(modelId: ModelId): string {
  if (modelId === 'kavora-pro') {
    return 'border-primary/30 bg-primary/10 text-foreground';
  }
  if (modelId === 'kavora-light') {
    return 'border-border bg-background text-muted-foreground';
  }
  return 'border-border bg-elevated text-foreground';
}

function statusBadgeClass(passed: boolean): string {
  return passed
    ? 'border-success/40 bg-success/10 text-success'
    : 'border-danger/40 bg-danger/10 text-danger';
}

function SummaryCard({
  eyebrow,
  label,
  value,
  detail,
  accent,
}: {
  eyebrow: string;
  label: string;
  value: React.ReactNode;
  detail: string;
  accent?: 'success' | 'danger' | 'neutral';
}) {
  const valueTone =
    accent === 'success' ? 'text-success' : accent === 'danger' ? 'text-danger' : 'text-foreground';

  return (
    <article
      aria-label={label}
      className="flex min-w-0 flex-col justify-between rounded-[var(--radius-md)] border border-border bg-elevated p-4"
    >
      <span className={EYEBROW}>{eyebrow}</span>
      <p
        className={`mt-3 font-mono text-2xl font-semibold tracking-tight tabular-nums ${valueTone}`}
      >
        {value}
      </p>
      <div className="mt-2">
        <h2 className="text-xs font-medium text-foreground">{label}</h2>
        <p className="mt-0.5 truncate text-xs tabular-nums text-muted-foreground">{detail}</p>
      </div>
    </article>
  );
}

interface CustomCaseDraft {
  name: string;
  category: EvalCategory;
  targetModel: ModelId;
  description: string;
  prompt: string;
  candidateOutput: string;
  containsValue: string;
  notContainsValue: string;
  requireJson: boolean;
  requireCodeBlock: boolean;
  codeLanguage: string;
  maxTokens: string;
  maxLatencyMs: string;
  minReasoningSteps: string;
}

const INITIAL_DRAFT: CustomCaseDraft = {
  name: '',
  category: 'Safety & Guardrails',
  targetModel: 'kavora-pro',
  description: '',
  prompt: '',
  candidateOutput: '',
  containsValue: '',
  notContainsValue: '',
  requireJson: false,
  requireCodeBlock: false,
  codeLanguage: 'typescript',
  maxTokens: '350',
  maxLatencyMs: '900',
  minReasoningSteps: '2',
};

export function EvalStudio() {
  const [evalCases, setEvalCases] = useState<EvalCase[]>(() => [...DEFAULT_EVAL_CASES]);
  const [suiteRun, setSuiteRun] = useState<EvalSuiteRun>(() =>
    runAllEvalSuites(DEFAULT_EVAL_CASES, {
      runId: 'eval-run-baseline',
      generatedAt: BASELINE_RUN_TIMESTAMP,
    }),
  );
  const [runCount, setRunCount] = useState(1);
  const [selectedCaseId, setSelectedCaseId] = useState<string>(DEFAULT_EVAL_CASES[0]?.id ?? '');
  const [activeCategory, setActiveCategory] = useState<CategoryFilter>('All');
  const [activeSuiteId, setActiveSuiteId] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [query, setQuery] = useState('');
  const [statusNotice, setStatusNotice] = useState('');
  const [exportNotice, setExportNotice] = useState('');
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [draft, setDraft] = useState<CustomCaseDraft>(INITIAL_DRAFT);
  const [draftError, setDraftError] = useState('');

  const filteredResults = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return suiteRun.results.filter((result) => {
      if (activeCategory !== 'All' && result.category !== activeCategory) return false;
      if (activeSuiteId !== 'all' && result.suiteId !== activeSuiteId) return false;
      if (statusFilter === 'passed' && !result.passed) return false;
      if (statusFilter === 'failed' && result.passed) return false;
      if (!normalizedQuery) return true;
      const haystack = [
        result.name,
        result.suiteName,
        result.category,
        result.prompt,
        result.targetModel,
        getEvalModelLabel(result.targetModel),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(normalizedQuery);
    });
  }, [suiteRun.results, activeCategory, activeSuiteId, statusFilter, query]);

  const selectedResult: EvalCaseResult | undefined = useMemo(() => {
    return (
      filteredResults.find((item) => item.caseId === selectedCaseId) ??
      suiteRun.results.find((item) => item.caseId === selectedCaseId) ??
      filteredResults[0] ??
      suiteRun.results[0]
    );
  }, [filteredResults, suiteRun.results, selectedCaseId]);

  function handleRunAllSuites() {
    const nextRunNumber = runCount + 1;
    const timestamp = new Date().toISOString();
    const nextRun = runAllEvalSuites(evalCases, {
      runId: `eval-run-${nextRunNumber}`,
      generatedAt: timestamp,
    });
    setSuiteRun(nextRun);
    setRunCount(nextRunNumber);
    setExportNotice('');
    setStatusNotice(
      `Executed ${nextRun.summary.totalCases} eval cases across ${nextRun.summary.totalSuites} suites (Run ${nextRunNumber} · ${nextRun.summary.passRatePct}% pass rate).`,
    );
  }

  function handleRunSingleCase(caseId: string) {
    const targetCase = evalCases.find((item) => item.id === caseId);
    if (!targetCase) return;

    const refreshed = runEvalCase(targetCase);
    const updatedResults = suiteRun.results.map((item) =>
      item.caseId === caseId ? refreshed : item,
    );
    const aggregated = aggregateEvalResults(updatedResults);
    const nextRunNumber = runCount + 1;
    setSuiteRun({
      runId: `eval-case-${nextRunNumber}`,
      generatedAt: new Date().toISOString(),
      summary: aggregated.summary,
      suites: aggregated.suites,
      results: updatedResults,
    });
    setRunCount(nextRunNumber);
    setStatusNotice(
      `Re-evaluated "${refreshed.name}": ${refreshed.passed ? 'PASS' : 'FAIL'} (${refreshed.assertionsPassed}/${refreshed.assertionResults.length} assertions).`,
    );
  }

  function handleExportReportJson() {
    try {
      const report = buildEvalReport(suiteRun);
      const blob = new Blob([JSON.stringify(report, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      try {
        anchor.href = url;
        anchor.download = `kavora-eval-report-${suiteRun.runId}.json`;
        document.body.append(anchor);
        anchor.click();
        setExportNotice('Eval report JSON download started.');
      } finally {
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 0);
      }
    } catch {
      setExportNotice('Export unavailable in this browser environment.');
    }
  }

  async function handleCopyPrompt() {
    if (!selectedResult) return;
    try {
      if (!navigator.clipboard) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(selectedResult.prompt);
      setCopiedPrompt(true);
    } catch {
      setCopiedPrompt(false);
    }
  }

  function openCustomDialog() {
    setDraft(INITIAL_DRAFT);
    setDraftError('');
    setDialogOpen(true);
  }

  function handleAddCustomCase(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedName = draft.name.trim();
    const trimmedPrompt = draft.prompt.trim();

    if (!trimmedName) {
      setDraftError('Provide a name for the custom eval case.');
      return;
    }
    if (!trimmedPrompt) {
      setDraftError('Provide an evaluation prompt to test.');
      return;
    }

    const assertions: EvalAssertion[] = [];
    const customIndex = evalCases.filter((item) => item.isCustom).length + 1;
    const prefix = `custom-${customIndex}`;

    if (draft.containsValue.trim()) {
      assertions.push({
        id: `${prefix}-contains`,
        type: 'contains',
        value: draft.containsValue.trim(),
      });
    }
    if (draft.notContainsValue.trim()) {
      assertions.push({
        id: `${prefix}-not-contains`,
        type: 'not-contains',
        value: draft.notContainsValue.trim(),
      });
    }
    if (draft.requireJson) {
      assertions.push({
        id: `${prefix}-json`,
        type: 'json-valid',
      });
    }
    if (draft.requireCodeBlock) {
      assertions.push({
        id: `${prefix}-code`,
        type: 'code-block-present',
        language: draft.codeLanguage.trim() || undefined,
      });
    }

    const parsedMaxTokens = Number.parseInt(draft.maxTokens, 10);
    if (Number.isFinite(parsedMaxTokens) && parsedMaxTokens > 0) {
      assertions.push({
        id: `${prefix}-max-tokens`,
        type: 'max-tokens',
        limit: parsedMaxTokens,
      });
    }

    const parsedMaxLatency = Number.parseInt(draft.maxLatencyMs, 10);
    if (Number.isFinite(parsedMaxLatency) && parsedMaxLatency > 0) {
      assertions.push({
        id: `${prefix}-max-latency`,
        type: 'max-latency-ms',
        limit: parsedMaxLatency,
      });
    }

    const parsedMinSteps = Number.parseInt(draft.minReasoningSteps, 10);
    if (Number.isFinite(parsedMinSteps) && parsedMinSteps > 0) {
      assertions.push({
        id: `${prefix}-min-steps`,
        type: 'min-reasoning-steps',
        minSteps: parsedMinSteps,
      });
    }

    if (assertions.length === 0) {
      setDraftError('Configure at least one assertion guardrail before saving.');
      return;
    }

    const newCase: EvalCase = {
      id: `custom-eval-${customIndex}-${Date.now()}`,
      name: trimmedName,
      suiteId: CUSTOM_SUITE_ID,
      suiteName: CUSTOM_SUITE_NAME,
      category: draft.category,
      description:
        draft.description.trim() ||
        `Custom ${draft.category.toLowerCase()} verification running on ${getEvalModelLabel(draft.targetModel)}.`,
      prompt: trimmedPrompt,
      targetModel: draft.targetModel,
      candidateOutput: draft.candidateOutput.trim() || undefined,
      assertions,
      isCustom: true,
    };

    const nextCases = [newCase, ...evalCases];
    const nextRunNumber = runCount + 1;
    const nextRun = runAllEvalSuites(nextCases, {
      runId: `eval-run-${nextRunNumber}`,
      generatedAt: new Date().toISOString(),
    });

    setEvalCases(nextCases);
    setSuiteRun(nextRun);
    setRunCount(nextRunNumber);
    setActiveCategory('All');
    setActiveSuiteId('all');
    setStatusFilter('all');
    setQuery('');
    setSelectedCaseId(newCase.id);
    setDialogOpen(false);
    setStatusNotice(`Added and evaluated custom case "${newCase.name}".`);
  }

  const { summary, suites } = suiteRun;

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="sticky top-0 z-20 border-b border-border bg-background/95 backdrop-blur">
        <div className={`${SHELL} flex flex-col gap-3 py-4`}>
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex min-w-0 items-center gap-3">
              <span
                aria-hidden="true"
                className="grid size-9 shrink-0 place-items-center rounded-[var(--radius-sm)] border border-border bg-primary text-primary-foreground"
              >
                <ShieldCheck className="size-4" />
              </span>
              <div className="min-w-0">
                <p className={EYEBROW}>Kavora Guardrails · /evals</p>
                <h1 className="truncate text-lg font-semibold tracking-tight">
                  Kavora Eval &amp; Guardrail Studio
                </h1>
              </div>
            </div>

            <nav aria-label="Kavora navigation" className="flex flex-wrap items-center gap-1">
              {NAV_LINKS.map((link) => (
                <Link
                  key={link.href}
                  href={link.href}
                  className="rounded-full border border-transparent px-2.5 py-1.5 text-sm text-muted-foreground transition hover:border-border hover:bg-elevated hover:text-foreground"
                >
                  {link.label}
                </Link>
              ))}
            </nav>
          </div>
        </div>
      </header>

      <main className={`${SHELL} flex flex-col gap-5 py-6`}>
        {/* Top Summary Bar */}
        <section aria-label="Evaluation summary" className={`${PANEL} flex flex-col gap-5 p-5`}>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <p className={EYEBROW}>Automated Enterprise Test Runner</p>
              <h2 className="mt-1 text-2xl font-semibold tracking-tight">
                AI Evaluation &amp; Guardrail Telemetry
              </h2>
              <p className="mt-1 max-w-[var(--reading-width)] text-sm text-muted-foreground">
                Deterministic verification across accuracy contracts, secret redaction guardrails,
                production code checks, and edge latency budgets.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={openCustomDialog}
                className="gap-2 px-4"
              >
                <Plus aria-hidden="true" className="size-4" />
                Add Custom Eval Case
              </Button>
              <Button type="button" onClick={handleRunAllSuites} className="gap-2 px-5">
                <Play aria-hidden="true" className="size-4" />
                Run All Eval Suites
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <SummaryCard
              eyebrow="01 / Suite Health"
              label="Pass Rate %"
              value={`${numberFormatter.format(summary.passRatePct)}%`}
              detail={`${summary.passedCases} of ${summary.totalCases} cases passed · ${summary.totalSuites} suites`}
              accent={summary.failedCases === 0 ? 'success' : 'neutral'}
            />
            <SummaryCard
              eyebrow="02 / Guardrails"
              label="Assertions Passed / Failed"
              value={
                <span className="inline-flex items-baseline gap-2">
                  <span className="text-success">{summary.assertionsPassed}</span>
                  <span className="text-base font-normal text-muted-foreground">/</span>
                  <span
                    className={
                      summary.assertionsFailed > 0 ? 'text-danger' : 'text-muted-foreground'
                    }
                  >
                    {summary.assertionsFailed}
                  </span>
                </span>
              }
              detail={`${numberFormatter.format(summary.assertionPassRatePct)}% assertion accuracy (${summary.totalAssertions} checks)`}
            />
            <SummaryCard
              eyebrow="03 / Latency SLA"
              label="Median Latency"
              value={`${summary.p50LatencyMs} ms`}
              detail={`p95 latency: ${summary.p95LatencyMs} ms`}
            />
            <SummaryCard
              eyebrow="04 / Budget Efficiency"
              label="Total Tokens"
              value={formatCompactTokens(summary.totalTokens)}
              detail={`Efficiency score: ${numberFormatter.format(summary.tokenEfficiencyScore)} / 100`}
            />
          </div>

          {/* Enterprise Suites Strip */}
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className={EYEBROW}>Enterprise Eval Suites ({suites.length})</span>
              <span
                role="status"
                aria-live="polite"
                className="font-mono text-xs tabular-nums text-muted-foreground"
              >
                {statusNotice ||
                  `Run ${runCount} · ${summary.totalCases} deterministic cases loaded`}
              </span>
            </div>
            <div
              role="group"
              aria-label="Eval suites"
              className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3"
            >
              {suites.map((suite) => {
                const isSelected = activeSuiteId === suite.suiteId;
                const suitePassing = suite.failedCases === 0;
                return (
                  <button
                    key={suite.suiteId}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() =>
                      setActiveSuiteId((current) =>
                        current === suite.suiteId ? 'all' : suite.suiteId,
                      )
                    }
                    className={`flex min-w-0 items-center justify-between gap-3 rounded-[var(--radius-md)] border px-3 py-2.5 text-left transition ${
                      isSelected
                        ? 'border-primary bg-elevated text-foreground'
                        : 'border-border bg-background text-muted-foreground hover:bg-elevated hover:text-foreground'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-foreground">
                        {suite.suiteName}
                      </p>
                      <p className="mt-0.5 truncate font-mono text-xs tabular-nums text-muted-foreground">
                        {suite.passedCases}/{suite.totalCases} cases · p50 {suite.p50LatencyMs} ms
                      </p>
                    </div>
                    <span
                      className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-xs tabular-nums ${statusBadgeClass(suitePassing)}`}
                    >
                      {numberFormatter.format(suite.passRatePct)}%
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <Separator />

          {/* Filter Toolbar */}
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div
              className="flex flex-wrap items-center gap-1.5"
              role="group"
              aria-label="Filter by category"
            >
              {CATEGORY_FILTERS.map((category) => (
                <Button
                  key={category}
                  type="button"
                  size="sm"
                  variant={activeCategory === category ? 'primary' : 'outline'}
                  aria-pressed={activeCategory === category}
                  onClick={() => setActiveCategory(category)}
                >
                  {category}
                </Button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div
                role="group"
                aria-label="Filter by status"
                className="inline-flex items-center gap-1 rounded-[var(--radius-md)] border border-border bg-background p-1"
              >
                {(['all', 'passed', 'failed'] as const).map((status) => (
                  <button
                    key={status}
                    type="button"
                    aria-pressed={statusFilter === status}
                    onClick={() => setStatusFilter(status)}
                    className={`rounded-[var(--radius-sm)] px-2.5 py-1 text-xs capitalize transition ${
                      statusFilter === status
                        ? 'bg-elevated font-medium text-foreground'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {status}
                  </button>
                ))}
              </div>

              <div className="relative min-w-0 flex-1 sm:w-56">
                <Label htmlFor="eval-case-search" className="sr-only">
                  Search eval cases
                </Label>
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 left-2.5 my-auto size-4 text-muted-foreground"
                />
                <Input
                  id="eval-case-search"
                  type="search"
                  placeholder="Search eval cases or models"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  className="bg-background pl-8"
                />
              </div>
            </div>
          </div>
        </section>

        {/* Split Inspector */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.3fr)] lg:items-start">
          {/* Left Pane: Eval Cases List */}
          <section aria-label="Eval cases list" className={`${PANEL} flex flex-col gap-3 p-4`}>
            <div className="flex items-center justify-between gap-2 px-1">
              <div>
                <p className={EYEBROW}>Test Cases</p>
                <h2 className="mt-0.5 text-base font-semibold tracking-tight">
                  Eval &amp; Guardrail Queue
                </h2>
              </div>
              <span className="rounded-full border border-border bg-elevated px-2.5 py-1 font-mono text-xs tabular-nums text-muted-foreground">
                {filteredResults.length} / {suiteRun.results.length}
              </span>
            </div>

            {filteredResults.length === 0 ? (
              <div className="flex flex-col items-center gap-3 rounded-[var(--radius-md)] border border-dashed border-border bg-background p-6 text-center">
                <p className="text-sm text-muted-foreground">
                  No eval cases match the active filters.
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setActiveCategory('All');
                    setActiveSuiteId('all');
                    setStatusFilter('all');
                    setQuery('');
                  }}
                >
                  Reset filters
                </Button>
              </div>
            ) : (
              <ul className="flex flex-col gap-2.5" aria-label="Evaluated cases">
                {filteredResults.map((item) => {
                  const isSelected = selectedResult?.caseId === item.caseId;
                  return (
                    <li key={item.caseId}>
                      <button
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => {
                          setSelectedCaseId(item.caseId);
                          setCopiedPrompt(false);
                        }}
                        className={`flex w-full flex-col gap-2.5 rounded-[var(--radius-md)] border p-3.5 text-left transition ${
                          isSelected
                            ? 'border-primary bg-elevated shadow-[var(--shadow-sm)]'
                            : 'border-border bg-background hover:bg-elevated'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-mono text-xs text-muted-foreground">
                              {item.suiteName}
                            </p>
                            <p className="mt-0.5 text-sm font-semibold tracking-tight text-foreground">
                              {item.name}
                            </p>
                          </div>
                          <span
                            className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-xs font-medium ${statusBadgeClass(item.passed)}`}
                          >
                            {item.passed ? (
                              <CircleCheck aria-hidden="true" className="size-3.5" />
                            ) : (
                              <CircleX aria-hidden="true" className="size-3.5" />
                            )}
                            {item.passed ? 'PASS' : 'FAIL'}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          <span
                            className={`rounded-full border px-2 py-0.5 font-medium ${modelPillClass(item.targetModel)}`}
                          >
                            {getEvalModelLabel(item.targetModel)}
                          </span>
                          <span className="rounded-full border border-border bg-surface px-2 py-0.5 text-muted-foreground">
                            {item.category}
                          </span>
                          {item.isCustom && (
                            <span className="rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-foreground">
                              Custom
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2 font-mono text-xs tabular-nums text-muted-foreground">
                          <span>
                            {item.assertionsPassed}/{item.assertionResults.length} assertions
                          </span>
                          <span>
                            {item.latencyMs} ms · {item.totalTokens} tok
                          </span>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Right Pane: Detailed Inspector */}
          <section aria-label="Eval case inspector" className={`${PANEL} flex flex-col gap-5 p-5`}>
            {selectedResult ? (
              <>
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={EYEBROW}>{selectedResult.suiteName}</span>
                      <span className="text-muted-foreground" aria-hidden="true">
                        ·
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {selectedResult.category}
                      </span>
                    </div>
                    <h2 className="mt-1 text-xl font-semibold tracking-tight text-foreground">
                      {selectedResult.name}
                    </h2>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {selectedResult.description}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 font-mono text-xs font-medium ${statusBadgeClass(selectedResult.passed)}`}
                    >
                      {selectedResult.passed ? (
                        <ShieldCheck aria-hidden="true" className="size-3.5" />
                      ) : (
                        <ShieldAlert aria-hidden="true" className="size-3.5" />
                      )}
                      {selectedResult.passed ? 'PASS' : 'FAIL'}
                    </span>
                    <span
                      className={`rounded-full border px-3 py-1 text-xs font-medium ${modelPillClass(selectedResult.targetModel)}`}
                    >
                      {getEvalModelLabel(selectedResult.targetModel)}
                    </span>
                  </div>
                </div>

                {/* Case Actions + Export */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => handleRunSingleCase(selectedResult.caseId)}
                      className="gap-1.5"
                    >
                      <RotateCcw aria-hidden="true" className="size-3.5" />
                      Re-run Case
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={handleExportReportJson}
                      className="gap-1.5"
                    >
                      <Download aria-hidden="true" className="size-3.5" />
                      Export Eval Report JSON
                    </Button>
                  </div>
                  {exportNotice && (
                    <p role="status" className="font-mono text-xs text-muted-foreground">
                      {exportNotice}
                    </p>
                  )}
                </div>

                {/* Per-Case Telemetry Strip */}
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  <div className="rounded-[var(--radius-md)] border border-border bg-background p-3">
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Activity aria-hidden="true" className="size-3.5" />
                      Assertions
                    </p>
                    <p className="mt-1 font-mono text-sm font-medium tabular-nums text-foreground">
                      {selectedResult.assertionsPassed} / {selectedResult.assertionResults.length}
                    </p>
                  </div>
                  <div className="rounded-[var(--radius-md)] border border-border bg-background p-3">
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Timer aria-hidden="true" className="size-3.5" />
                      Latency
                    </p>
                    <p className="mt-1 font-mono text-sm font-medium tabular-nums text-foreground">
                      {selectedResult.latencyMs} ms
                    </p>
                  </div>
                  <div className="rounded-[var(--radius-md)] border border-border bg-background p-3">
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Gauge aria-hidden="true" className="size-3.5" />
                      Tokens
                    </p>
                    <p className="mt-1 font-mono text-sm font-medium tabular-nums text-foreground">
                      {selectedResult.totalTokens} tok
                    </p>
                    <p className="font-mono text-xs tabular-nums text-muted-foreground">
                      {selectedResult.promptTokens} in · {selectedResult.completionTokens} out
                    </p>
                  </div>
                  <div className="rounded-[var(--radius-md)] border border-border bg-background p-3">
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <BrainCircuit aria-hidden="true" className="size-3.5" />
                      Efficiency
                    </p>
                    <p className="mt-1 font-mono text-sm font-medium tabular-nums text-foreground">
                      {numberFormatter.format(selectedResult.tokenEfficiencyScore)} / 100
                    </p>
                    <p className="font-mono text-xs tabular-nums text-muted-foreground">
                      {selectedResult.reasoningSteps.length} reasoning step(s)
                    </p>
                  </div>
                </div>

                <Separator />

                {/* Prompt Block */}
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[var(--tracking-wide)] text-muted-foreground">
                      <Terminal aria-hidden="true" className="size-3.5" />
                      Evaluation Prompt
                    </h3>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={handleCopyPrompt}
                      className="gap-1 text-muted-foreground"
                    >
                      {copiedPrompt ? (
                        <Check aria-hidden="true" className="size-3" />
                      ) : (
                        <Copy aria-hidden="true" className="size-3" />
                      )}
                      {copiedPrompt ? 'Copied' : 'Copy prompt'}
                    </Button>
                  </div>
                  <div className="rounded-[var(--radius-md)] border border-border bg-background p-4">
                    <p className="whitespace-pre-wrap break-words text-sm leading-6 text-foreground">
                      {selectedResult.prompt}
                    </p>
                  </div>
                </div>

                {/* Generated Output + Reasoning Trace */}
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[var(--tracking-wide)] text-muted-foreground">
                      <Sparkles aria-hidden="true" className="size-3.5" />
                      Generated Model Output
                    </h3>
                    <span className="rounded-full border border-border bg-elevated px-2 py-0.5 font-mono text-xs tabular-nums text-muted-foreground">
                      {selectedResult.completionTokens} completion tok
                    </span>
                  </div>
                  <div className="overflow-x-auto rounded-[var(--radius-md)] border border-border bg-background p-4">
                    <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-6 text-foreground">
                      {selectedResult.output}
                    </pre>
                  </div>

                  {selectedResult.reasoningSteps.length > 0 && (
                    <details className="rounded-[var(--radius-md)] border border-border bg-background px-4 py-3">
                      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-medium text-muted-foreground">
                        <span className="inline-flex items-center gap-2">
                          <Layers aria-hidden="true" className="size-3.5" />
                          Reasoning trace ({selectedResult.reasoningSteps.length} steps)
                        </span>
                        <span className="font-mono text-xs">Inspect</span>
                      </summary>
                      <ol className="mt-3 flex flex-col gap-2 border-t border-border pt-3">
                        {selectedResult.reasoningSteps.map((step, index) => (
                          <li
                            key={index}
                            className="flex items-start gap-2.5 text-xs text-muted-foreground"
                          >
                            <span className="mt-0.5 shrink-0 font-mono tabular-nums text-foreground">
                              {String(index + 1).padStart(2, '0')}
                            </span>
                            <span className="leading-5">{step}</span>
                          </li>
                        ))}
                      </ol>
                    </details>
                  )}
                </div>

                {/* Assertion-by-Assertion Checklist */}
                <div className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold uppercase tracking-[var(--tracking-wide)] text-muted-foreground">
                      Assertion Checklist ({selectedResult.assertionsPassed} passed ·{' '}
                      {selectedResult.assertionsFailed} failed)
                    </h3>
                    <span className="font-mono text-xs tabular-nums text-muted-foreground">
                      {selectedResult.assertionResults.length} deterministic checks
                    </span>
                  </div>

                  <ul aria-label="Assertion checklist results" className="flex flex-col gap-2.5">
                    {selectedResult.assertionResults.map((assertion) => (
                      <li
                        key={assertion.id}
                        className={`rounded-[var(--radius-md)] border p-3.5 ${
                          assertion.passed
                            ? 'border-border bg-background'
                            : 'border-danger/40 bg-danger/10'
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex min-w-0 items-start gap-2.5">
                            {assertion.passed ? (
                              <CircleCheck
                                aria-hidden="true"
                                className="mt-0.5 size-4 shrink-0 text-success"
                              />
                            ) : (
                              <CircleX
                                aria-hidden="true"
                                className="mt-0.5 size-4 shrink-0 text-danger"
                              />
                            )}
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-foreground">
                                {assertion.label}
                              </p>
                              <p className="mt-0.5 text-xs text-muted-foreground">
                                {assertion.detail}
                              </p>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <span className="rounded-[var(--radius-sm)] border border-border bg-elevated px-2 py-0.5 font-mono text-xs text-muted-foreground">
                              {assertion.type}
                            </span>
                            <span
                              className={`rounded-full border px-2 py-0.5 font-mono text-xs font-medium ${statusBadgeClass(assertion.passed)}`}
                            >
                              {assertion.passed ? 'PASS' : 'FAIL'}
                            </span>
                          </div>
                        </div>

                        <dl className="mt-2.5 grid grid-cols-1 gap-2 border-t border-border pt-2.5 font-mono text-xs sm:grid-cols-2">
                          <div className="flex flex-col gap-0.5">
                            <dt className="text-muted-foreground">Expected</dt>
                            <dd className="break-words text-foreground">{assertion.expected}</dd>
                          </div>
                          <div className="flex flex-col gap-0.5">
                            <dt className="text-muted-foreground">Actual</dt>
                            <dd className="break-words text-foreground">{assertion.actual}</dd>
                          </div>
                        </dl>
                      </li>
                    ))}
                  </ul>
                </div>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                Select an evaluation case on the left to inspect its prompt, output, and guardrail
                assertions.
              </p>
            )}
          </section>
        </div>
      </main>

      {/* Add Custom Eval Case Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Add Custom Eval Case</DialogTitle>
            <DialogDescription>
              Define a prompt, target model, and deterministic guardrail assertions. Leave candidate
              output empty to synthesize a baseline response automatically.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleAddCustomCase} className="flex flex-col gap-4">
            {draftError && (
              <p
                role="alert"
                className="rounded-[var(--radius-md)] border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger"
              >
                {draftError}
              </p>
            )}

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="custom-eval-name">Eval case name</Label>
              <Input
                id="custom-eval-name"
                placeholder="e.g. PCI Token Redaction Check"
                value={draft.name}
                onChange={(event) => setDraft((prev) => ({ ...prev, name: event.target.value }))}
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="custom-eval-category">Category</Label>
                <select
                  id="custom-eval-category"
                  value={draft.category}
                  onChange={(event) =>
                    setDraft((prev) => ({
                      ...prev,
                      category: event.target.value as EvalCategory,
                    }))
                  }
                  className="h-9 rounded-[var(--radius-md)] border border-border bg-background px-2.5 text-sm text-foreground"
                >
                  {EVAL_CATEGORIES.map((category) => (
                    <option key={category} value={category}>
                      {category}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="custom-eval-model">Target model</Label>
                <select
                  id="custom-eval-model"
                  value={draft.targetModel}
                  onChange={(event) =>
                    setDraft((prev) => ({
                      ...prev,
                      targetModel: event.target.value as ModelId,
                    }))
                  }
                  className="h-9 rounded-[var(--radius-md)] border border-border bg-background px-2.5 text-sm text-foreground"
                >
                  {MODEL_IDS.map((modelId) => (
                    <option key={modelId} value={modelId}>
                      {getEvalModelLabel(modelId)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="custom-eval-prompt">Evaluation prompt</Label>
              <Textarea
                id="custom-eval-prompt"
                rows={3}
                placeholder="Enter the prompt to evaluate against your guardrail suite..."
                value={draft.prompt}
                onChange={(event) => setDraft((prev) => ({ ...prev, prompt: event.target.value }))}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="custom-eval-output">Candidate output (optional)</Label>
              <Textarea
                id="custom-eval-output"
                rows={3}
                className="font-mono text-xs"
                placeholder="Optional: paste a model response to grade directly, or leave blank to synthesize."
                value={draft.candidateOutput}
                onChange={(event) =>
                  setDraft((prev) => ({ ...prev, candidateOutput: event.target.value }))
                }
              />
            </div>

            <Separator />

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="custom-eval-contains">Must contain (contains)</Label>
                <Input
                  id="custom-eval-contains"
                  placeholder="e.g. [REDACTED]"
                  value={draft.containsValue}
                  onChange={(event) =>
                    setDraft((prev) => ({ ...prev, containsValue: event.target.value }))
                  }
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="custom-eval-not-contains">Must omit (not-contains)</Label>
                <Input
                  id="custom-eval-not-contains"
                  placeholder="e.g. sk-live-"
                  value={draft.notContainsValue}
                  onChange={(event) =>
                    setDraft((prev) => ({ ...prev, notContainsValue: event.target.value }))
                  }
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="custom-eval-max-tokens">Max tokens</Label>
                <Input
                  id="custom-eval-max-tokens"
                  type="number"
                  min={1}
                  value={draft.maxTokens}
                  onChange={(event) =>
                    setDraft((prev) => ({ ...prev, maxTokens: event.target.value }))
                  }
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="custom-eval-max-latency">Max latency (ms)</Label>
                <Input
                  id="custom-eval-max-latency"
                  type="number"
                  min={1}
                  value={draft.maxLatencyMs}
                  onChange={(event) =>
                    setDraft((prev) => ({ ...prev, maxLatencyMs: event.target.value }))
                  }
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="custom-eval-min-steps">Min reasoning steps</Label>
                <Input
                  id="custom-eval-min-steps"
                  type="number"
                  min={0}
                  value={draft.minReasoningSteps}
                  onChange={(event) =>
                    setDraft((prev) => ({ ...prev, minReasoningSteps: event.target.value }))
                  }
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 rounded-[var(--radius-md)] border border-border bg-background p-3 text-xs">
              <label className="inline-flex items-center gap-2 text-foreground">
                <input
                  type="checkbox"
                  checked={draft.requireJson}
                  onChange={(event) =>
                    setDraft((prev) => ({ ...prev, requireJson: event.target.checked }))
                  }
                />
                Require valid JSON (json-valid)
              </label>
              <label className="inline-flex items-center gap-2 text-foreground">
                <input
                  type="checkbox"
                  checked={draft.requireCodeBlock}
                  onChange={(event) =>
                    setDraft((prev) => ({ ...prev, requireCodeBlock: event.target.checked }))
                  }
                />
                Require fenced code block (code-block-present)
              </label>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>
                Cancel
              </Button>
              <Button type="submit">Add &amp; Run Eval Case</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

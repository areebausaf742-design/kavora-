'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  Check,
  Circle,
  CircleCheck,
  Copy,
  Loader2,
  Play,
  Send,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  buildStepPrompt,
  getWorkflowModelLabel,
  getWorkflowTemplate,
  MAX_INSTRUCTIONS_LENGTH,
  MAX_OBJECTIVE_LENGTH,
  runServerDagWorkflow,
  validatePipelineInput,
  WORKFLOW_TEMPLATES,
  type StepStatus,
  type WorkflowDeliverable,
  type WorkflowRunMetrics,
  type WorkflowStepBlueprint,
  type WorkflowStepResult,
} from './workflow-engine';

const HANDOFF_STORAGE_KEY = 'kavora:pipelines:handoff';

const NAV_LINKS: ReadonlyArray<{ href: string; label: string; ariaLabel?: string }> = [
  { href: '/', label: 'Workspace' },
  { href: '/compare', label: 'Compare', ariaLabel: 'Arena' },
  { href: '/workflows', label: 'Workflows' },
  { href: '/prompts', label: 'Prompts' },
  { href: '/memory', label: 'Memory' },
  { href: '/analytics', label: 'Analytics' },
  { href: '/artifacts', label: 'Artifacts' },
] as const;

function statusLabel(status: StepStatus): string {
  if (status === 'running') return 'Running';
  if (status === 'completed') return 'Completed';
  return 'Idle';
}

function StatusGlyph({ status }: { status: StepStatus }) {
  if (status === 'running') return <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />;
  if (status === 'completed') return <CircleCheck aria-hidden="true" className="size-3.5" />;
  return <Circle aria-hidden="true" className="size-3.5" />;
}

function statusClassName(status: StepStatus): string {
  if (status === 'running') return 'text-warning';
  if (status === 'completed') return 'text-success';
  return 'text-muted-foreground';
}

function MetricTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="truncate text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 truncate font-mono text-sm tabular-nums text-foreground">{value}</p>
    </div>
  );
}

export function WorkflowStudio() {
  const initialTemplate = WORKFLOW_TEMPLATES[0]!;
  const [templateId, setTemplateId] = useState(initialTemplate.id);
  const [objective, setObjective] = useState(initialTemplate.objective);
  const [steps, setSteps] = useState<WorkflowStepBlueprint[]>(initialTemplate.steps);
  const [statuses, setStatuses] = useState<Record<string, StepStatus>>({});
  const [results, setResults] = useState<WorkflowStepResult[]>([]);
  const [metrics, setMetrics] = useState<WorkflowRunMetrics | null>(null);
  const [deliverable, setDeliverable] = useState<WorkflowDeliverable | null>(null);
  const [activeIndex, setActiveIndex] = useState(initialTemplate.steps[0]!.index);
  const [view, setView] = useState<'step' | 'deliverable'>('step');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [handoff, setHandoff] = useState('');
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const template = useMemo(
    () => getWorkflowTemplate(templateId) ?? initialTemplate,
    [templateId, initialTemplate],
  );

  const activeStep = steps.find((step) => step.index === activeIndex) ?? steps[0];
  const activeResult = results.find((result) => result.index === activeStep?.index);
  const completedCount = results.length;

  function resetRunState() {
    setStatuses({});
    setResults([]);
    setMetrics(null);
    setDeliverable(null);
    setError('');
    setCopied(false);
    setHandoff('');
  }

  function selectTemplate(nextId: string) {
    const next = getWorkflowTemplate(nextId);
    if (!next || running) return;
    setTemplateId(next.id);
    setObjective(next.objective);
    setSteps(next.steps);
    setActiveIndex(next.steps[0]!.index);
    setView('step');
    resetRunState();
  }

  function updateInstructions(index: string, instructions: string) {
    setSteps((current) =>
      current.map((step) => (step.index === index ? { ...step, instructions } : step)),
    );
  }

  async function runPipeline() {
    if (running) return;
    const issues = validatePipelineInput({ objective, steps });
    if (issues.length > 0) {
      setError(issues[0] ?? 'The pipeline could not be validated.');
      return;
    }
    setRunning(true);
    setError('');
    setCopied(false);
    setHandoff('');
    setResults([]);
    setMetrics(null);
    setDeliverable(null);
    setStatuses(Object.fromEntries(steps.map((step) => [step.index, 'idle' as StepStatus])));
    setView('step');

    setStatuses(Object.fromEntries(steps.map((step) => [step.index, 'running' as StepStatus])));
    try {
      const run = await runServerDagWorkflow({ ...template, steps }, objective);
      if (!mountedRef.current) return;
      setResults(run.steps);
      setStatuses(
        Object.fromEntries(run.steps.map((step) => [step.index, 'completed' as StepStatus])),
      );
      setMetrics(run.metrics);
      setDeliverable(run.deliverable);
      setView('deliverable');
    } catch (error) {
      if (mountedRef.current) {
        setError(error instanceof Error ? error.message : 'Workflow failed');
        setStatuses({});
      }
    } finally {
      if (mountedRef.current) setRunning(false);
    }
  }

  async function copyMarkdown() {
    if (!deliverable) return;
    try {
      await navigator.clipboard.writeText(deliverable.markdown);
      setCopied(true);
      setHandoff('');
    } catch {
      setCopied(false);
      setError('Clipboard access was blocked. Select the markdown and copy it manually.');
    }
  }

  function sendToWorkspace() {
    if (!deliverable) return;
    try {
      window.localStorage.setItem(
        HANDOFF_STORAGE_KEY,
        JSON.stringify({
          source: 'pipelines',
          title: deliverable.title,
          objective: deliverable.objective,
          markdown: deliverable.markdown,
          tokens: deliverable.tokens,
          sections: deliverable.sections,
          createdAt: new Date().toISOString(),
        }),
      );
      setHandoff('Deliverable queued for the main workspace.');
    } catch {
      setHandoff('The workspace handoff could not be stored in this browser.');
    }
  }

  const inspectorOutput =
    activeResult?.output ??
    (activeStep
      ? buildStepPrompt({
          objective,
          step: activeStep,
          priorResults: results,
        })
      : '');
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <header className="border-b border-border/60">
        <div className="mx-auto w-full max-w-[var(--page-max-width)] px-4 py-6 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <Link
              href="/"
              aria-label="← Workspace"
              className="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition hover:text-foreground"
            >
              <ArrowLeft aria-hidden="true" className="size-3.5" />
              Workspace
            </Link>
            <nav aria-label="Studio navigation" className="flex flex-wrap items-center gap-x-5 gap-y-2">
              {NAV_LINKS.map((link) => (
                <Link
                  key={link.href}
                  href={link.href}
                  aria-label={link.ariaLabel}
                  aria-current={link.href === '/workflows' ? 'page' : undefined}
                  className="text-sm text-muted-foreground transition hover:text-foreground aria-[current=page]:font-medium aria-[current=page]:text-foreground"
                >
                  {link.label}
                </Link>
              ))}
            </nav>
          </div>
          <div className="mt-6 flex flex-col gap-5 xl:flex-row xl:items-end xl:justify-between">
            <div className="min-w-0">
              <h1
                aria-label="Kavora Pipelines · Multi-Step Agent Workflows"
                className="text-2xl font-semibold tracking-tight"
              >
                Workflows
              </h1>
              <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
                Run multi-step agent pipelines where each step builds on earlier results.
              </p>
            </div>
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-2" aria-label="Workflow templates">
            {WORKFLOW_TEMPLATES.map((item) => {
              const selected = item.id === templateId;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={selected}
                  disabled={running}
                  onClick={() => selectTemplate(item.id)}
                  title={item.tagline}
                  className={`min-h-[var(--control-target)] text-sm transition disabled:cursor-not-allowed disabled:opacity-60 ${
                    selected
                      ? 'text-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <span className="mr-1.5 text-xs text-muted-foreground">{item.category}</span>
                  {item.title}
                </button>
              );
            })}
          </div>
        </div>
      </header>

      <main className="mx-auto grid w-full max-w-[var(--page-max-width)] grid-cols-1 gap-8 px-4 py-6 sm:px-6 xl:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]">
        {/* Left pane — visual step pipeline chain */}
        <section
          aria-label="Step pipeline chain"
          className="flex min-w-0 flex-col gap-5"
        >
          <div className="flex flex-col gap-2 border-b border-border/60 pb-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-lg font-semibold tracking-tight">{template.title}</h2>
                <p className="mt-1 text-sm text-muted-foreground">{template.tagline}</p>
              </div>
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                {completedCount}/{steps.length} steps complete
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="pipeline-objective" className="text-xs text-muted-foreground">
              Workflow Goal
            </Label>
            <Textarea
              id="pipeline-objective"
              aria-label="Operator objective"
              value={objective}
              disabled={running}
              maxLength={MAX_OBJECTIVE_LENGTH}
              rows={3}
              onChange={(event) => setObjective(event.target.value)}
              placeholder="Describe the outcome this pipeline must deliver..."
              className="resize-y bg-background leading-6"
            />
            <p className="text-xs tabular-nums text-muted-foreground">
              {objective.length} / {MAX_OBJECTIVE_LENGTH} characters
            </p>
          </div>

          {error && (
            <p
              role="alert"
              className="rounded-[var(--radius-sm)] border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger"
            >
              {error}
            </p>
          )}

          <ol className="flex flex-col" aria-label="Pipeline steps">
            {steps.map((step, position) => {
              const status = statuses[step.index] ?? 'idle';
              const result = results.find((item) => item.index === step.index);
              const selected = activeStep?.index === step.index;
              const last = position === steps.length - 1;
              return (
                <li key={step.index} className="flex gap-4">
                  <div className="flex flex-col items-center" aria-hidden="true">
                    <span className="pt-1 font-mono text-xs tabular-nums text-muted-foreground">
                      {step.index}
                    </span>
                    {!last && <span className="mt-2 w-px flex-1 bg-border/60" />}
                  </div>

                  <div
                    className={`mb-4 min-w-0 flex-1 border-b border-border/60 pb-4 transition ${
                      selected ? '' : 'opacity-90'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <button
                        type="button"
                        aria-pressed={selected}
                        onClick={() => {
                          setActiveIndex(step.index);
                          setView('step');
                        }}
                        className="min-h-[var(--control-target)] min-w-0 flex-1 text-left"
                      >
                        <span className="block text-xs text-muted-foreground">
                          Step {step.index}
                        </span>
                        <span
                          className={`mt-1 block text-sm tracking-tight ${
                            selected ? 'font-semibold text-foreground' : 'font-medium text-foreground/80'
                          }`}
                        >
                          {step.title}
                        </span>
                      </button>
                      <span
                        className={`inline-flex items-center gap-1.5 text-xs tabular-nums ${statusClassName(status)}`}
                      >
                        <StatusGlyph status={status} />
                        {statusLabel(status)}
                      </span>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      <span>{getWorkflowModelLabel(step.modelId)}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        {result ? `${result.durationMs} ms` : '— ms'}
                      </span>
                      <span className="font-mono tabular-nums">
                        {result ? `${result.totalTokens} tok` : '— tok'}
                      </span>
                      {result && (
                        <span className="tabular-nums">chained from {result.chainedFrom}</span>
                      )}
                    </div>

                    <details className="group mt-3">
                      <summary className="flex min-h-[var(--control-target)] cursor-pointer list-none items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span>Step instructions</span>
                        <span className="group-open:hidden">Edit</span>
                        <span className="hidden group-open:inline">Close</span>
                      </summary>
                      <Label htmlFor={`step-instructions-${step.index}`} className="sr-only">
                        Instructions for step {step.index}
                      </Label>
                      <Textarea
                        id={`step-instructions-${step.index}`}
                        value={step.instructions}
                        disabled={running}
                        maxLength={MAX_INSTRUCTIONS_LENGTH}
                        rows={3}
                        onChange={(event) => updateInstructions(step.index, event.target.value)}
                        className="mt-2 resize-y bg-surface text-sm leading-6"
                      />
                    </details>
                  </div>
                </li>
              );
            })}
          </ol>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-4">
            <p className="min-w-0 text-xs text-muted-foreground">
              Step-by-Step Pipeline · each step builds on every prior output.
            </p>
            <Button type="button" onClick={runPipeline} disabled={running} className="min-h-[var(--control-target)] gap-2 px-5">
              {running ? (
                <Loader2 aria-hidden="true" className="size-4 animate-spin" />
              ) : (
                <Play aria-hidden="true" className="size-4" />
              )}
              {running ? 'Running pipeline…' : 'Run Pipeline'}
            </Button>
          </div>

          <p aria-live="polite" role="status" className="sr-only">
            {running
              ? `Step ${activeIndex} running`
              : deliverable
                ? 'Pipeline complete'
                : 'Pipeline idle'}
          </p>
        </section>

        {/* Right pane — live inspector + final deliverable */}
        <section
          aria-label="Step output inspector"
          className="flex min-w-0 flex-col gap-5 border-t border-border/60 pt-6 xl:border-t-0 xl:border-l xl:pl-8 xl:pt-0"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="truncate text-lg font-semibold tracking-tight">
                {view === 'deliverable'
                  ? 'Final Deliverable'
                  : `Step ${activeStep?.index ?? '—'} output`}
              </h2>
            </div>
            <div
              className="flex items-center gap-1"
              role="tablist"
              aria-label="Inspector view"
            >
              <button
                type="button"
                role="tab"
                aria-selected={view === 'step'}
                onClick={() => setView('step')}
                className={`min-h-[var(--control-target)] rounded-[var(--radius-sm)] px-2.5 py-1 text-xs transition ${view === 'step' ? 'bg-elevated text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
              >
                Step output
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={view === 'deliverable'}
                onClick={() => setView('deliverable')}
                className={`min-h-[var(--control-target)] rounded-[var(--radius-sm)] px-2.5 py-1 text-xs transition ${view === 'deliverable' ? 'bg-elevated text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
              >
                Deliverable
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4 border-y border-border/60 py-4 sm:grid-cols-4">
            <MetricTile label="Steps" value={String(metrics?.stepCount ?? completedCount)} />
            <MetricTile
              label="Tokens"
              value={String(
                metrics?.totalTokens ??
                  results.reduce((total, result) => total + result.totalTokens, 0),
              )}
            />
            <MetricTile
              label="Latency"
              value={`${metrics?.totalDurationMs ?? results.reduce((total, result) => total + result.durationMs, 0)} ms`}
            />
            <MetricTile label="Throughput" value={`${metrics?.tokensPerSecond ?? 0} tok/s`} />
          </div>

          <div className="min-h-72 flex-1 overflow-hidden rounded-[var(--radius-md)] border border-border/60 bg-surface">
            <div className="flex items-center justify-between gap-2 border-b border-border/60 px-4 py-2">
              <p className="truncate text-xs text-muted-foreground">
                {view === 'deliverable'
                  ? `${deliverable?.sections ?? 0} sections · ${deliverable?.tokens ?? 0} tokens`
                  : (activeStep?.title ?? 'No step selected')}
              </p>
              <span className="shrink-0 text-xs text-muted-foreground">
                {view === 'deliverable' ? 'Unified artifact' : 'Markdown'}
              </span>
            </div>
            <div className="max-h-[60vh] min-w-0 overflow-x-auto overflow-y-auto px-4 py-4">
              {view === 'deliverable' ? (
                deliverable ? (
                  <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-6 text-foreground">
                    {deliverable.markdown}
                  </pre>
                ) : (
                  <div className="flex flex-col gap-2 text-sm text-muted-foreground">
                    <p className="font-medium text-foreground">No deliverable yet.</p>
                    <p>Run the pipeline to unify every step output into one artifact.</p>
                  </div>
                )
              ) : (
                <div className="flex flex-col gap-3">
                  {!activeResult && (
                    <p className="border-l border-border/60 pl-3 text-xs text-muted-foreground">
                      {results.length > 0
                        ? 'This step has not run in the current pass. Inspect a completed step.'
                        : 'Prompt preview · run the pipeline to stream this step output.'}
                    </p>
                  )}
                  <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-6 text-foreground">
                    {inspectorOutput}
                  </pre>
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-4">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={copyMarkdown}
                disabled={!deliverable}
                className="min-h-[var(--control-target)] gap-2"
              >
                {copied ? (
                  <Check aria-hidden="true" className="size-3.5" />
                ) : (
                  <Copy aria-hidden="true" className="size-3.5" />
                )}
                {copied ? 'Copied' : 'Copy Markdown'}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={sendToWorkspace}
                disabled={!deliverable}
                className="min-h-[var(--control-target)] gap-2"
              >
                <Send aria-hidden="true" className="size-3.5" />
                Send to Main Workspace
              </Button>
            </div>
            <p aria-live="polite" className="text-xs text-muted-foreground">
              {handoff}
            </p>
          </div>

          {metrics && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/60 pt-3 text-xs text-muted-foreground">
              <span>{metrics.stepCount} steps</span>
              <span className="font-mono tabular-nums">{metrics.promptTokens} prompt tok</span>
              <span className="font-mono tabular-nums">{metrics.completionTokens} completion tok</span>
              <span className="font-mono tabular-nums">{metrics.averageDurationMs} ms avg</span>
              <span className="font-mono tabular-nums">{metrics.elapsedMs} ms wall clock</span>
              <span className="min-w-0 truncate">
                {metrics.modelsUsed.map((modelId) => getWorkflowModelLabel(modelId)).join(' → ')}
              </span>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

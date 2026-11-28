'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ArrowUpRight,
  Check,
  Circle,
  CircleCheck,
  Copy,
  Layers,
  Loader2,
  Play,
  Send,
  Sparkles,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { Textarea } from '@/components/ui/textarea';
import {
  aggregateMetrics,
  assembleDeliverable,
  buildStepPrompt,
  getWorkflowModelLabel,
  getWorkflowTemplate,
  MAX_INSTRUCTIONS_LENGTH,
  MAX_OBJECTIVE_LENGTH,
  runWorkflowStep,
  validatePipelineInput,
  WORKFLOW_TEMPLATES,
  type StepStatus,
  type WorkflowDeliverable,
  type WorkflowRunMetrics,
  type WorkflowStepBlueprint,
  type WorkflowStepResult,
} from './workflow-engine';

const DELAY_BEFORE_STEP_MS = 220;
const HANDOFF_STORAGE_KEY = 'kavora:pipelines:handoff';

const NAV_LINKS: ReadonlyArray<{ href: string; label: string }> = [
  { href: '/', label: 'Workspace' },
  { href: '/compare', label: 'Arena' },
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
  if (status === 'running') return 'border-warning/40 bg-warning/10 text-warning';
  if (status === 'completed') return 'border-success/40 bg-success/10 text-success';
  return 'border-border bg-elevated text-muted-foreground';
}

function modelClassName(modelId: WorkflowStepBlueprint['modelId']): string {
  if (modelId === 'kavora-pro') return 'border-primary/30 bg-primary/10 text-foreground';
  if (modelId === 'kavora-light') return 'border-border bg-background text-muted-foreground';
  return 'border-border bg-elevated text-foreground';
}

function MetricTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-[var(--radius-md)] border border-border bg-elevated px-3 py-2">
      <p className="truncate text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground">
        {label}
      </p>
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
  const timerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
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

  function wait(duration: number): Promise<void> {
    return new Promise((resolve) => {
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        resolve();
      }, duration);
    });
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

    const collected: WorkflowStepResult[] = [];
    for (const step of steps) {
      setActiveIndex(step.index);
      setStatuses((current) => ({ ...current, [step.index]: 'running' }));
      await wait(DELAY_BEFORE_STEP_MS);
      if (!mountedRef.current) return;
      const result = runWorkflowStep(step, objective, collected);
      collected.push(result);
      setResults([...collected]);
      setStatuses((current) => ({ ...current, [step.index]: 'completed' }));
    }

    if (!mountedRef.current) return;
    const summary = aggregateMetrics(collected);
    setMetrics(summary);
    setDeliverable(
      assembleDeliverable({
        title: template.title,
        objective: objective.trim(),
        steps: collected,
        metrics: summary,
      }),
    );
    setView('deliverable');
    setRunning(false);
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
    <div className="min-h-screen bg-background text-foreground">
      <header className="sticky top-0 z-20 border-b border-border bg-background/95 backdrop-blur">
        <div className="mx-auto flex w-full max-w-[var(--page-max-width)] flex-col gap-4 px-5 py-4 md:px-8">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex min-w-0 items-center gap-3">
              <span
                aria-hidden="true"
                className="grid size-9 shrink-0 place-items-center rounded-full border border-border bg-surface text-foreground"
              >
                <Layers className="size-4" />
              </span>
              <div className="min-w-0">
                <p className="text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground">
                  Kavora Pipelines
                </p>
                <h1 className="truncate text-lg font-semibold tracking-tight">
                  Kavora Pipelines · Multi-Step Agent Workflows
                </h1>
              </div>
            </div>
            <nav aria-label="Kavora surfaces" className="flex flex-wrap items-center gap-1">
              {NAV_LINKS.map((link) => (
                <Link
                  key={link.href}
                  href={link.href}
                  aria-current={link.href === '/workflows' ? 'page' : undefined}
                  className="rounded-full border border-transparent px-3 py-1.5 text-sm text-muted-foreground transition hover:border-border hover:bg-elevated hover:text-foreground"
                >
                  {link.label}
                </Link>
              ))}
            </nav>
          </div>

          <div className="flex flex-wrap items-center gap-2" aria-label="Workflow templates">
            <span className="mr-1 text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground">
              Pipelines
            </span>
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
                  className={`rounded-full border px-3 py-2 text-sm transition disabled:cursor-not-allowed disabled:opacity-60 ${
                    selected
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-surface text-muted-foreground hover:bg-elevated hover:text-foreground'
                  }`}
                >
                  <span className="mr-2 text-xs opacity-70">{item.category}</span>
                  {item.title}
                </button>
              );
            })}
          </div>
        </div>
      </header>

      <main className="mx-auto grid w-full max-w-[var(--page-max-width)] grid-cols-1 gap-5 px-5 py-6 md:px-8 xl:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]">
        {/* Left pane — visual step pipeline chain */}
        <section
          aria-label="Step pipeline chain"
          className="flex min-w-0 flex-col gap-5 rounded-[var(--radius-lg)] border border-border bg-surface p-5"
        >
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground">
                  Pipeline blueprint
                </p>
                <h2 className="mt-1 text-xl font-semibold tracking-tight">{template.title}</h2>
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-elevated px-3 py-1 text-xs tabular-nums text-muted-foreground">
                <Sparkles aria-hidden="true" className="size-3.5" />
                {completedCount}/{steps.length} steps complete
              </span>
            </div>
            <p className="text-sm text-muted-foreground">{template.tagline}</p>
          </div>

          <Separator />

          <div className="flex flex-col gap-2">
            <Label
              htmlFor="pipeline-objective"
              className="text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground"
            >
              Operator objective
            </Label>
            <Textarea
              id="pipeline-objective"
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
              className="rounded-[var(--radius-md)] border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger"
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
                    <span className="grid size-10 shrink-0 place-items-center rounded-full border border-border bg-background font-mono text-sm tabular-nums text-foreground">
                      {step.index}
                    </span>
                    {!last && <span className="mt-2 w-px flex-1 bg-border" />}
                  </div>

                  <div
                    className={`mb-3 min-w-0 flex-1 rounded-[var(--radius-md)] border bg-background p-4 transition ${
                      selected ? 'border-primary/60' : 'border-border'
                    } ${status === 'running' ? 'shadow-[var(--shadow-sm)]' : ''}`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <button
                        type="button"
                        aria-pressed={selected}
                        onClick={() => {
                          setActiveIndex(step.index);
                          setView('step');
                        }}
                        className="min-w-0 flex-1 text-left"
                      >
                        <span className="block text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground">
                          Step {step.index}
                        </span>
                        <span className="mt-1 block text-sm font-semibold tracking-tight text-foreground">
                          {step.title}
                        </span>
                      </button>
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs tabular-nums ${statusClassName(status)}`}
                      >
                        <StatusGlyph status={status} />
                        {statusLabel(status)}
                      </span>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                      <span
                        className={`rounded-full border px-2 py-0.5 ${modelClassName(step.modelId)}`}
                      >
                        {getWorkflowModelLabel(step.modelId)}
                      </span>
                      <span className="rounded-full border border-border bg-elevated px-2 py-0.5 font-mono tabular-nums text-muted-foreground">
                        {result ? `${result.durationMs} ms` : '— ms'}
                      </span>
                      <span className="rounded-full border border-border bg-elevated px-2 py-0.5 font-mono tabular-nums text-muted-foreground">
                        {result ? `${result.totalTokens} tok` : '— tok'}
                      </span>
                      {result && (
                        <span className="rounded-full border border-border bg-elevated px-2 py-0.5 tabular-nums text-muted-foreground">
                          chained from {result.chainedFrom}
                        </span>
                      )}
                    </div>

                    <details className="group mt-3 border-t border-border pt-3">
                      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground">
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

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
            <p className="min-w-0 text-xs text-muted-foreground">
              Sequential DAG · each step inherits every prior output.
            </p>
            <Button type="button" onClick={runPipeline} disabled={running} className="gap-2 px-5">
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
          className="flex min-w-0 flex-col gap-4 rounded-[var(--radius-lg)] border border-border bg-surface p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground">
                Live inspector
              </p>
              <h2 className="mt-1 truncate text-xl font-semibold tracking-tight">
                {view === 'deliverable'
                  ? 'Final Deliverable'
                  : `Step ${activeStep?.index ?? '—'} output`}
              </h2>
            </div>
            <div
              className="flex items-center gap-1 rounded-full border border-border bg-elevated p-1"
              role="tablist"
              aria-label="Inspector view"
            >
              <button
                type="button"
                role="tab"
                aria-selected={view === 'step'}
                onClick={() => setView('step')}
                className={`rounded-full px-3 py-1.5 text-xs transition ${view === 'step' ? 'bg-background text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
              >
                Step output
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={view === 'deliverable'}
                onClick={() => setView('deliverable')}
                className={`rounded-full px-3 py-1.5 text-xs transition ${view === 'deliverable' ? 'bg-background text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
              >
                Deliverable
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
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

          <Separator />

          <div className="min-h-72 flex-1 overflow-hidden rounded-[var(--radius-md)] border border-border bg-background">
            <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2">
              <p className="truncate text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground">
                {view === 'deliverable'
                  ? `${deliverable?.sections ?? 0} sections · ${deliverable?.tokens ?? 0} tokens`
                  : (activeStep?.title ?? 'No step selected')}
              </p>
              <span className="shrink-0 rounded-full border border-border bg-elevated px-2 py-0.5 text-xs text-muted-foreground">
                {view === 'deliverable' ? 'Unified artifact' : 'Markdown'}
              </span>
            </div>
            <div className="max-h-[60vh] overflow-y-auto px-4 py-4">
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
                    <p className="rounded-[var(--radius-sm)] border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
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

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={copyMarkdown}
                disabled={!deliverable}
                className="gap-2"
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
                className="gap-2"
              >
                <Send aria-hidden="true" className="size-3.5" />
                Send to Main Workspace
              </Button>
              <Link
                href="/"
                className="inline-flex items-center gap-1 px-1 text-xs text-muted-foreground transition hover:text-foreground"
              >
                Open workspace
                <ArrowUpRight aria-hidden="true" className="size-3.5" />
              </Link>
            </div>
            <p aria-live="polite" className="text-xs text-muted-foreground">
              {handoff}
            </p>
          </div>

          {metrics && (
            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3 text-xs text-muted-foreground">
              <span className="rounded-full border border-border bg-elevated px-2 py-0.5">
                {metrics.stepCount} steps
              </span>
              <span className="rounded-full border border-border bg-elevated px-2 py-0.5 font-mono tabular-nums">
                {metrics.promptTokens} prompt tok
              </span>
              <span className="rounded-full border border-border bg-elevated px-2 py-0.5 font-mono tabular-nums">
                {metrics.completionTokens} completion tok
              </span>
              <span className="rounded-full border border-border bg-elevated px-2 py-0.5 font-mono tabular-nums">
                {metrics.averageDurationMs} ms avg
              </span>
              <span className="rounded-full border border-border bg-elevated px-2 py-0.5 font-mono tabular-nums">
                {metrics.elapsedMs} ms wall clock
              </span>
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

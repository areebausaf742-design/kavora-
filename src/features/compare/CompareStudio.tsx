'use client';

import Link from 'next/link';
import { useId, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Timer, Zap } from 'lucide-react';
import { ComparisonAnswer } from '@/features/compare/ComparisonAnswer';
import {
  formatLatency,
  overallScore,
  parseComparisonMarkdown,
  summarizeComparison,
  type ComparisonInsight,
} from '@/features/compare/comparison-markdown';
import {
  BENCHMARK_SCENARIOS,
  getModelLabel,
  type ComparisonModelId,
  type ComparisonResult,
} from '@/features/compare/compare-engine';

const STUDIO_NAV_LINKS: ReadonlyArray<{ href: string; label: string }> = [
  { href: '/', label: 'Workspace' },
  { href: '/compare', label: 'Compare' },
  { href: '/workflows', label: 'Workflows' },
  { href: '/memory', label: 'Memory' },
  { href: '/artifacts', label: 'Artifacts' },
] as const;

const ALL_MODELS: ComparisonModelId[] = ['kavora', 'kavora-pro', 'kavora-light'];

function formatTokens(result: ComparisonResult): number {
  return result.promptTokens + result.completionTokens;
}

function modelProviderLabel(modelId: ComparisonModelId): string {
  if (modelId === 'kavora-pro') return 'Kavora · Deep analysis';
  if (modelId === 'kavora-light') return 'Kavora · Fast and focused';
  return 'Kavora · Balanced reasoning';
}

function durationOf(result: ComparisonResult): number {
  return result.durationMs ?? result.latencyMs;
}

/**
 * Latency chip. Vibrant but token-based, and readable at phone width: the
 * fastest slot earns a success accent, a timed-out slot a danger accent, and
 * everything else stays neutral so the accent keeps its meaning.
 */
function LatencyBadge({ result, fastest }: { result: ComparisonResult; fastest: boolean }) {
  const tone = result.timedOut
    ? 'border-danger/50 bg-danger/10 text-danger'
    : fastest
      ? 'border-success/50 bg-success/10 text-success'
      : 'border-border bg-elevated text-muted-foreground';
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-xs tabular-nums ${tone}`}
    >
      <Timer aria-hidden="true" className="size-3" />
      {formatLatency(durationOf(result))}
    </span>
  );
}

function WinnerBadge({ label, value, pickup }: { label: string; value?: string; pickup?: boolean }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs ${
        pickup
          ? 'border-primary bg-primary text-primary-foreground'
          : 'border-warning/50 bg-warning/10 text-warning'
      }`}
    >
      {pickup ? <Zap aria-hidden="true" className="size-3" /> : null}
      <span className="font-medium">{label}</span>
      {value ? <span className="font-mono tabular-nums opacity-80">{value}</span> : null}
    </span>
  );
}

function primaryStandoutFor(modelId: string, insights: ComparisonInsight[]): ComparisonInsight | undefined {
  const matches = insights.filter((insight) => insight.modelId === modelId);
  return matches.find((insight) => insight.label === 'Fastest') ?? matches[0];
}

function ResultColumn({
  result,
  winner,
  fastest,
  insights,
  onPick,
}: {
  result: ComparisonResult;
  winner: boolean;
  fastest: boolean;
  insights: ComparisonInsight[];
  onPick: (model: ComparisonModelId) => void;
}) {
  const [copied, setCopied] = useState(false);
  const label = getModelLabel(result.modelId);
  const standout = primaryStandoutFor(result.modelId, insights);
  const visuals = useMemo(() => {
    const blocks = parseComparisonMarkdown(result.response);
    const tables = blocks.filter((block) => block.type === 'table').length;
    const images = blocks.filter((block) => block.type === 'image').length;
    return tables + images > 0 ? { tables, images } : undefined;
  }, [result.response]);

  async function copyResponse() {
    try {
      await navigator.clipboard.writeText(result.response);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  return (
    <article
      data-slot="compare-card"
      data-model={result.modelId}
      data-winner={winner ? 'true' : 'false'}
      aria-label={`${label} comparison result`}
      className={`flex min-w-0 flex-col rounded-[var(--radius-lg)] border bg-surface/40 p-4 transition sm:p-5 ${
        winner ? 'border-primary bg-primary/5 ring-1 ring-primary/40' : 'border-border'
      }`}
    >
      <header data-slot="compare-card-header" className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate text-base font-semibold tracking-tight text-foreground sm:text-lg">{label}</h2>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">{modelProviderLabel(result.modelId)}</p>
        </div>
        <div
          data-slot="compare-card-badges"
          className="flex shrink-0 flex-wrap items-center justify-end gap-1.5"
        >
          {winner ? (
            <WinnerBadge label="Picked winner" pickup />
          ) : standout ? (
            <WinnerBadge
              label={standout.label}
              value={standout.label === 'Fastest' ? undefined : String(standout.value)}
            />
          ) : null}
          <LatencyBadge result={result} fastest={fastest} />
        </div>
      </header>

      {result.timedOut && (
        <p role="status" className="mt-3 rounded-[var(--radius-md)] border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
          {result.response}
        </p>
      )}

      <details className="group mt-4 border-y border-border/60 py-2.5">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm text-foreground">
          <span>Reasoning trace</span>
          <span className="text-xs text-muted-foreground group-open:hidden">Show</span>
          <span className="hidden text-xs text-muted-foreground group-open:inline">Hide</span>
        </summary>
        <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground">
          {result.reasoningSteps.map((step, index) => (
            <li key={`${result.modelId}-${index}`}>{step}</li>
          ))}
        </ol>
      </details>

      <div className="flex-1 space-y-3 py-4">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-medium text-foreground">Response</p>
          {visuals && (
            <span data-testid="visual-marker" className="text-xs text-muted-foreground">
              {visuals.tables > 0 ? `${visuals.tables} table${visuals.tables > 1 ? 's' : ''}` : ''}
              {visuals.tables > 0 && visuals.images > 0 ? ' · ' : ''}
              {visuals.images > 0 ? `${visuals.images} image${visuals.images > 1 ? 's' : ''}` : ''}
            </span>
          )}
        </div>
        {!result.timedOut && <ComparisonAnswer content={result.response} />}
      </div>

      <footer className="space-y-3 border-t border-border/60 pt-3">
        <div
          data-slot="compare-card-telemetry"
          className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs tabular-nums text-muted-foreground"
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {result.mode && <Telemetry label="Mode" value={result.mode === 'live' ? 'Live' : 'Synthesizer'} />}
            <Telemetry label="Throughput" value={`${result.tokensPerSecond} tok/s`} />
            <Telemetry label="Tokens" value={String(formatTokens(result))} />
            <Telemetry label="Score" value={String(overallScore(result.scorecard))} />
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Score label="Clarity" score={result.scorecard.clarityScore} />
            <Score label="Depth" score={result.scorecard.depthScore} />
            <Score label="Concise" score={result.scorecard.concisenessScore} />
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={copyResponse}
            className="min-h-9 text-sm text-muted-foreground transition hover:text-foreground"
          >
            {copied ? 'Copied' : 'Copy response'}
          </button>
          <button
            type="button"
            onClick={() => onPick(result.modelId)}
            aria-pressed={winner}
            className="min-h-9 rounded-[var(--radius-md)] bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition hover:bg-primary-hover"
          >
            {winner ? 'Winner selected' : 'Pick winner'}
          </button>
        </div>
      </footer>
    </article>
  );
}

function Telemetry({ label, value }: { label: string; value: string }) {
  return (
    <span className="inline-flex min-w-0 items-baseline gap-1.5">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-mono tabular-nums text-foreground">{value}</span>
    </span>
  );
}

function Score({ label, score }: { label: string; score: number }) {
  return (
    <span>
      <span className="text-foreground">{score}</span> {label}
    </span>
  );
}

/**
 * Slot tabs for phones. One tap brings one model's answer to the top; the cards
 * themselves still stack vertically, so nothing is squeezed into a third of a
 * phone screen. Hidden from `md` up, where all slots are visible side by side.
 */
function SlotTabs({
  models,
  active,
  onSelect,
}: {
  models: ComparisonModelId[];
  active: ComparisonModelId | null;
  onSelect: (model: ComparisonModelId) => void;
}) {
  const groupId = useId();
  return (
    <div className="-mx-4 overflow-x-auto px-4 md:hidden" role="tablist" aria-label="Comparison slots">
      <div className="flex w-max items-center gap-2 pb-1">
        {models.map((model) => {
          const selected = active === model;
          return (
            <button
              key={model}
              type="button"
              role="tab"
              id={`${groupId}-${model}`}
              aria-selected={selected}
              aria-controls={`${groupId}-panel`}
              onClick={() => onSelect(model)}
              className={`min-h-9 whitespace-nowrap rounded-full border px-3 text-sm transition ${
                selected
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border text-muted-foreground hover:text-foreground'
              }`}
            >
              {getModelLabel(model)}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function CompareStudio() {
  const initialScenario = BENCHMARK_SCENARIOS[0]!;
  const [selectedModels, setSelectedModels] = useState<ComparisonModelId[]>(['kavora', 'kavora-pro']);
  const [prompt, setPrompt] = useState(initialScenario.prompt);
  const [activeScenario, setActiveScenario] = useState(initialScenario.id);
  const [results, setResults] = useState<ComparisonResult[]>(initialScenario.results);
  const [winner, setWinner] = useState<ComparisonModelId | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [activeSlot, setActiveSlot] = useState<ComparisonModelId | null>(null);
  const slotRefs = useRef(new Map<ComparisonModelId, HTMLDivElement>());

  const visibleResults = useMemo(
    () =>
      selectedModels
        .map((model) => results.find((result) => result.modelId === model))
        .filter((result): result is ComparisonResult => Boolean(result)),
    [results, selectedModels],
  );

  const insights = useMemo(
    () =>
      summarizeComparison(
        visibleResults.map((result) => ({
          modelId: result.modelId,
          durationMs: durationOf(result),
          scorecard: result.scorecard,
        })),
      ),
    [visibleResults],
  );

  const fastestModel = insights.find((insight) => insight.label === 'Fastest')?.modelId;

  function toggleModel(modelId: ComparisonModelId) {
    setActiveScenario('');
    setWinner(null);
    setActiveSlot(null);
    setSelectedModels((current) => {
      if (current.includes(modelId)) {
        return current.length > 2 ? current.filter((model) => model !== modelId) : current;
      }
      return [...current, modelId];
    });
  }

  function chooseScenario(scenarioId: string) {
    const scenario = BENCHMARK_SCENARIOS.find((item) => item.id === scenarioId);
    if (!scenario) return;
    setActiveScenario(scenario.id);
    setPrompt(scenario.prompt);
    setResults(scenario.results);
    setWinner(null);
    setActiveSlot(null);
    setError('');
  }

  /** Mobile tab: surface the chosen slot first without hiding the others. */
  function focusSlot(model: ComparisonModelId) {
    setActiveSlot(model);
    slotRefs.current.get(model)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  }

  async function runComparison(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!prompt.trim() || running) return;
    setRunning(true);
    setError('');
    setWinner(null);
    setActiveSlot(null);
    setActiveScenario('');
    try {
      const response = await fetch('/api/compare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, models: selectedModels }),
      });
      const payload = (await response.json()) as { results?: ComparisonResult[]; error?: string };
      if (!response.ok || !Array.isArray(payload.results))
        throw new Error(typeof payload.error === 'string' ? payload.error : 'The comparison could not be completed.');
      setResults(payload.results);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The comparison could not be completed.');
    } finally {
      setRunning(false);
    }
  }

  const gridColumns =
    visibleResults.length >= 3 ? 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3' : 'grid-cols-1 md:grid-cols-2';

  return (
    <main className="min-h-dvh bg-background pb-40 text-foreground">
      <header className="border-b border-border/60">
        <div className="mx-auto w-full max-w-screen-2xl px-4 py-6 sm:px-6">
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
              {STUDIO_NAV_LINKS.map((link) => (
                <Link
                  key={link.href}
                  href={link.href}
                  aria-current={link.href === '/compare' ? 'page' : undefined}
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
                aria-label="Kavora Arena · Multi-Model Evaluation"
                className="text-xl font-semibold tracking-tight sm:text-2xl"
              >
                Compare
              </h1>
              <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
                Run one prompt side by side across models and pick the clearest answer.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2" aria-label="Choose models to compare">
              <span className="text-xs text-muted-foreground">Models</span>
              {ALL_MODELS.map((model) => {
                const selected = selectedModels.includes(model);
                return (
                  <button
                    key={model}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => toggleModel(model)}
                    className={`min-h-9 text-sm transition ${selected ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                  >
                    {getModelLabel(model)}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </header>

      <section className="mx-auto w-full max-w-screen-2xl space-y-6 px-4 py-6 sm:px-6">
        <div className="flex flex-col gap-4 border-b border-border/60 pb-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap gap-x-4 gap-y-2" aria-label="Benchmark scenarios">
            {BENCHMARK_SCENARIOS.map((scenario) => (
              <button
                key={scenario.id}
                type="button"
                onClick={() => chooseScenario(scenario.id)}
                aria-pressed={activeScenario === scenario.id}
                className={`min-h-9 text-left text-sm transition ${activeScenario === scenario.id ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
              >
                <span className="mr-1.5 text-xs text-muted-foreground">{scenario.category}</span>
                {scenario.title}
              </button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            <span className="text-foreground">Benchmark prompt</span>
            <span className="mx-2">/</span>
            {activeScenario ? BENCHMARK_SCENARIOS.find((scenario) => scenario.id === activeScenario)?.title : 'Custom evaluation'}
            <span className="mx-2">·</span>
            {selectedModels.length} models in this run
          </p>
        </div>

        {error && (
          <p role="alert" className="rounded-[var(--radius-md)] border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger">
            {error}
          </p>
        )}

        {visibleResults.length > 1 && (
          <SlotTabs models={visibleResults.map((result) => result.modelId)} active={activeSlot} onSelect={focusSlot} />
        )}

        <div
          data-slot="compare-grid"
          data-layout={gridColumns}
          className={`grid items-start gap-4 md:gap-6 lg:gap-8 ${gridColumns}`}
        >
          {[...visibleResults]
            .sort((a, b) => (activeSlot && a.modelId === activeSlot ? -1 : activeSlot && b.modelId === activeSlot ? 1 : 0))
            .map((result) => (
              <div
                key={result.modelId}
                id={`compare-slot-${result.modelId}`}
                ref={(node) => {
                  if (node) slotRefs.current.set(result.modelId, node);
                  else slotRefs.current.delete(result.modelId);
                }}
                className="min-w-0 scroll-mt-4"
              >
                <ResultColumn
                  result={result}
                  winner={winner === result.modelId}
                  fastest={fastestModel === result.modelId}
                  insights={insights}
                  onPick={setWinner}
                />
              </div>
            ))}
          {visibleResults.length === 0 && (
            <p className="text-sm text-muted-foreground">Run a prompt to compare the selected models.</p>
          )}
        </div>
      </section>

      <form
        onSubmit={runComparison}
        className="fixed inset-x-0 bottom-0 z-30 border-t border-border/60 bg-background/95 px-4 py-3 backdrop-blur sm:px-6 sm:py-4"
      >
        <div className="mx-auto flex w-full max-w-screen-2xl flex-col gap-2 sm:flex-row sm:items-end sm:gap-3">
          <label className="min-w-0 flex-1">
            <span className="mb-2 block text-xs text-muted-foreground">Run a prompt across {selectedModels.length} models</span>
            <textarea
              value={prompt}
              onChange={(event) => {
                setPrompt(event.target.value);
                setActiveScenario('');
              }}
              rows={2}
              maxLength={12000}
              placeholder="Ask a question, paste a decision brief, or compare an implementation..."
              className="w-full resize-y rounded-[var(--radius-md)] border border-border bg-surface px-4 py-3 text-sm leading-6 text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </label>
          <button
            type="submit"
            disabled={running || !prompt.trim()}
            className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-[var(--radius-md)] bg-primary px-5 py-3 text-sm font-semibold text-primary-foreground transition hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            {running ? 'Comparing…' : 'Run comparison'} <span aria-hidden="true">↗</span>
          </button>
        </div>
      </form>
    </main>
  );
}

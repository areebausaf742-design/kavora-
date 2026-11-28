'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import {
  BENCHMARK_SCENARIOS,
  getModelLabel,
  type ComparisonModelId,
  type ComparisonResult,
} from '@/features/compare/compare-engine';

const ALL_MODELS: ComparisonModelId[] = ['kavora', 'kavora-pro', 'kavora-light'];

function formatTokens(result: ComparisonResult): number {
  return result.promptTokens + result.completionTokens;
}

function modelDescription(modelId: ComparisonModelId): string {
  if (modelId === 'kavora-pro') return 'Deep analysis';
  if (modelId === 'kavora-light') return 'Fast and focused';
  return 'Balanced reasoning';
}

function ResultColumn({
  result,
  winner,
  onPick,
}: {
  result: ComparisonResult;
  winner: boolean;
  onPick: (model: ComparisonModelId) => void;
}) {
  const [copied, setCopied] = useState(false);
  const label = getModelLabel(result.modelId);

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
    <article className={`flex min-w-0 flex-col rounded-[var(--radius-lg)] border bg-surface ${winner ? 'border-primary' : 'border-border'}`}>
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border p-5">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{modelDescription(result.modelId)}</p>
          <h2 className="mt-1 text-xl font-semibold tracking-tight text-foreground">{label}</h2>
        </div>
        <span className="rounded-full border border-border bg-elevated px-3 py-1 text-xs text-muted-foreground">{winner ? 'Picked winner' : 'Model output'}</span>
      </header>

      <div className="grid grid-cols-3 gap-2 border-b border-border p-4">
        <Telemetry label="Latency" value={`${result.latencyMs} ms`} />
        <Telemetry label="Throughput" value={`${result.tokensPerSecond} tok/s`} />
        <Telemetry label="Total tokens" value={String(formatTokens(result))} />
      </div>

      <details className="group border-b border-border px-5 py-3">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-medium text-foreground">
          <span>Reasoning trace</span>
          <span className="text-xs text-muted-foreground group-open:hidden">Show</span>
          <span className="hidden text-xs text-muted-foreground group-open:inline">Hide</span>
        </summary>
        <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-muted-foreground">
          {result.reasoningSteps.map((step, index) => <li key={`${result.modelId}-${index}`}>{step}</li>)}
        </ol>
      </details>

      <div className="flex-1 space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Response</p>
          <div className="flex flex-wrap gap-2 text-xs tabular-nums">
            <Score label="Clarity" score={result.scorecard.clarityScore} />
            <Score label="Depth" score={result.scorecard.depthScore} />
            <Score label="Concise" score={result.scorecard.concisenessScore} />
          </div>
        </div>
        <div className="whitespace-pre-wrap break-words text-sm leading-7 text-foreground">{result.response}</div>
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border p-4">
        <button type="button" onClick={copyResponse} className="rounded-[var(--radius-md)] border border-border px-3 py-2 text-sm text-muted-foreground transition hover:bg-elevated hover:text-foreground">
          {copied ? 'Copied' : 'Copy response'}
        </button>
        <button type="button" onClick={() => onPick(result.modelId)} className="rounded-[var(--radius-md)] bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition hover:bg-primary-hover">
          {winner ? 'Winner selected' : 'Pick winner'}
        </button>
      </footer>
    </article>
  );
}

function Telemetry({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-[var(--radius-md)] bg-elevated px-3 py-2">
      <p className="truncate text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 truncate font-mono text-sm tabular-nums text-foreground">{value}</p>
    </div>
  );
}

function Score({ label, score }: { label: string; score: number }) {
  return <span className="rounded-full border border-border bg-elevated px-2 py-1 text-muted-foreground"><span className="text-foreground">{score}</span> {label}</span>;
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

  const visibleResults = useMemo(
    () => selectedModels.map((model) => results.find((result) => result.modelId === model)).filter((result): result is ComparisonResult => Boolean(result)),
    [results, selectedModels],
  );

  function toggleModel(modelId: ComparisonModelId) {
    setActiveScenario('');
    setWinner(null);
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
    setError('');
  }

  async function runComparison(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!prompt.trim() || running) return;
    setRunning(true);
    setError('');
    setWinner(null);
    setActiveScenario('');
    try {
      const response = await fetch('/api/compare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, models: selectedModels }),
      });
      const payload = await response.json() as { results?: ComparisonResult[]; error?: string };
      if (!response.ok || !Array.isArray(payload.results)) throw new Error(payload.error || 'The comparison could not be completed.');
      setResults(payload.results);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The comparison could not be completed.');
    } finally {
      setRunning(false);
    }
  }

  return (
    <main className="min-h-screen bg-background pb-40 text-foreground">
      <header className="sticky top-0 z-20 border-b border-border bg-background/95 backdrop-blur">
        <div className="mx-auto flex w-full max-w-screen-2xl flex-col gap-4 px-5 py-4 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex min-w-0 items-center gap-4">
            <Link href="/" aria-label="Back to Kavora workspace" className="grid size-10 shrink-0 place-items-center rounded-full border border-border bg-surface text-lg text-foreground transition hover:bg-elevated">←</Link>
            <div className="min-w-0">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Kavora Arena</p>
              <h1 className="truncate text-lg font-semibold tracking-tight">Kavora Arena · Multi-Model Evaluation</h1>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2" aria-label="Choose models to compare">
            <span className="mr-1 text-xs uppercase tracking-wide text-muted-foreground">Models</span>
            {ALL_MODELS.map((model) => {
              const selected = selectedModels.includes(model);
              return (
                <button key={model} type="button" aria-pressed={selected} onClick={() => toggleModel(model)} className={`rounded-full border px-3 py-2 text-sm transition ${selected ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-surface text-muted-foreground hover:bg-elevated hover:text-foreground'}`}>
                  {getModelLabel(model)}
                </button>
              );
            })}
          </div>
        </div>
      </header>

      <section className="mx-auto w-full max-w-screen-2xl space-y-6 px-5 py-8">
        <div className="flex flex-col justify-between gap-5 lg:flex-row lg:items-end">
          <div>
            <p className="text-sm text-muted-foreground">A controlled side-by-side evaluation</p>
            <h2 className="mt-2 text-3xl font-semibold tracking-tight">One prompt. Distinct perspectives.</h2>
            <p className="mt-2 max-w-2xl text-sm text-muted-foreground">Compare response quality, visible rationale, and runtime telemetry without leaving your workspace.</p>
          </div>
          <div className="flex flex-wrap gap-2" aria-label="Benchmark scenarios">
            {BENCHMARK_SCENARIOS.map((scenario) => (
              <button key={scenario.id} type="button" onClick={() => chooseScenario(scenario.id)} aria-pressed={activeScenario === scenario.id} className={`rounded-full border px-3 py-2 text-sm transition ${activeScenario === scenario.id ? 'border-primary bg-elevated text-foreground' : 'border-border bg-surface text-muted-foreground hover:text-foreground'}`}>
                <span className="mr-2 text-xs text-muted-foreground">{scenario.category}</span>{scenario.title}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-lg)] border border-border bg-surface px-4 py-3">
          <p className="min-w-0 text-sm text-muted-foreground"><span className="font-medium text-foreground">Benchmark prompt</span><span className="mx-2">/</span>{activeScenario ? BENCHMARK_SCENARIOS.find((scenario) => scenario.id === activeScenario)?.title : 'Custom evaluation'}</p>
          <p className="text-xs tabular-nums text-muted-foreground">{selectedModels.length} models in this run</p>
        </div>

        {error && <p role="alert" className="rounded-[var(--radius-md)] border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger">{error}</p>}

        <div className={`grid items-start gap-4 ${visibleResults.length === 3 ? 'xl:grid-cols-3' : 'lg:grid-cols-2'}`}>
          {visibleResults.map((result) => <ResultColumn key={result.modelId} result={result} winner={winner === result.modelId} onPick={setWinner} />)}
          {visibleResults.length === 0 && <div className="rounded-[var(--radius-lg)] border border-border bg-surface p-8 text-sm text-muted-foreground">Run a prompt to compare the selected models.</div>}
        </div>
      </section>

      <form onSubmit={runComparison} className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-background/95 px-5 py-4 backdrop-blur">
        <div className="mx-auto flex w-full max-w-screen-2xl flex-col gap-3 sm:flex-row sm:items-end">
          <label className="min-w-0 flex-1">
            <span className="mb-2 block text-xs font-medium uppercase tracking-wide text-muted-foreground">Run a prompt across {selectedModels.length} models</span>
            <textarea value={prompt} onChange={(event) => { setPrompt(event.target.value); setActiveScenario(''); }} rows={2} maxLength={12000} placeholder="Ask a question, paste a decision brief, or compare an implementation..." className="w-full resize-y rounded-[var(--radius-md)] border border-border bg-surface px-4 py-3 text-sm leading-6 text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
          </label>
          <button type="submit" disabled={running || !prompt.trim()} className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-[var(--radius-md)] bg-primary px-5 py-3 text-sm font-semibold text-primary-foreground transition hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50">
            {running ? 'Comparing…' : 'Run comparison'} <span aria-hidden="true">↗</span>
          </button>
        </div>
      </form>
    </main>
  );
}

'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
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
    <article className="flex min-w-0 flex-col border-t border-border/60 pt-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-foreground">{label}</h2>
          <p className="mt-1 text-xs text-muted-foreground">{modelDescription(result.modelId)}</p>
        </div>
        {winner && <span className="text-xs text-muted-foreground">Picked winner</span>}
      </header>

      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {result.mode && <Telemetry label="Mode" value={result.mode === 'live' ? 'Live' : 'Synthesizer'} />}
        <Telemetry label="Latency" value={`${result.latencyMs} ms`} />
        <Telemetry label="Throughput" value={`${result.tokensPerSecond} tok/s`} />
        <Telemetry label="Total tokens" value={String(formatTokens(result))} />
      </div>

      <details className="group mt-4 border-y border-border/60 py-3">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm text-foreground">
          <span>Reasoning trace</span>
          <span className="text-xs text-muted-foreground group-open:hidden">Show</span>
          <span className="hidden text-xs text-muted-foreground group-open:inline">Hide</span>
        </summary>
        <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-muted-foreground">
          {result.reasoningSteps.map((step, index) => <li key={`${result.modelId}-${index}`}>{step}</li>)}
        </ol>
      </details>

      <div className="flex-1 space-y-4 py-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-medium text-foreground">Response</p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums text-muted-foreground">
            <Score label="Clarity" score={result.scorecard.clarityScore} />
            <Score label="Depth" score={result.scorecard.depthScore} />
            <Score label="Concise" score={result.scorecard.concisenessScore} />
          </div>
        </div>
        <div className="whitespace-pre-wrap break-words text-sm leading-7 text-foreground">{result.response}</div>
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-4">
        <button type="button" onClick={copyResponse} className="text-sm text-muted-foreground transition hover:text-foreground">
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
    <span className="inline-flex min-w-0 items-baseline gap-1.5">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-mono tabular-nums text-foreground">{value}</span>
    </span>
  );
}

function Score({ label, score }: { label: string; score: number }) {
  return <span><span className="text-foreground">{score}</span> {label}</span>;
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
      <header className="border-b border-border/60">
        <div className="mx-auto w-full max-w-screen-2xl px-6 py-6">
          <Link
            href="/"
            aria-label="← Workspace"
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition hover:text-foreground"
          >
            <ArrowLeft aria-hidden="true" className="size-3.5" />
            Workspace
          </Link>
          <div className="mt-6 flex flex-col gap-5 xl:flex-row xl:items-end xl:justify-between">
            <div className="min-w-0">
              <h1 className="text-2xl font-semibold tracking-tight">Kavora Arena · Multi-Model Evaluation</h1>
              <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
                One prompt, distinct perspectives. Compare quality, rationale, and runtime telemetry.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2" aria-label="Choose models to compare">
              <span className="text-xs text-muted-foreground">Models</span>
              {ALL_MODELS.map((model) => {
                const selected = selectedModels.includes(model);
                return (
                  <button key={model} type="button" aria-pressed={selected} onClick={() => toggleModel(model)} className={`text-sm transition ${selected ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'}`}>
                    {getModelLabel(model)}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </header>

      <section className="mx-auto w-full max-w-screen-2xl space-y-8 px-6 py-6">
        <div className="flex flex-col gap-4 border-b border-border/60 pb-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap gap-x-4 gap-y-2" aria-label="Benchmark scenarios">
            {BENCHMARK_SCENARIOS.map((scenario) => (
              <button key={scenario.id} type="button" onClick={() => chooseScenario(scenario.id)} aria-pressed={activeScenario === scenario.id} className={`text-sm transition ${activeScenario === scenario.id ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'}`}>
                <span className="mr-1.5 text-xs text-muted-foreground">{scenario.category}</span>{scenario.title}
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

        {error && <p role="alert" className="rounded-[var(--radius-md)] border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger">{error}</p>}

        <div className={`grid items-start gap-x-8 gap-y-6 ${visibleResults.length === 3 ? 'xl:grid-cols-3' : 'lg:grid-cols-2'}`}>
          {visibleResults.map((result) => <ResultColumn key={result.modelId} result={result} winner={winner === result.modelId} onPick={setWinner} />)}
          {visibleResults.length === 0 && <p className="text-sm text-muted-foreground">Run a prompt to compare the selected models.</p>}
        </div>
      </section>

      <form onSubmit={runComparison} className="fixed inset-x-0 bottom-0 z-30 border-t border-border/60 bg-background/95 px-6 py-4 backdrop-blur">
        <div className="mx-auto flex w-full max-w-screen-2xl flex-col gap-3 sm:flex-row sm:items-end">
          <label className="min-w-0 flex-1">
            <span className="mb-2 block text-xs text-muted-foreground">Run a prompt across {selectedModels.length} models</span>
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

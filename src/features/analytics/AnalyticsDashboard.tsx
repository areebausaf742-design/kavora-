'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Aperture,
  ArrowDownToLine,
  AudioLines,
  Boxes,
  BrainCircuit,
  Cpu,
  FlaskConical,
  Layers3,
  MessagesSquare,
  Radio,
  Search,
  Timer,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import {
  buildTelemetryReport,
  MODEL_REFERENCES,
  modelName,
  workspaceSamples,
  type SessionRow,
  type TelemetryReport,
  type TimeRange,
} from '@/lib/telemetry-analytics';
import { formatCompactTokens } from '@/lib/token-estimator';
import { parseWorkspace, STORAGE_KEY } from '@/lib/workspace-storage';

const NAV = [
  ['Workspace', '/'],
  ['Arena', '/compare'],
  ['Prompts', '/prompts'],
  ['Memory', '/memory'],
  ['Workflows', '/workflows'],
  ['Artifacts', '/artifacts'],
] as const;
const RANGES = { '24h': '24h', '7d': '7d', '30d': '30d', live: 'Live Workspace' } satisfies Record<
  TimeRange,
  string
>;
const SHELL = 'mx-auto w-full max-w-[var(--page-max-width)] px-4 sm:px-6 lg:px-8';
const PANEL = 'min-w-0 rounded-[var(--radius-lg)] border border-border bg-surface';
const EYEBROW = 'font-mono text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground';
const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 3 });
const date = new Intl.DateTimeFormat('en-GB', { month: 'short', day: '2-digit', timeZone: 'UTC' });
const clock = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
});
const modelIcons = { kavora: Cpu, 'kavora-pro': Layers3, 'kavora-light': Zap };

type Observation = { raw: string | null; asOf: number; offline: boolean; blocked: boolean };

// Unlike the workspace editor, the observatory never initializes, updates or repairs storage.
function useObservation() {
  const [frame, setFrame] = useState<Observation | null>(null);
  const refresh = useCallback(() => {
    const state = { asOf: Date.now(), offline: !navigator.onLine };
    try {
      setFrame({ ...state, raw: localStorage.getItem(STORAGE_KEY), blocked: false });
    } catch {
      setFrame({ ...state, raw: null, blocked: true });
    }
  }, []);
  useEffect(() => {
    let mounted = true;
    queueMicrotask(() => {
      if (mounted) refresh();
    });
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY || event.key === null) refresh();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    const timer = window.setInterval(onVisible, 60_000);
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    window.addEventListener('offline', refresh);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      mounted = false;
      window.clearInterval(timer);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
      window.removeEventListener('offline', refresh);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);
  return { frame, refresh };
}

function MetricCard({
  code,
  icon: Icon,
  title,
  value,
  unit,
  note,
}: {
  code: string;
  icon: LucideIcon;
  title: string;
  value: ReactNode;
  unit?: string;
  note: string;
}) {
  return (
    <article aria-label={title} className={`${PANEL} flex flex-col p-5`}>
      <div className="flex items-center justify-between">
        <span className={EYEBROW}>{code}</span>
        <Icon aria-hidden="true" className="text-muted-foreground" />
      </div>
      <p className="mt-5 flex flex-wrap items-baseline gap-2 font-mono text-3xl font-medium tracking-tight tabular-nums">
        {value}
        {unit && <span className="text-sm font-normal text-muted-foreground">{unit}</span>}
      </p>
      <h2 className="mt-2 text-sm font-semibold">{title}</h2>
      <p className="mt-1 text-xs tabular-nums text-muted-foreground">{note}</p>
    </article>
  );
}

function Metrics({ totals: t }: { totals: TelemetryReport['totals'] }) {
  return (
    <section
      aria-label="Key performance indicators"
      className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
    >
      <MetricCard
        code="01 / Context"
        icon={Boxes}
        title="Total Context Tokens"
        value={number.format(t.totalTokens)}
        note={`${formatCompactTokens(t.promptTokens)} prompt · ${formatCompactTokens(t.completionTokens)} completion`}
      />
      <MetricCard
        code="02 / Timing"
        icon={Timer}
        title="Median First-Token Latency"
        value={t.medianFirstTokenMs === null ? '—' : number.format(t.medianFirstTokenMs)}
        unit="ms"
        note={
          t.timedFirstTokens
            ? `P50 across ${t.timedFirstTokens} timed replies`
            : 'First-token timing not recorded'
        }
      />
      <MetricCard
        code="03 / Reasoning"
        icon={BrainCircuit}
        title="Reasoning Depth Index"
        value={t.reasoningDepthIndex?.toFixed(2) ?? '—'}
        unit="steps / reply"
        note={
          t.reasoningUtilizationPct === null
            ? 'No assistant replies'
            : `${number.format(t.reasoningUtilizationPct)}% of replies used reasoning steps`
        }
      />
      <MetricCard
        code="04 / Sessions"
        icon={MessagesSquare}
        title="Active Threads & Artifacts"
        value={
          <>
            {t.activeThreadCount}
            <span className="text-xl text-muted-foreground">/</span>
            {t.artifactCount}
          </>
        }
        note="Nonempty threads / generated artifacts"
      />
    </section>
  );
}

function TokenSignal({ report }: { report: TelemetryReport }) {
  const { series, totals } = report;
  const peak = Math.max(...series.map((b) => b.promptTokens + b.completionTokens));
  const start = series[0].start,
    end = series[series.length - 1].end;
  const axis = end - start <= 86_400_000 ? clock : date;
  return (
    <section aria-labelledby="signal-title" className={`${PANEL} flex flex-col p-5`}>
      <div className="flex items-center justify-between gap-2">
        <span className={EYEBROW}>Token distribution</span>
        <AudioLines aria-hidden="true" className="text-muted-foreground" />
      </div>
      <h2 id="signal-title" className="mt-1 text-xl font-semibold tracking-tight">
        Context signal
      </h2>
      <figure className="my-5">
        <figcaption className="mb-4 flex flex-wrap gap-4 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-2">
            <i className="size-2 rounded-full bg-foreground" />
            Prompt
          </span>
          <span className="inline-flex items-center gap-2">
            <i className="size-2 rounded-full bg-muted-foreground" />
            Completion
          </span>
          <span className="ml-auto font-mono">UTC</span>
        </figcaption>
        <div className="flex gap-2">
          <div
            aria-hidden="true"
            className="flex w-10 shrink-0 flex-col justify-between text-right font-mono text-xs text-muted-foreground"
          >
            <span>{formatCompactTokens(peak)}</span>
            <span>0</span>
          </div>
          <div className="relative h-24 flex-1">
            <div aria-hidden="true" className="absolute inset-0 flex flex-col justify-between">
              {[0, 1, 2, 3].map((line) => (
                <span key={line} className="border-t border-dashed border-border" />
              ))}
            </div>
            <ol
              aria-label="Token series by thread update"
              className="relative flex h-full items-end gap-1 px-1"
            >
              {series.map((b) => {
                const label = `${date.format(b.start)} ${clock.format(b.start)} UTC: ${number.format(b.promptTokens)} prompt, ${number.format(b.completionTokens)} completion tokens`;
                return (
                  <li
                    key={b.start}
                    title={label}
                    className="flex h-full min-w-0 flex-1 flex-col justify-end"
                  >
                    <span className="sr-only">{label}</span>
                    <span
                      className="rounded-t-[var(--radius-sm)] bg-muted-foreground"
                      style={{ height: `${peak ? (b.completionTokens / peak) * 100 : 0}%` }}
                    />
                    <span
                      className="bg-foreground"
                      style={{ height: `${peak ? (b.promptTokens / peak) * 100 : 0}%` }}
                    />
                  </li>
                );
              })}
            </ol>
            {!peak && (
              <p className="absolute inset-0 grid place-items-center text-xs text-muted-foreground">
                No dated token activity
              </p>
            )}
          </div>
        </div>
        <div className="ml-12 mt-2 flex justify-between font-mono text-xs text-muted-foreground">
          <span>{axis.format(start)}</span>
          <span>{axis.format(end)}</span>
        </div>
      </figure>
      <div className="mt-auto flex items-baseline justify-between gap-3 border-t border-border pt-3 text-sm">
        <span className="text-muted-foreground">Context window efficiency</span>
        <strong className="font-mono font-medium tabular-nums">
          {percent.format(totals.contextEfficiencyPct)}%
        </strong>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        Saved tokens as a share of active threads’ combined windows.
      </p>
    </section>
  );
}

function Reading({
  value,
  unit,
  reference,
}: {
  value: number | null;
  unit: string;
  reference: number;
}) {
  const format = (n: number) => `${number.format(n)}${unit === '%' ? '' : ' '}${unit}`;
  return (
    <>
      <span>{value === null ? <span aria-label="Not recorded">—</span> : format(value)}</span>
      {value === null && (
        <small className="block font-sans text-xs text-muted-foreground">
          Ref. {format(reference)}
        </small>
      )}
    </>
  );
}

function ModelMatrix({ report }: { report: TelemetryReport }) {
  return (
    <section aria-labelledby="matrix-title" className={`${PANEL} flex flex-col`}>
      <div className="p-5 pb-3">
        <p className={EYEBROW}>Performance comparison</p>
        <h2 id="matrix-title" className="mt-1 text-xl font-semibold tracking-tight">
          Model Efficiency Matrix
        </h2>
      </div>
      <div
        className="overflow-x-auto px-5"
        role="region"
        aria-label="Scrollable model metrics"
        tabIndex={0}
      >
        <table aria-labelledby="matrix-title" className="w-full text-right text-sm tabular-nums">
          <thead className="border-b border-border text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="py-2 text-left font-medium">
                Model
              </th>
              <th scope="col" className="pl-3 font-medium">
                First token
              </th>
              <th scope="col" className="pl-3 font-medium">
                Throughput
              </th>
              <th scope="col" className="pl-3 font-medium">
                Reasoning accuracy
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {report.models.map((m) => {
              const Icon = modelIcons[m.modelId],
                ref = MODEL_REFERENCES[m.modelId];
              return (
                <tr key={m.modelId}>
                  <th scope="row" className="py-3 text-left font-medium">
                    <div className="flex items-center gap-3">
                      <span className="hidden size-8 shrink-0 place-items-center rounded-[var(--radius-sm)] border border-border bg-elevated sm:grid">
                        <Icon aria-hidden="true" />
                      </span>
                      <span className="whitespace-nowrap">
                        {modelName(m.modelId)}
                        <small className="block text-xs font-normal text-muted-foreground">
                          {m.replyCount} replies
                        </small>
                      </span>
                    </div>
                  </th>
                  <td className="whitespace-nowrap pl-3 font-mono">
                    <Reading value={m.medianFirstTokenMs} unit="ms" reference={ref.firstTokenMs} />
                  </td>
                  <td className="whitespace-nowrap pl-3 font-mono">
                    <Reading
                      value={m.tokensPerSecond}
                      unit="tok/s"
                      reference={ref.tokensPerSecond}
                    />
                  </td>
                  <td className="whitespace-nowrap pl-3 font-mono">
                    <Reading value={m.reasoningAccuracyPct} unit="%" reference={ref.accuracyPct} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mx-5 mt-auto border-t border-border py-3 text-xs text-muted-foreground">
        {report.source === 'benchmark'
          ? 'Synthetic trials. Accuracy is the share of graded replies that passed.'
          : 'Dashes mark unrecorded timing or grades. Ref. values are synthetic, not workspace measurements.'}
      </p>
    </section>
  );
}

const SORTS: Record<string, (a: SessionRow, b: SessionRow) => number> = {
  'Most tokens': (a, b) => b.totalTokens - a.totalTokens,
  'Fewest tokens': (a, b) => a.totalTokens - b.totalTokens,
  'Most recent': (a, b) => (b.updatedAt ?? -Infinity) - (a.updatedAt ?? -Infinity),
  'Thread A–Z': (a, b) => a.title.localeCompare(b.title, 'en'),
};
const PREVIEW_ROWS = 6;

function SessionLedger({ report }: { report: TelemetryReport }) {
  const [query, setQuery] = useState(''),
    [sort, setSort] = useState('Most tokens');
  const [expanded, setExpanded] = useState(false);
  const rows = useMemo(() => {
    const term = query.trim().toLowerCase();
    return report.threads
      .filter((r) =>
        `${r.title} ${modelName(r.modelId)} ${r.modelId ?? ''}`.toLowerCase().includes(term),
      )
      .sort(SORTS[sort]);
  }, [query, sort, report.threads]);
  const visible = expanded ? rows : rows.slice(0, PREVIEW_ROWS);
  return (
    <section aria-labelledby="ledger-title" className={PANEL}>
      <div className="flex flex-wrap items-end justify-between gap-4 p-5">
        <div>
          <p className={EYEBROW}>Session ledger</p>
          <h2 id="ledger-title" className="mt-1 text-xl font-semibold tracking-tight">
            Session Token Breakdown
          </h2>
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Label className="sr-only" htmlFor="session-query">
              Search sessions
            </Label>
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-3 my-auto text-muted-foreground"
            />
            <Input
              type="search"
              id="session-query"
              placeholder="Search threads or models"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="h-10 bg-background pl-10! sm:w-56"
            />
          </div>
          <Label className="sr-only" htmlFor="session-sort">
            Sort sessions
          </Label>
          <select
            id="session-sort"
            value={sort}
            onChange={(e) => setSort(e.target.value)}
            className="h-10 rounded-[var(--radius-sm)] border border-border bg-background px-3 text-sm"
          >
            {Object.keys(SORTS).map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </div>
      </div>
      <div
        className="overflow-x-auto"
        role="region"
        aria-label="Scrollable session metrics"
        tabIndex={0}
      >
        <table aria-labelledby="ledger-title" className="w-full text-right text-sm tabular-nums">
          <thead className="border-y border-border bg-elevated text-xs text-muted-foreground">
            <tr>
              {['Thread', 'Model', 'Prompt', 'Completion', 'Total tokens', 'Updated · UTC'].map(
                (col, i) => (
                  <th
                    key={col}
                    scope="col"
                    className={`whitespace-nowrap px-5 py-3 font-medium ${i < 2 ? 'text-left' : ''}`}
                  >
                    {col}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {visible.map((r) => (
              <tr key={r.id} className="hover:bg-elevated">
                <th
                  scope="row"
                  className="min-w-40 max-w-[var(--tooltip-max-width)] break-words px-5 py-4 text-left font-medium"
                >
                  {r.title}
                </th>
                <td className="whitespace-nowrap px-5 py-3 text-left">
                  <span className="rounded-[var(--pill-radius)] border border-border px-2 py-1 text-xs text-muted-foreground">
                    {modelName(r.modelId)}
                  </span>
                </td>
                <td className="px-5 py-3 font-mono text-muted-foreground">
                  {number.format(r.promptTokens)}
                </td>
                <td className="px-5 py-3 font-mono text-muted-foreground">
                  {number.format(r.completionTokens)}
                </td>
                <td className="px-5 py-3 font-mono font-medium">{number.format(r.totalTokens)}</td>
                <td className="whitespace-nowrap px-5 py-3 text-xs text-muted-foreground">
                  {r.updatedAt === null ? (
                    'Undated'
                  ) : (
                    <time dateTime={new Date(r.updatedAt).toISOString()}>
                      {date.format(r.updatedAt)} · {clock.format(r.updatedAt)}
                    </time>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && (
        <div className="space-y-2 p-6 text-center text-sm" role="status">
          {report.threads.length ? (
            <>
              <p>No sessions match your search.</p>
              <Button variant="link" size="sm" onClick={() => setQuery('')}>
                Clear search
              </Button>
            </>
          ) : report.range === 'live' ? (
            <>
              <p>No saved threads yet.</p>
              <Link className="text-muted-foreground underline" href="/">
                Start a conversation in Workspace
              </Link>
            </>
          ) : (
            <p>
              No threads were updated in this time range. Try a longer window or Live Workspace.
            </p>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-5 py-3 text-xs text-muted-foreground">
        <span aria-live="polite" className="font-mono tabular-nums">
          Showing {visible.length} of {rows.length} threads
        </span>
        {rows.length > PREVIEW_ROWS && (
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? 'Show fewer' : 'Show all threads'}
          </Button>
        )}
      </div>
    </section>
  );
}

export interface ServerTelemetrySummary {
  latencyMs: { p50: number; p95: number; p99: number };
  circuits: Record<string, { state: string }>;
  tokens: { prompt: number; completion: number };
}
export function summarizeServerTelemetry(value: unknown): ServerTelemetrySummary | null {
  if (!value || typeof value !== 'object') return null;
  const data = value as ServerTelemetrySummary;
  if (
    !data.latencyMs ||
    !data.tokens ||
    !data.circuits ||
    typeof data.circuits !== 'object' ||
    Array.isArray(data.circuits)
  )
    return null;
  if (
    ![
      data.latencyMs.p50,
      data.latencyMs.p95,
      data.latencyMs.p99,
      data.tokens.prompt,
      data.tokens.completion,
    ].every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)
  )
    return null;
  if (
    !Object.values(data.circuits).every(
      (c) => c && ['CLOSED', 'OPEN', 'HALF_OPEN'].includes(c.state),
    )
  )
    return null;
  return { latencyMs: data.latencyMs, tokens: data.tokens, circuits: data.circuits };
}

export function AnalyticsDashboard() {
  const [serverTelemetry, setServerTelemetry] = useState<ServerTelemetrySummary | null>(null);
  useEffect(() => {
    if (typeof fetch !== 'function') return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch('/api/telemetry', {
          signal: controller.signal,
          cache: 'no-store',
        });
        const summary = response.ok ? summarizeServerTelemetry(await response.json()) : null;
        if (!controller.signal.aborted) setServerTelemetry(summary);
      } catch {
        /* Existing workspace analytics remain available offline. */
      }
    })();
    return () => controller.abort();
  }, []);
  const [range, setRange] = useState<TimeRange>('7d');
  const [exportNotice, setExportNotice] = useState('');
  const { frame, refresh } = useObservation();
  const raw = frame?.raw ?? null;
  const workspace = useMemo(() => (raw === null ? null : parseWorkspace(raw)), [raw]);
  const samples = useMemo(() => workspaceSamples(workspace), [workspace]);
  const unreadable = frame?.blocked || (raw !== null && !workspace);
  const asOf = frame?.asOf;
  const report = useMemo(
    () => (asOf === undefined || unreadable ? null : buildTelemetryReport(samples, range, asOf)),
    [samples, range, asOf, unreadable],
  );

  function exportReport() {
    if (!report) return;
    try {
      const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      try {
        link.href = url;
        link.download = `kavora-telemetry-${report.source}-${range}-${report.asOf.slice(0, 10)}.json`;
        document.body.append(link);
        link.click();
        setExportNotice('Telemetry JSON download started.');
      } finally {
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 0);
      }
    } catch {
      setExportNotice(
        'Download unavailable. Try exporting again in a browser that allows downloads.',
      );
    }
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header>
        <div className="border-b border-border bg-surface">
          <div
            className={`${SHELL} flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3`}
          >
            <div className="flex items-center gap-2">
              <span className="grid size-8 place-items-center rounded-[var(--radius-sm)] bg-primary text-primary-foreground">
                <Aperture aria-hidden="true" className="size-5!" />
              </span>
              <span className="text-lg font-semibold tracking-tight">Kavora</span>
              <span className="mx-1 text-muted-foreground" aria-hidden="true">
                /
              </span>
              <span aria-current="page" className="text-sm text-muted-foreground">
                Observatory
              </span>
            </div>
            <nav
              aria-label="Workspace navigation"
              className="order-last flex w-full flex-wrap gap-x-4 lg:order-none lg:w-auto"
            >
              {NAV.map(([name, href]) => (
                <Link
                  key={href}
                  href={href}
                  className="inline-flex min-h-11 items-center text-sm text-muted-foreground hover:text-foreground"
                >
                  {name}
                </Link>
              ))}
            </nav>
            <span className="inline-flex items-center gap-2 rounded-[var(--pill-radius)] border border-border px-3 py-1 font-mono text-xs">
              <i className="size-2 rounded-full bg-muted-foreground" />
              {frame?.offline ? 'Offline · local' : 'Local only'}
            </span>
          </div>
        </div>
        <div className={`${SHELL} pt-8 sm:pt-10`}>
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className={`${EYEBROW} flex items-center gap-2`}>
                <span className="w-6 border-t border-muted-foreground" />
                Workspace intelligence
              </p>
              <h1
                aria-label="Kavora Observatory · Performance & Token Telemetry"
                className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl"
              >
                Kavora Observatory<span className="sr-only"> · </span>
                <span className="mt-2 block text-base font-normal tracking-normal text-muted-foreground">
                  Performance &amp; Token Telemetry
                </span>
              </h1>
            </div>
            <div>
              <Button
                onClick={exportReport}
                disabled={!report}
                className="gap-2 rounded-[var(--radius-sm)]! bg-primary! px-4 text-primary-foreground! hover:bg-primary-hover!"
              >
                <ArrowDownToLine aria-hidden="true" />
                Export Telemetry JSON
              </Button>
              {exportNotice && (
                <p role="status" className="mt-1 text-xs text-muted-foreground">
                  {exportNotice}
                </p>
              )}
            </div>
          </div>
          <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-border py-4">
            <div
              role="group"
              aria-label="Time range"
              className="inline-flex flex-wrap items-center gap-1 rounded-[var(--pill-radius)] border border-border bg-surface p-1"
            >
              {(Object.keys(RANGES) as TimeRange[]).map((key) => (
                <Button
                  key={key}
                  size="sm"
                  variant="ghost"
                  aria-pressed={range === key}
                  onClick={() => {
                    setRange(key);
                    setExportNotice('');
                  }}
                  className={`rounded-[var(--pill-radius)]! px-3 text-xs! ${range === key ? 'bg-primary! text-primary-foreground! hover:bg-primary-hover!' : 'text-muted-foreground! hover:bg-elevated! hover:text-foreground!'}`}
                >
                  {RANGES[key]}
                </Button>
              ))}
            </div>
            {report && (
              <div
                className="flex flex-wrap items-center gap-3 font-mono text-xs text-muted-foreground"
                role="status"
              >
                <span className="inline-flex items-center gap-2 text-foreground">
                  {report.source === 'benchmark' ? (
                    <FlaskConical aria-hidden="true" />
                  ) : (
                    <Radio aria-hidden="true" />
                  )}
                  {report.source === 'benchmark'
                    ? 'Synthetic benchmark series'
                    : 'Workspace snapshot'}
                </span>
                <time dateTime={report.asOf}>{clock.format(new Date(report.asOf))} UTC</time>
              </div>
            )}
          </div>
        </div>
      </header>
      <main className={`${SHELL} space-y-4 pb-10`}>
        <section aria-label="Server orchestrator telemetry" className={`${PANEL} space-y-2 p-5`}>
          <h2 className="text-sm font-semibold text-foreground">
            Server Orchestrator Telemetry (p50 / p95 / p99 &amp; Circuit Breakers)
          </h2>
          {serverTelemetry ? (
            <>
              <p className="font-mono text-xs text-muted-foreground">
                p50 {number.format(serverTelemetry.latencyMs.p50)} ms / p95{' '}
                {number.format(serverTelemetry.latencyMs.p95)} ms / p99{' '}
                {number.format(serverTelemetry.latencyMs.p99)} ms
              </p>
              <p className="text-xs text-muted-foreground">
                Prompt tokens: {serverTelemetry.tokens.prompt} · Completion tokens:{' '}
                {serverTelemetry.tokens.completion}
              </p>
              <ul className="flex flex-wrap gap-3 text-xs text-foreground">
                {Object.entries(serverTelemetry.circuits).map(([provider, circuit]) => (
                  <li key={provider}>
                    {provider}: {circuit.state}
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">
                Process-local snapshot · bounded execution history
              </p>
            </>
          ) : (
            <p className="text-xs text-muted-foreground">
              Server telemetry unavailable or loading. Workspace analytics remain available.
            </p>
          )}
        </section>
        {unreadable ? (
          <section role="alert" className={`${PANEL} space-y-3 p-6`}>
            <h2 className="font-semibold">Workspace storage is unreadable</h2>
            <p className="text-sm text-muted-foreground">
              No data was changed. Restore access to your local workspace, then retry.
            </p>
            <Button variant="outline" onClick={refresh}>
              Retry reading workspace
            </Button>
          </section>
        ) : report ? (
          <>
            <Metrics totals={report.totals} />
            <div className="grid gap-4 lg:grid-cols-12">
              <div className="grid min-w-0 lg:col-span-5">
                <TokenSignal report={report} />
              </div>
              <div className="grid min-w-0 lg:col-span-7">
                <ModelMatrix report={report} />
              </div>
            </div>
            <SessionLedger report={report} />
            <footer className="flex flex-wrap justify-between gap-2 border-t border-border pt-4 text-xs text-muted-foreground">
              <p>
                {report.source === 'benchmark'
                  ? 'Illustrative benchmarks, separate from your workspace.'
                  : 'Workspace tokens estimate saved context, not provider billing.'}
              </p>
              <p>Windows use the last update to each thread.</p>
            </footer>
          </>
        ) : (
          <div
            role="status"
            aria-label="Reading local workspace"
            className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
          >
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-24" />
            ))}
          </div>
        )}
      </main>
    </div>
  );
}

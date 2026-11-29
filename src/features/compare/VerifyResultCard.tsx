'use client';

import { AlertTriangle, CircleCheck, Timer } from 'lucide-react';
import { formatLatency } from '@/features/compare/comparison-markdown';

/**
 * Structured verification outcome as `/api/providers/verify` returns it.
 * `durationMs`/`checkedAt` are new; both are optional so older payloads and the
 * in-browser `verifyConnection` result render unchanged.
 */
export interface VerifySummary {
  valid: boolean;
  provider: string;
  mode: 'live-cloud' | 'server-env' | 'local-fallback';
  message: string;
  latencyMs: number;
  durationMs?: number;
  checkedAt?: string;
}

const MODE_LABEL: Record<VerifySummary['mode'], string> = {
  'live-cloud': 'Live cloud',
  'server-env': 'Server key',
  'local-fallback': 'Local fallback',
};

function verdictLabel(result: VerifySummary): string {
  if (result.valid) return 'Verified';
  if (result.mode === 'server-env') return 'Degraded';
  return 'Failed';
}

function confidenceLabel(result: VerifySummary): string {
  if (!result.valid) return 'Low';
  if (result.mode === 'live-cloud') return 'High';
  if (result.mode === 'server-env') return 'Medium';
  return 'Fallback';
}

/**
 * One verification result, responsive by construction: warm-monochrome surface
 * tokens match `CompareStudio`, the verdict and latency chips wrap cleanly on
 * narrow viewports, and the evidence hierarchy separates Claim, Verdict,
 * Evidence, Source, and Confidence.
 */
export function VerifyResultCard({
  result,
  className = '',
}: {
  result: VerifySummary;
  className?: string;
}) {
  const latency = result.durationMs ?? result.latencyMs;
  const verdict = verdictLabel(result);
  const confidence = confidenceLabel(result);
  const verdictTone = result.valid
    ? 'border-success/40 bg-success/10 text-success'
    : result.mode === 'server-env'
      ? 'border-warning/40 bg-warning/10 text-warning'
      : 'border-danger/40 bg-danger/10 text-danger';
  const iconTone = result.valid
    ? 'text-success'
    : result.mode === 'server-env'
      ? 'text-warning'
      : 'text-danger';
  const Icon = result.valid ? CircleCheck : AlertTriangle;

  return (
    <section
      aria-label={`${result.provider} verification result`}
      data-testid="verify-result"
      data-valid={result.valid ? 'true' : 'false'}
      className={`flex min-w-0 flex-col gap-3 rounded-[var(--radius-md)] border border-[var(--hairline)] bg-[var(--surface)] p-3.5 text-[var(--text)] ${className}`}
    >
      <header className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          <Icon aria-hidden="true" className={`mt-0.5 size-4 shrink-0 ${iconTone}`} />
          <div className="min-w-0">
            <p className="text-xs text-[var(--text-muted)]">Claim</p>
            <p className="truncate text-sm font-medium capitalize text-[var(--text)]">
              {result.provider}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <span
            data-slot="verify-verdict"
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium ${verdictTone}`}
          >
            <span className="font-normal opacity-80">Verdict</span>
            <span>{verdict}</span>
          </span>
          <p className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--hairline)] bg-[var(--elevated)] px-2 py-0.5 font-mono text-xs tabular-nums text-[var(--text-muted)]">
            <Timer aria-hidden="true" className="size-3" />
            {formatLatency(latency)}
          </p>
        </div>
      </header>

      <div
        data-slot="verify-evidence"
        className="min-w-0 rounded-[var(--radius-sm)] border border-[var(--hairline)] bg-[var(--elevated)] px-3 py-2"
      >
        <p className="text-xs text-[var(--text-muted)]">Evidence</p>
        <p className="mt-0.5 break-words text-xs leading-5 text-[var(--text)]">{result.message}</p>
      </div>

      <dl className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-[var(--hairline)] pt-2.5 text-xs">
        <div className="inline-flex items-center gap-1.5">
          <dt className="text-[var(--text-muted)]">Source</dt>
          <dd className="rounded-full border border-[var(--hairline)] bg-[var(--elevated)] px-2 py-0.5 text-xs font-medium text-[var(--text)]">
            {MODE_LABEL[result.mode]}
          </dd>
        </div>
        <div className="inline-flex items-center gap-1.5">
          <dt className="text-[var(--text-muted)]">Confidence</dt>
          <dd className="font-mono tabular-nums text-[var(--text)]">{confidence}</dd>
        </div>
      </dl>
    </section>
  );
}

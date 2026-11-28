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

/**
 * One verification result, responsive by construction: the status pill and the
 * latency chip wrap onto their own line on phones instead of overflowing, and
 * the message uses full width below them.
 */
export function VerifyResultCard({
  result,
  className = '',
}: {
  result: VerifySummary;
  className?: string;
}) {
  const latency = result.durationMs ?? result.latencyMs;
  const tone = result.valid
    ? 'border-success/40 bg-success/10 text-success'
    : result.mode === 'server-env'
      ? 'border-warning/40 bg-warning/10 text-warning'
      : 'border-danger/40 bg-danger/10 text-danger';
  const Icon = result.valid ? CircleCheck : AlertTriangle;

  return (
    <section
      aria-label={`${result.provider} verification result`}
      data-testid="verify-result"
      data-valid={result.valid ? 'true' : 'false'}
      className={`flex min-w-0 flex-col gap-2 rounded-[var(--radius-md)] border px-3 py-2.5 sm:flex-row sm:items-start sm:justify-between sm:gap-3 ${tone} ${className}`}
    >
      <div className="flex min-w-0 items-start gap-2">
        <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <div className="min-w-0 space-y-1">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-medium">
            <span className="capitalize">{result.provider}</span>
            <span className="rounded-full border border-current px-1.5 py-0.5 text-[0.6875rem] uppercase tracking-wide">
              {MODE_LABEL[result.mode]}
            </span>
          </p>
          <p className="break-words text-xs leading-5 text-muted-foreground">{result.message}</p>
        </div>
      </div>
      <p className="flex shrink-0 items-center gap-1 font-mono text-xs tabular-nums sm:pt-0.5">
        <Timer aria-hidden="true" className="size-3.5" />
        {formatLatency(latency)}
      </p>
    </section>
  );
}

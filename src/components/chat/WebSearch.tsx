'use client';
import { useId, useState } from 'react';
import { ChevronDown, ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui';
import { formatPublishedAt, safeSourceUrl, sourceAnchorId } from '@/lib/web-search-client';
import type { SearchState, WebSearchErrorCode, WebSource } from '@/types/web-search';

const ERROR_HINTS: Partial<Record<WebSearchErrorCode, string>> = {
  empty: 'Rephrase the question, or turn off Web Search to answer without live sources.',
  not_configured: 'Turn off Web Search to chat without live sources.',
  rate_limited: 'Wait a moment before trying again.',
  quota_exhausted: 'Turn off Web Search to chat without live sources until the quota resets.',
  timeout: 'The provider was slow. Try again in a moment.',
};

/**
 * Non-blocking progress line for an in-flight search. The reserved min-height
 * keeps the message from jumping when the line appears and disappears.
 */
export function SearchStatusLine({
  status,
  sourceCount,
}: {
  status: 'searching' | 'synthesizing';
  sourceCount: number;
}) {
  const label =
    status === 'searching'
      ? 'Searching the web…'
      : `Analyzing ${sourceCount} ${sourceCount === 1 ? 'source' : 'sources'} and drafting a grounded answer…`;
  return (
    <div className="search-status" role="status" data-status={status}>
      <span className="search-status-dot" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

/** Concise failure notice with a retry action. The user's prompt stays in the thread. */
export function SearchErrorNotice({
  error,
  busy,
  onRetry,
}: {
  error: NonNullable<SearchState['error']>;
  busy: boolean;
  /** Omitted when the failure cannot be fixed by retrying (for example, an invalid query). */
  onRetry?: () => void;
}) {
  const hint = ERROR_HINTS[error.code];
  return (
    <div className="search-error" role="alert">
      <div className="search-error-copy">
        <p>{error.message}</p>
        {hint && <p className="search-error-hint">{hint}</p>}
      </div>
      {onRetry && (
        <Button className="text-action primary" disabled={busy} onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

/** Privacy-preserving favicon URL served by the local proxy. */
export function faviconUrl(domain: string): string {
  return `/api/favicon?domain=${encodeURIComponent(domain)}`;
}

/**
 * Compact source stack: a small summary trigger with overlapping domain
 * favicons expands into single-column rows. The snippet disclosure appears
 * once as a quiet footer inside the expanded panel.
 */
export function SourceList({ messageId, sources }: { messageId: string; sources: WebSource[] }) {
  const [expanded, setExpanded] = useState(true);
  const panelId = useId();
  const visible = sources.flatMap((source, index) => {
    const href = safeSourceUrl(source.url);
    return href ? [{ source, href, number: index + 1 }] : [];
  });
  if (visible.length === 0) return null;
  const preview = visible.slice(0, 4);
  return (
    <section aria-label="Sources" data-testid="source-list" className="mt-4">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setExpanded((value) => !value)}
        className="inline-flex h-7 items-center gap-2 rounded-full border border-[var(--hairline)] bg-[var(--surface)] px-2 text-xs font-medium text-[var(--text)] hover:bg-[var(--elevated)]"
      >
        <span aria-hidden="true" className="flex -space-x-1">
          {preview.map(({ source, number }) => (
            <img
              key={`${number}-${source.domain}`}
              src={faviconUrl(source.domain)}
              alt=""
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              className="h-5 w-5 rounded-full ring-1 ring-[var(--bg)]"
            />
          ))}
        </span>
        <span className="text-xs font-medium">
          {visible.length} {visible.length === 1 ? 'source' : 'sources'}
        </span>
        <ChevronDown
          aria-hidden="true"
          className={`size-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`}
        />
      </button>
      <div
        id={panelId}
        hidden={!expanded}
        className={`mt-2 flex-col gap-1 ${expanded ? 'flex' : 'hidden'}`}
      >
        <ol className="flex flex-col gap-1">
          {visible.map(({ source, href, number }) => {
            const date = formatPublishedAt(source.publishedAt);
            const subtitle = date ? `${source.domain} · ${date}` : source.domain;
            return (
              <li key={`${number}-${href}`}>
                <a
                  id={sourceAnchorId(messageId, number)}
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`${source.title}, ${source.domain}. Opens in a new tab.`}
                  title={`${source.title} — ${source.domain}`}
                  className="flex h-14 items-center gap-3 rounded-xl border border-[var(--hairline)] bg-[var(--surface)] px-3 hover:bg-[var(--elevated)]"
                >
                  <img
                    src={faviconUrl(source.domain)}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    className="h-6 w-6 shrink-0 rounded-full ring-1 ring-[var(--bg)]"
                  />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="line-clamp-1 text-sm font-medium text-[var(--text)]">
                      {source.title}
                    </span>
                    <span className="line-clamp-1 text-xs text-[var(--text-muted)]">
                      {subtitle}
                    </span>
                    {source.snippet && (
                      <span className="line-clamp-1 text-xs text-[var(--text-muted)]">
                        {source.snippet}
                      </span>
                    )}
                  </span>
                  <ExternalLink
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-[var(--text-muted)]"
                  />
                </a>
              </li>
            );
          })}
        </ol>
        <p className="mt-1 text-xs text-[var(--text-muted)]">
          Built from search result snippets. The pages themselves were not opened or verified.
        </p>
      </div>
    </section>
  );
}

/**
 * Turn `[n]` markers that point at real sources into in-page citation links.
 * Code spans, fenced code, and existing Markdown links are left untouched.
 */
export function linkCitations(markdown: string, messageId: string, sourceCount: number): string {
  if (sourceCount <= 0) return markdown;
  return markdown
    .split(/(```[\s\S]*?```|`[^`\n]*`)/g)
    .map((part, index) => {
      if (index % 2 === 1) return part;
      return part.replace(/\[(\d{1,2})\](?!\()/g, (match, digits: string) => {
        const number = Number(digits);
        if (number < 1 || number > sourceCount) return match;
        return `[${number}](#${sourceAnchorId(messageId, number)})`;
      });
    })
    .join('');
}

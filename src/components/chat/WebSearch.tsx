'use client';
import { ExternalLink } from 'lucide-react';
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

/**
 * Source cards for a search answer. Every link is re-validated here, and the
 * note states plainly that only search snippets were used.
 */
export function SourceList({ messageId, sources }: { messageId: string; sources: WebSource[] }) {
  const visible = sources.flatMap((source, index) => {
    const href = safeSourceUrl(source.url);
    return href ? [{ source, href, number: index + 1 }] : [];
  });
  if (visible.length === 0) return null;
  return (
    <section className="source-list" aria-label="Sources">
      <h3 className="source-list-title">Sources</h3>
      <ol className="source-grid">
        {visible.map(({ source, href, number }) => {
          const date = formatPublishedAt(source.publishedAt);
          return (
            <li key={`${number}-${href}`} className="source-item">
              <a
                id={sourceAnchorId(messageId, number)}
                className="source-card"
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`${source.title}, ${source.domain}. Opens in a new tab.`}
              >
                <span className="source-index" aria-hidden="true">
                  {number}
                </span>
                <span className="source-body">
                  <span className="source-meta">
                    {source.domain}
                    {date ? ` · ${date}` : ''}
                  </span>
                  <span className="source-title">{source.title}</span>
                  {source.snippet && <span className="source-snippet">{source.snippet}</span>}
                </span>
                <ExternalLink className="source-link-icon" aria-hidden="true" />
              </a>
            </li>
          );
        })}
      </ol>
      <p className="source-note">
        Built from search result snippets. The pages themselves were not opened or verified.
      </p>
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

'use client';
import '@/styles/deep-research.css';
import { memo, useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Ban,
  Check,
  ChevronDown,
  ExternalLink,
  HelpCircle,
  LoaderCircle,
  Quote,
  ShieldCheck,
  Square,
  Microscope,
} from 'lucide-react';
import { faviconUrl } from './WebSearch';
import {
  RESEARCH_SYNTHESIS_INTERRUPTED_MESSAGE,
  RESEARCH_SYNTHESIS_UNAVAILABLE_MESSAGE,
  safeDeepResearchUrl,
  type ResearchState,
  type VerifiedClaim,
} from '@/types/deep-research';
import { DEEP_RESEARCH_STATUS_LABELS } from '@/lib/deep-research-client';

/**
 * Live elapsed time for an in-flight run. Deep Research legitimately takes a
 * minute or more; a ticking clock reassures the user that the run is alive even
 * between two SSE heartbeats.
 */
function useElapsedResearchTime(research: ResearchState, active: boolean): string | null {
  const startedAt = research.startedAt ? Date.parse(research.startedAt) : Number.NaN;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active || !Number.isFinite(startedAt)) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [active, startedAt]);
  if (!active || !Number.isFinite(startedAt)) return null;
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1_000));
  if (seconds < 1) return null;
  const minutes = Math.floor(seconds / 60);
  return minutes > 0 ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

/** Formats when a source page was fetched, locale-stable enough for SSR + hydration. */
function formatRetrieved(iso: string): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return '';
  return new Intl.DateTimeFormat('en', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'UTC',
  }).format(new Date(time));
}

/** Formats a provider publication date without substituting the retrieval time. */
function formatPublished(iso: string | undefined): string {
  if (!iso) return '';
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return '';
  return new Intl.DateTimeFormat('en', {
    dateStyle: 'medium',
    timeZone: 'UTC',
  }).format(new Date(time));
}

const hopLabel = (research: ResearchState): string => {
  if (research.status === 'complete') return 'Research complete';
  if (research.status === 'partial') return 'Brief incomplete';
  if (research.status === 'error') return 'Research interrupted';
  return research.hopLabel ?? DEEP_RESEARCH_STATUS_LABELS[research.status] ?? 'Deep research';
};

/**
 * A retry re-runs the whole research run, which is only meaningful when the
 * failure was transient (timeout, network, provider error). A malformed query
 * or a missing provider needs the user to change something first.
 */
function isRetryableResearchError(code: string | undefined): boolean {
  if (!code) return true;
  return !['invalid_query', 'not_configured', 'rate_limited', 'quota_exhausted'].includes(code);
}

export const DeepResearchPanel = memo(function DeepResearchPanel({
  research,
  busy,
  onBanDomain,
  onAddHint,
  onSkipBranch,
  onStopEarly,
  onRetry,
}: {
  research: ResearchState;
  busy: boolean;
  onBanDomain: (domain: string) => void;
  onAddHint: (hint: string) => void;
  onSkipBranch: (subQueryId: string) => void;
  onStopEarly: () => void;
  /** Re-runs the same research prompt. Omitted when retry is impossible. */
  onRetry?: () => void;
}) {
  const [hintDraft, setHintDraft] = useState('');
  const inFlight =
    research.status === 'planning' ||
    research.status === 'running' ||
    research.status === 'verifying' ||
    research.status === 'synthesizing';
  const elapsedLabel = useElapsedResearchTime(research, inFlight);
  const domains = research.domains ?? [];
  const subQueries = research.subQueries ?? [];
  const banned = research.bannedDomains ?? [];
  const hints = research.hints ?? [];

  const submitHint = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const hint = hintDraft.replace(/\s+/g, ' ').trim();
      if (hint.length >= 3) {
        onAddHint(hint);
        setHintDraft('');
      }
    },
    [hintDraft, onAddHint],
  );

  if (!inFlight) {
    if (research.status === 'partial') {
      // A brief exists but the model stopped before finishing it. Say so; never
      // render this as a completed research report.
      const sources = research.sources ?? [];
      const metadata = [
        `${research.sourcesRead ?? sources.length} sources read`,
        `${research.searchesUsed ?? 0} searches`,
        'synthesis cut short',
      ];
      return (
        <section
          className="kv-dr-partial"
          data-testid="deep-research-partial"
          role="status"
          aria-live="polite"
        >
          <div className="kv-dr-error-head">
            <AlertTriangle aria-hidden="true" />
            <span>{RESEARCH_SYNTHESIS_INTERRUPTED_MESSAGE}</span>
          </div>
          <p className="kv-dr-error-meta">
            The model stopped before finishing the brief. Everything above is genuinely from the
            fetched sources, but sections may be missing or cut off.
          </p>
          <p className="kv-dr-error-metadata">{metadata.slice(0, 2).join(' · ')}</p>
        </section>
      );
    }
    if (research.status === 'error') {
      const sources = research.sources ?? [];
      const metadata = [
        `${research.sourcesRead ?? sources.length} sources read`,
        `${research.searchesUsed ?? 0} searches`,
      ];
      if (research.stoppedEarly) metadata.push('stopped early');
      return (
        <section
          className="kv-dr-error"
          data-testid="deep-research-error"
          role="alert"
          aria-live="assertive"
        >
          <div className="kv-dr-error-head">
            <AlertTriangle aria-hidden="true" />
            <span>{research.error?.message ?? RESEARCH_SYNTHESIS_UNAVAILABLE_MESSAGE}</span>
          </div>
          <p className="kv-dr-error-meta">
            No live model wrote a brief, so nothing here is presented as a completed research
            result. The searches below did run; their sources are kept so the run is not lost.
          </p>
          <p className="kv-dr-error-metadata">{metadata.join(' · ')}</p>
          {onRetry && isRetryableResearchError(research.error?.code) && (
            <button type="button" className="kv-dr-retry" onClick={onRetry} disabled={busy}>
              Try again
            </button>
          )}
          {sources.length > 0 && (
            <ul className="kv-dr-error-sources" aria-label="Raw research sources">
              {sources.map((source) => {
                const href = safeDeepResearchUrl(source.url);
                return (
                  <li key={`${source.url}-${source.title}`}>
                    {href ? (
                      <a href={href} target="_blank" rel="noopener noreferrer">
                        {source.title || source.domain}
                        <ExternalLink aria-hidden="true" />
                      </a>
                    ) : (
                      <span>{source.title || source.domain}</span>
                    )}
                    <span className="kv-dr-error-domain">{source.domain}</span>
                    {source.publishedAt && (
                      <span className="kv-dr-error-date">
                        Published {formatPublished(source.publishedAt)}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      );
    }
    if (research.status !== 'complete') return null;
    const parts = [
      `${research.sourcesRead ?? research.sources?.length ?? 0} sources read`,
      `${research.searchesUsed ?? 0} searches`,
    ];
    if (research.stoppedEarly) parts.push('stopped early');
    if ((research.conflictCount ?? 0) > 0)
      parts.push(`${research.conflictCount} conflict${research.conflictCount === 1 ? '' : 's'}`);
    if ((research.unverifiedCount ?? 0) > 0) parts.push(`${research.unverifiedCount} unverified`);
    return (
      <div className="kv-dr-summary" data-testid="deep-research-summary" role="status">
        <Microscope aria-hidden="true" />
        <span>Deep research · {parts.join(' · ')}</span>
      </div>
    );
  }

  return (
    <section
      className="kv-dr-panel"
      data-testid="deep-research-panel"
      aria-label="Deep research progress"
      aria-live="polite"
    >
      <div className="kv-dr-head">
        <span className="kv-dr-pulse" aria-hidden="true" />
        <Microscope aria-hidden="true" className="kv-dr-head-icon" />
        <span className="kv-dr-head-label">{hopLabel(research)}</span>
        {typeof research.searchesUsed === 'number' && (
          <span className="kv-dr-budget" title="Searches used out of the per-run budget of 6">
            {research.searchesUsed}/6 searches
          </span>
        )}
        {elapsedLabel && (
          <span className="kv-dr-elapsed" title="Elapsed time for this research run">
            {elapsedLabel}
          </span>
        )}
      </div>

      {subQueries.length > 0 && (
        <ul className="kv-dr-subqueries" aria-label="Sub-queries">
          {subQueries.map((sub) => (
            <li
              key={sub.id}
              className={`kv-dr-chip${sub.skipped ? ' is-skipped' : ''}`}
              title={sub.question}
            >
              <span className="kv-dr-chip-text">{sub.question}</span>
              {sub.skipped ? (
                <span className="kv-dr-chip-skipped">Skipped</span>
              ) : (
                <button
                  type="button"
                  className="kv-dr-chip-action"
                  onClick={() => onSkipBranch(sub.id)}
                  disabled={!busy}
                  aria-label={`Skip sub-query: ${sub.question}`}
                  title="Skip this branch"
                >
                  Skip
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {domains.length > 0 && (
        <ul className="kv-dr-domains" aria-label="Domains being read">
          {domains.map((entry) => (
            <li
              key={`${entry.citationIndex ?? 0}-${entry.domain}`}
              className={`kv-dr-domain is-${entry.status}`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- Favicons are arbitrary bytes from the local /api/favicon proxy (SVG/ICO included); the image optimizer cannot process them and at this size they gain nothing from it. */}
              <img
                src={faviconUrl(entry.domain)}
                alt=""
                loading="lazy"
                decoding="async"
                referrerPolicy="no-referrer"
                width={16}
                height={16}
              />
              <span className="kv-dr-domain-name" title={entry.title ?? entry.domain}>
                {entry.domain}
              </span>
              {entry.status === 'banned' ? (
                <span className="kv-dr-domain-banned">
                  <Ban aria-hidden="true" /> Banned
                </span>
              ) : (
                <>
                  {entry.status === 'read' ? (
                    <Check aria-hidden="true" className="kv-dr-domain-read" aria-label="Read" />
                  ) : (
                    <LoaderCircle
                      aria-hidden="true"
                      className="kv-dr-domain-reading"
                      aria-label="Reading"
                    />
                  )}
                  <button
                    type="button"
                    className="kv-dr-domain-ban"
                    onClick={() => onBanDomain(entry.domain)}
                    disabled={!busy}
                    aria-label={`Ban ${entry.domain} from this run`}
                    title="Ban domain and discard its evidence"
                  >
                    <Ban aria-hidden="true" />
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      {hints.length > 0 && (
        <ul className="kv-dr-hints" aria-label="Your hints">
          {hints.map((hint, index) => (
            <li key={`${index}-${hint}`} className="kv-dr-hint-chip" title={hint}>
              “{hint}”
            </li>
          ))}
        </ul>
      )}

      <div className="kv-dr-controls">
        <form className="kv-dr-hint-form" onSubmit={submitHint}>
          <label className="sr-only" htmlFor="kv-dr-hint-input">
            Add a hint for the researcher
          </label>
          <input
            id="kv-dr-hint-input"
            className="kv-dr-hint-input"
            type="text"
            value={hintDraft}
            onChange={(event) => setHintDraft(event.target.value)}
            placeholder="Add a research hint"
            maxLength={280}
            disabled={!busy}
            autoComplete="off"
          />
          <button
            type="submit"
            className="kv-dr-hint-submit"
            disabled={!busy || hintDraft.trim().length < 3}
          >
            Add hint
          </button>
        </form>
        <button
          type="button"
          className="kv-dr-stop"
          onClick={onStopEarly}
          disabled={!busy}
          title="Stop researching and synthesize the brief from evidence collected so far"
        >
          <Square aria-hidden="true" fill="currentColor" />
          Stop &amp; synthesize
        </button>
      </div>

      {banned.length > 0 && (
        <p className="kv-dr-banned-note">
          Ignoring {banned.length} banned domain{banned.length === 1 ? '' : 's'}:{' '}
          {banned.join(', ')}
        </p>
      )}
    </section>
  );
});

const STATUS_META: Record<VerifiedClaim['status'], { label: string; Icon: typeof ShieldCheck }> = {
  verified: { label: 'Verified', Icon: ShieldCheck },
  conflicting: { label: 'Conflicting', Icon: AlertTriangle },
  unverified: { label: 'Unverified', Icon: HelpCircle },
};

const ClaimRow = memo(function ClaimRow({ claim }: { claim: VerifiedClaim }) {
  const [open, setOpen] = useState(false);
  const { label, Icon } = STATUS_META[claim.status];
  const href = safeDeepResearchUrl(claim.sourceUrl);
  return (
    <li className={`kv-dr-claim is-${claim.status}`} data-testid="verified-claim">
      <div className="kv-dr-claim-head">
        <span className={`kv-dr-badge is-${claim.status}`} role="status">
          <Icon aria-hidden="true" />
          {label}
        </span>
        <p className="kv-dr-claim-text">{claim.claim}</p>
      </div>
      {claim.note && <p className="kv-dr-claim-note">{claim.note}</p>}
      <div className="kv-dr-claim-foot">
        <button
          type="button"
          className="kv-dr-quote-toggle"
          aria-expanded={open}
          aria-controls={`kv-dr-quote-${claim.id}`}
          onClick={() => setOpen((value) => !value)}
        >
          <Quote aria-hidden="true" />
          {open ? 'Hide verbatim quote' : 'Show verbatim quote'}
          <ChevronDown
            aria-hidden="true"
            className={`kv-dr-quote-chevron${open ? ' is-open' : ''}`}
          />
        </button>
        <span className="kv-dr-claim-source">
          <span className="kv-dr-claim-index">[{claim.citationIndex}]</span>
          {href ? (
            <a className="kv-dr-claim-link" href={href} target="_blank" rel="noopener noreferrer">
              {claim.sourceDomain}
              <ExternalLink aria-hidden="true" />
            </a>
          ) : (
            <span className="kv-dr-claim-link is-plain">{claim.sourceDomain}</span>
          )}
          {formatRetrieved(claim.retrievedAt) && (
            <span className="kv-dr-claim-retrieved">
              {' '}
              · read {formatRetrieved(claim.retrievedAt)}
            </span>
          )}
        </span>
      </div>
      {open && (
        <blockquote id={`kv-dr-quote-${claim.id}`} className="kv-dr-quote">
          “{claim.exactQuote}”
          <footer className="kv-dr-quote-cite">
            — {claim.sourceTitle} ({claim.sourceDomain})
          </footer>
        </blockquote>
      )}
    </li>
  );
});

export const VerifiedClaims = memo(function VerifiedClaims({
  claims,
}: {
  claims: VerifiedClaim[];
}) {
  const summary = useMemo(
    () => ({
      verified: claims.filter((claim) => claim.status === 'verified').length,
      conflicting: claims.filter((claim) => claim.status === 'conflicting').length,
      unverified: claims.filter((claim) => claim.status === 'unverified').length,
    }),
    [claims],
  );
  if (claims.length === 0) return null;
  return (
    <section className="kv-dr-claims" aria-label="Claim verification" data-testid="verified-claims">
      <header className="kv-dr-claims-head">
        <span className="kv-dr-claims-title">Claim verification</span>
        <span className="kv-dr-claims-summary">
          {summary.verified} verified · {summary.conflicting} conflicting · {summary.unverified}{' '}
          unverified
        </span>
      </header>
      {claims.some((claim) => claim.status === 'unverified') && (
        <p className="kv-dr-claims-warning">
          <AlertTriangle aria-hidden="true" />
          Unverified claims are shown for transparency. They were not matched against the fetched
          pages and must not be treated as sourced facts.
        </p>
      )}
      <ul className="kv-dr-claims-list">
        {claims.map((claim) => (
          <ClaimRow key={claim.id} claim={claim} />
        ))}
      </ul>
    </section>
  );
});

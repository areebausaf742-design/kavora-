'use client';

import Link from 'next/link';
import {
  ArrowLeft,
  ArrowUpRight,
  Download,
  ExternalLink,
  FileText,
  Loader2,
  Plus,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/index';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  MAX_RESEARCH_QUERY_LENGTH,
  MAX_RESEARCH_SOURCES,
  MAX_RESEARCH_SOURCE_CONTENT_LENGTH,
  MAX_RESEARCH_SOURCE_TITLE_LENGTH,
  type ResearchDepth,
  type ResearchResult,
  type ResearchSource,
  type ResearchSourceInput,
} from './research-engine';

const NAV_LINKS = [
  { href: '/', label: 'Workspace' },
  { href: '/research', label: 'Research' },
  { href: '/providers', label: 'Providers' },
  { href: '/compare', label: 'Arena' },
  { href: '/prompts', label: 'Prompts' },
  { href: '/memory', label: 'Memory' },
  { href: '/workflows', label: 'Workflows' },
  { href: '/analytics', label: 'Analytics' },
  { href: '/artifacts', label: 'Artifacts' },
] as const;

const HANDOFF_STORAGE_KEY = 'kavora:research:handoff';

function errorMessage(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message;
  }
  return 'Research could not be completed. Please try again.';
}

function MetricTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="truncate text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 truncate font-mono text-sm tabular-nums text-foreground">{value}</p>
    </div>
  );
}

function CitationText({
  text,
  sources,
  onSelect,
}: {
  text: string;
  sources: ResearchSource[];
  onSelect: (citationIndex: number) => void;
}) {
  const content: ReactNode[] = [];
  const pattern = /\[(\d+)\]/g;
  let start = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    const citationIndex = Number(match[1]);
    const source = sources.find((item) => item.citationIndex === citationIndex);
    if (!source) continue;
    if (match.index > start) content.push(text.slice(start, match.index));
    content.push(
      <a
        key={`citation-${match.index}`}
        href={`#source-${citationIndex}`}
        onClick={() => onSelect(citationIndex)}
        aria-label={`Open citation ${citationIndex}: ${source.title}`}
        className="mx-1 inline-flex items-center rounded-[var(--radius-sm)] border border-border/60 bg-elevated px-1.5 align-baseline font-mono text-xs text-foreground transition hover:border-border hover:text-foreground"
      >
        {match[0]}
      </a>,
    );
    start = pattern.lastIndex;
  }

  if (start < text.length) content.push(text.slice(start));
  return <>{content}</>;
}

function SourceCard({
  source,
  active,
}: {
  source: ResearchSource;
  active: boolean;
}) {
  return (
    <article
      id={`source-${source.citationIndex}`}
      aria-current={active ? 'true' : undefined}
      className={`scroll-mt-24 rounded-[var(--radius-md)] border p-4 transition ${
        active ? 'border-border bg-elevated' : 'border-border/60 bg-background'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <a
          href={`#source-${source.citationIndex}`}
          aria-label={`Citation ${source.citationIndex} source card`}
          className="inline-flex shrink-0 items-center font-mono text-xs text-muted-foreground transition hover:text-foreground"
        >
          [{source.citationIndex}]
        </a>
        <span className="text-right text-xs text-muted-foreground">
          {source.provenanceLabel}
        </span>
      </div>

      <h3 className="mt-3 break-words text-sm font-semibold leading-6 text-foreground">
        {source.title}
      </h3>
      {source.url && (
        <a
          href={source.url}
          target="_blank"
          rel="noreferrer"
          className="mt-2 inline-flex max-w-full items-center gap-1 break-all text-xs text-muted-foreground underline decoration-border underline-offset-4 transition hover:text-foreground"
        >
          <span className="truncate">{source.url}</span>
          <ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
        </a>
      )}

      <p className="mt-3 text-xs leading-6 text-muted-foreground">
        {source.snippet || 'No excerpt was supplied.'}
      </p>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border/60 pt-3 text-xs text-muted-foreground">
        <span>
          Relevance{' '}
          <span className="font-mono tabular-nums text-foreground">{source.relevanceScore}%</span>
        </span>
        <span>
          Credibility{' '}
          <span className="font-mono tabular-nums text-foreground">{source.credibilityScore}%</span>
        </span>
      </div>

      <p className="mt-3 flex items-start gap-2 text-xs leading-5 text-muted-foreground">
        <ShieldCheck aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
        <span>{source.verificationNote}</span>
      </p>
    </article>
  );
}

export function ResearchStudio() {
  const [query, setQuery] = useState('');
  const [depth, setDepth] = useState<ResearchDepth>('deep');
  const [sources, setSources] = useState<ResearchSourceInput[]>([]);
  const [result, setResult] = useState<ResearchResult | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [handoff, setHandoff] = useState('');
  const [exportStatus, setExportStatus] = useState('');
  const [sourceDrawerOpen, setSourceDrawerOpen] = useState(false);
  const [sourceTitle, setSourceTitle] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [sourceContent, setSourceContent] = useState('');
  const [sourceError, setSourceError] = useState('');
  const [activeCitation, setActiveCitation] = useState<number | null>(null);

  async function runResearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (running) return;
    if (!query.trim()) {
      setError('Enter a research question before starting the synthesis.');
      return;
    }

    setRunning(true);
    setError('');
    setHandoff('');
    setExportStatus('');
    try {
      const response = await fetch('/api/research', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, depth, sources }),
      });
      const payload = (await response.json()) as Partial<ResearchResult> & {
        error?: string | { message?: string };
      };
      if (!response.ok || !payload.report || !Array.isArray(payload.sources)) {
        throw new Error(errorMessage(payload.error));
      }
      const research = payload as ResearchResult;
      setResult(research);
      setActiveCitation(null);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setRunning(false);
    }
  }

  function addSource(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = sourceTitle.trim();
    const content = sourceContent.trim();
    const url = sourceUrl.trim();

    if (!title || !content) {
      setSourceError('Add a title and source text before attaching this reference.');
      return;
    }
    if (sources.length >= MAX_RESEARCH_SOURCES) {
      setSourceError(`A brief can include up to ${MAX_RESEARCH_SOURCES} references.`);
      return;
    }
    if (title.length > MAX_RESEARCH_SOURCE_TITLE_LENGTH) {
      setSourceError(`Source titles can contain up to ${MAX_RESEARCH_SOURCE_TITLE_LENGTH} characters.`);
      return;
    }
    if (content.length > MAX_RESEARCH_SOURCE_CONTENT_LENGTH) {
      setSourceError(`Source text can contain up to ${MAX_RESEARCH_SOURCE_CONTENT_LENGTH} characters.`);
      return;
    }
    if (url) {
      try {
        const parsedUrl = new URL(url);
        if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
          throw new Error('Use an HTTP or HTTPS URL.');
        }
      } catch {
        setSourceError('Enter a valid HTTP or HTTPS source URL, or leave the URL blank.');
        return;
      }
    }

    setSources((current) => [...current, { title, content, ...(url ? { url } : {}) }]);
    setSourceTitle('');
    setSourceUrl('');
    setSourceContent('');
    setSourceError('');
  }

  function removeSource(index: number) {
    setSources((current) => current.filter((_, position) => position !== index));
  }

  async function exportReport() {
    if (!result) return;
    try {
      const filenameStem = query
        .toLocaleLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 48);
      const filename = `${filenameStem || 'research-brief'}.md`;
      if (typeof URL.createObjectURL !== 'function') {
        await navigator.clipboard.writeText(result.report.markdown);
        setExportStatus('Markdown copied because downloads are not available in this browser.');
        return;
      }
      const file = new Blob([result.report.markdown], { type: 'text/markdown;charset=utf-8' });
      const objectUrl = URL.createObjectURL(file);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = filename;
      anchor.click();
      URL.revokeObjectURL(objectUrl);
      setExportStatus('Research brief exported as Markdown.');
    } catch {
      setExportStatus('The report could not be downloaded. Copy the report from the research brief.');
    }
  }

  function sendToWorkspace() {
    if (!result) return;
    try {
      window.localStorage.setItem(
        HANDOFF_STORAGE_KEY,
        JSON.stringify({
          source: 'research',
          title: result.report.title,
          query: result.query,
          markdown: result.report.markdown,
          sources: result.sources.length,
          tokens: result.metrics.totalTokens,
          createdAt: new Date().toISOString(),
        }),
      );
      setHandoff('Research brief queued for the main workspace.');
    } catch {
      setHandoff('The workspace handoff could not be stored in this browser.');
    }
  }

  const attachedSourceLabel = sources.length === 1 ? '1 reference attached' : `${sources.length} references attached`;

  return (
    <div className="min-h-screen bg-background text-foreground">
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
          <div className="mt-6 flex flex-wrap items-start justify-between gap-6">
            <div className="min-w-0">
              <h1 className="text-2xl font-semibold tracking-tight">
                Deep Research &amp; Citation Synthesis Studio
              </h1>
              <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
                Four-pass evidence workflow for technical and market decisions.
              </p>
            </div>
            <nav aria-label="Kavora surfaces" className="flex flex-wrap items-center gap-x-5 gap-y-2">
              {NAV_LINKS.map((link) => (
                <Link
                  key={link.href}
                  href={link.href}
                  aria-current={link.href === '/research' ? 'page' : undefined}
                  className="text-sm text-muted-foreground transition hover:text-foreground aria-[current=page]:text-foreground"
                >
                  {link.label}
                </Link>
              ))}
            </nav>
          </div>
        </div>
      </header>

      <main className="mx-auto grid w-full max-w-screen-2xl grid-cols-1 items-start gap-6 px-6 py-6 xl:grid-cols-12">
        <aside
          aria-label="Research query composer"
          className="flex min-w-0 flex-col gap-6 border-b border-border/60 pb-6 xl:col-span-3 xl:border-b-0 xl:border-r xl:pb-0 xl:pr-6"
        >
          <div>
            <h2 className="text-base font-semibold tracking-tight">Frame the question</h2>
            <p className="mt-1.5 text-sm text-muted-foreground">
              Start with a decision, technical unknown, or market thesis you need to resolve.
            </p>
          </div>

          <form onSubmit={runResearch} className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="research-query" className="text-xs text-muted-foreground">
                Research question
              </Label>
              <Textarea
                id="research-query"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                maxLength={MAX_RESEARCH_QUERY_LENGTH}
                rows={6}
                placeholder="What should we investigate, and what decision will the evidence inform?"
                className="resize-y bg-background leading-6"
                required
              />
              <p className="text-right text-xs tabular-nums text-muted-foreground">
                {query.length} / {MAX_RESEARCH_QUERY_LENGTH} characters
              </p>
            </div>

            <div className="flex flex-col gap-2">
              <Label className="text-xs text-muted-foreground">Synthesis depth</Label>
              <div role="group" aria-label="Research depth" className="grid grid-cols-1 gap-2">
                <Button
                  type="button"
                  variant={depth === 'fast' ? 'secondary' : 'outline'}
                  aria-pressed={depth === 'fast'}
                  onClick={() => setDepth('fast')}
                  className="h-auto justify-start whitespace-normal px-3 py-3 text-left"
                >
                  <span className="flex flex-col items-start gap-1">
                    <span className="font-medium">Fast Scan</span>
                    <span className="text-xs font-normal text-muted-foreground">
                      A compact evidence pass with four focused questions.
                    </span>
                  </span>
                </Button>
                <Button
                  type="button"
                  variant={depth === 'deep' ? 'secondary' : 'outline'}
                  aria-pressed={depth === 'deep'}
                  onClick={() => setDepth('deep')}
                  className="h-auto justify-start whitespace-normal px-3 py-3 text-left"
                >
                  <span className="flex flex-col items-start gap-1">
                    <span className="font-medium">Deep Multi-Hop Synthesis</span>
                    <span className="text-xs font-normal text-muted-foreground">
                      Trace evidence across the full decomposition and trade-offs.
                    </span>
                  </span>
                </Button>
              </div>
            </div>

            <div className="border-t border-border/60 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">Reference material</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Attach excerpts or documents to ground the report.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setSourceDrawerOpen(true)}
                  className="gap-2"
                >
                  <Plus aria-hidden="true" className="size-3.5" />
                  Add sources
                </Button>
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs tabular-nums text-muted-foreground">{attachedSourceLabel}</span>
                {sources.length > 0 && (
                  <ul className="flex min-w-0 flex-wrap gap-1.5" aria-label="Attached references">
                    {sources.map((source, index) => (
                      <li
                        key={`${source.title}-${index}`}
                        className="inline-flex max-w-full items-center gap-1 rounded-[var(--radius-sm)] bg-elevated py-0.5 pl-2 pr-0.5 text-xs text-muted-foreground"
                      >
                        <span className="max-w-32 truncate">{source.title}</span>
                        <button
                          type="button"
                          aria-label={`Remove ${source.title}`}
                          onClick={() => removeSource(index)}
                          className="grid size-5 shrink-0 place-items-center rounded-[var(--radius-sm)] text-muted-foreground transition hover:text-foreground"
                        >
                          <X aria-hidden="true" className="size-3.5" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            {error && (
              <p role="alert" className="rounded-[var(--radius-sm)] border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
                {error}
              </p>
            )}

            <Button type="submit" disabled={running} className="w-full gap-2">
              {running ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Sparkles aria-hidden="true" className="size-4" />}
              {running ? 'Synthesizing evidence…' : 'Run research'}
            </Button>
            <p className="text-xs leading-5 text-muted-foreground">
              Attached URLs and excerpts are used as supplied. This studio does not fetch or verify external pages.
            </p>
          </form>
        </aside>

        <section
          aria-label="Editorial research report"
          className="flex min-w-0 flex-col gap-6 xl:col-span-6"
        >
          {result ? (
            <>
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0">
                  <h2 className="text-2xl font-semibold tracking-tight">{result.report.title}</h2>
                  <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span>{result.depth === 'deep' ? 'Deep multi-hop' : 'Fast scan'}</span>
                    <span aria-hidden="true">·</span>
                    <span>{result.subQueries.length} research passes</span>
                    <span aria-hidden="true">·</span>
                    <span>{result.sources.length} cited sources</span>
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={exportReport} className="gap-2">
                    <Download aria-hidden="true" className="size-3.5" />
                    Export Report (.md)
                  </Button>
                  <Button type="button" variant="secondary" size="sm" onClick={sendToWorkspace} className="gap-2">
                    <Send aria-hidden="true" className="size-3.5" />
                    Send to Workspace
                  </Button>
                </div>
              </div>

              {(exportStatus || handoff) && (
                <p aria-live="polite" role="status" className="rounded-[var(--radius-sm)] border border-success/30 bg-success/10 px-3 py-2 text-xs text-success">
                  {handoff || exportStatus}
                </p>
              )}

              <div className="grid grid-cols-2 gap-4 border-y border-border/60 py-4 sm:grid-cols-4">
                <MetricTile label="Input tokens" value={String(result.metrics.inputTokens)} />
                <MetricTile label="Output tokens" value={String(result.metrics.outputTokens)} />
                <MetricTile label="Total tokens" value={String(result.metrics.totalTokens)} />
                <MetricTile label="Latency" value={`${result.metrics.latencyMs} ms`} />
              </div>

              <article className="space-y-8">
                <section aria-labelledby="executive-briefing-title">
                  <h3
                    id="executive-briefing-title"
                    className="flex items-center gap-2 text-xs text-muted-foreground"
                  >
                    <FileText aria-hidden="true" className="size-3.5" />
                    Executive briefing
                  </h3>
                  <h3 id="executive-briefing-title" className="sr-only">Executive briefing</h3>
                  <p className="mt-3 text-base leading-7 text-foreground">
                    <CitationText
                      text={result.report.executiveSummary}
                      sources={result.sources}
                      onSelect={setActiveCitation}
                    />
                  </p>
                </section>

                <details className="group border-t border-border/60 pt-4">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-medium text-foreground">
                    <span>Decomposition trace</span>
                    <span className="text-xs font-normal text-muted-foreground group-open:hidden">Show four passes</span>
                    <span className="hidden text-xs font-normal text-muted-foreground group-open:inline">Hide trace</span>
                  </summary>
                  <ol className="mt-4 space-y-4">
                    {result.subQueries.map((item, index) => (
                      <li key={item.id} className="flex gap-3">
                        <span className="mt-0.5 shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                          {String(index + 1).padStart(2, '0')}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-foreground">{item.label}</p>
                          <p className="mt-1 text-sm leading-6 text-muted-foreground">{item.question}</p>
                          <p className="mt-2 text-xs leading-5 text-muted-foreground">{item.analysisNote}</p>
                          {item.citationIndexes.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              {item.citationIndexes.map((citationIndex) => (
                                <a
                                  key={`${item.id}-${citationIndex}`}
                                  href={`#source-${citationIndex}`}
                                  onClick={() => setActiveCitation(citationIndex)}
                                  aria-label={`Open citation ${citationIndex} for ${item.label}`}
                                  className="font-mono text-xs text-muted-foreground underline decoration-border/60 underline-offset-4 transition hover:text-foreground"
                                >
                                  [{citationIndex}]
                                </a>
                              ))}
                            </div>
                          )}
                        </div>
                      </li>
                    ))}
                  </ol>
                </details>

                <section aria-labelledby="key-findings-title" className="space-y-4 border-t border-border/60 pt-6">
                  <div className="flex flex-wrap items-end justify-between gap-2">
                    <h3 id="key-findings-title" className="text-base font-semibold tracking-tight">Key findings</h3>
                    <span className="text-xs text-muted-foreground">Select a citation to inspect its evidence.</span>
                  </div>
                  <div className="divide-y divide-border/60 border-y border-border/60">
                    {result.report.keyFindings.map((finding) => (
                      <article key={finding.id} className="py-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h4 className="text-sm font-semibold text-foreground">{finding.title}</h4>
                          <span className="text-xs text-muted-foreground">{finding.signalLabel}</span>
                        </div>
                        <p className="mt-2 text-sm leading-7 text-muted-foreground">
                          <CitationText
                            text={finding.detail}
                            sources={result.sources}
                            onSelect={setActiveCitation}
                          />
                        </p>
                      </article>
                    ))}
                  </div>
                </section>

                <section aria-labelledby="recommendations-title" className="space-y-4 border-t border-border/60 pt-6">
                  <h3 id="recommendations-title" className="text-base font-semibold tracking-tight">Architecture &amp; strategic recommendations</h3>
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                    {result.report.recommendations.map((recommendation) => (
                      <article key={recommendation.id} className="flex min-w-0 flex-col border-l border-border/60 pl-4">
                        <h4 className="text-sm font-semibold text-foreground">{recommendation.title}</h4>
                        <p className="mt-2 flex-1 text-sm leading-6 text-muted-foreground">
                          <CitationText
                            text={recommendation.detail}
                            sources={result.sources}
                            onSelect={setActiveCitation}
                          />
                        </p>
                      </article>
                    ))}
                  </div>
                </section>

                <details className="border-t border-border/60 pt-4">
                  <summary className="cursor-pointer text-sm font-medium text-foreground">
                    Evidence limitations
                  </summary>
                  <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-6 text-muted-foreground">
                    {result.report.limitations.map((limitation) => <li key={limitation}>{limitation}</li>)}
                  </ul>
                </details>
              </article>
            </>
          ) : (
            <div className="flex min-h-96 flex-1 flex-col justify-between gap-8">
              <div>
                <h2 className="max-w-xl text-2xl font-semibold tracking-tight">From a complex question to a decision-ready brief.</h2>
                <p className="mt-4 max-w-2xl text-sm leading-7 text-muted-foreground">
                  Kavora turns the question into four research passes, maps attached evidence to each pass, then assembles findings, limitations, and next-step recommendations with numbered citations.
                </p>
              </div>
              <div className="grid grid-cols-1 gap-6 border-y border-border/60 py-6 md:grid-cols-3">
                {[
                  ['01', 'Decompose', 'Separate scope, options, trade-offs, and validation.'],
                  ['02', 'Synthesize', 'Compare supplied evidence and expose uncertainty.'],
                  ['03', 'Decide', 'Export a cited brief with practical next actions.'],
                ].map(([number, title, detail]) => (
                  <div key={number}>
                    <span className="font-mono text-xs tabular-nums text-muted-foreground">{number}</span>
                    <h3 className="mt-2 text-sm font-semibold text-foreground">{title}</h3>
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">{detail}</p>
                  </div>
                ))}
              </div>
              <p className="flex items-center gap-2 text-xs leading-5 text-muted-foreground">
                <ShieldCheck aria-hidden="true" className="size-4 shrink-0" />
                Source scores are transparent heuristics. User URLs and document excerpts are not fetched or externally verified.
              </p>
            </div>
          )}
        </section>

        <aside
          aria-label="Verified sources and evidence"
          className="flex min-w-0 flex-col gap-4 border-t border-border/60 pt-6 xl:col-span-3 xl:border-t-0 xl:border-l xl:pl-6 xl:pt-0"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <h2 className="text-base font-semibold tracking-tight">Verified sources &amp; evidence</h2>
            <span className="text-xs tabular-nums text-muted-foreground">
              {result ? result.sources.length : sources.length} items
            </span>
          </div>
          <p className="text-xs leading-5 text-muted-foreground">
            URLs and excerpts are supplied by the researcher and are not fetched in this studio.
          </p>
          {result ? (
            <div className="flex flex-col gap-3">
              {result.sources.map((source) => (
                <SourceCard
                  key={source.id}
                  source={source}
                  active={activeCitation === source.citationIndex}
                />
              ))}
            </div>
          ) : sources.length > 0 ? (
            <div className="flex flex-col gap-3">
              {sources.map((source, index) => (
                <article key={`${source.title}-${index}`} className="border-b border-border/60 pb-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs text-muted-foreground">Pending citation</span>
                    <button
                      type="button"
                      aria-label={`Remove ${source.title}`}
                      onClick={() => removeSource(index)}
                      className="grid size-7 place-items-center text-muted-foreground transition hover:text-foreground"
                    >
                      <Trash2 aria-hidden="true" className="size-4" />
                    </button>
                  </div>
                  <h3 className="mt-3 break-words text-sm font-semibold text-foreground">{source.title}</h3>
                  <p className="mt-2 line-clamp-4 text-xs leading-6 text-muted-foreground">{source.content}</p>
                  {source.url && <p className="mt-2 truncate text-xs text-muted-foreground">{source.url}</p>}
                </article>
              ))}
            </div>
          ) : (
            <div className="flex flex-col items-start gap-3">
              <div>
                <h3 className="text-sm font-medium text-foreground">No references attached</h3>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  Add a URL and a supporting excerpt, or paste document text, to create an evidence card.
                </p>
              </div>
              <Button type="button" variant="outline" size="sm" onClick={() => setSourceDrawerOpen(true)} className="gap-2">
                <Plus aria-hidden="true" className="size-3.5" />
                Add reference
              </Button>
            </div>
          )}
        </aside>
      </main>

      <Dialog
        open={sourceDrawerOpen}
        onOpenChange={setSourceDrawerOpen}
        title="Attach research sources"
        drawer
        contentClassName="!w-[min(100vw,var(--dialog-max-width))] max-w-none overflow-y-auto border border-border bg-surface"
      >
        <div className="flex min-h-full flex-col gap-6 p-6">
          <div className="flex items-start justify-between gap-3 border-b border-border/60 pb-4">
            <div>
              <h2 className="text-base font-semibold tracking-tight">Attach a source</h2>
              <p className="mt-2 text-sm leading-6 text-muted-foreground">
                Add a reference URL and paste its relevant excerpt, or attach a document by title and text.
              </p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Close source drawer"
              onClick={() => setSourceDrawerOpen(false)}
            >
              <X aria-hidden="true" />
            </Button>
          </div>

          <form onSubmit={addSource} className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="research-source-title">Source title</Label>
              <Input
                id="research-source-title"
                value={sourceTitle}
                onChange={(event) => setSourceTitle(event.target.value)}
                maxLength={MAX_RESEARCH_SOURCE_TITLE_LENGTH}
                placeholder="Report, article, dataset, or internal document"
                className="bg-background"
                required
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="research-source-url">Reference URL <span className="font-normal text-muted-foreground">optional</span></Label>
              <Input
                id="research-source-url"
                type="url"
                value={sourceUrl}
                onChange={(event) => setSourceUrl(event.target.value)}
                placeholder="https://example.org/research"
                className="bg-background"
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="research-source-content">Excerpt or document text</Label>
              <Textarea
                id="research-source-content"
                value={sourceContent}
                onChange={(event) => setSourceContent(event.target.value)}
                maxLength={MAX_RESEARCH_SOURCE_CONTENT_LENGTH}
                rows={8}
                placeholder="Paste the evidence Kavora should consider. URLs are stored as provenance and are not fetched."
                className="resize-y bg-background leading-6"
                required
              />
              <p className="text-right text-xs tabular-nums text-muted-foreground">
                {sourceContent.length} / {MAX_RESEARCH_SOURCE_CONTENT_LENGTH} characters
              </p>
            </div>
            {sourceError && <p role="alert" className="rounded-[var(--radius-sm)] border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">{sourceError}</p>}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-4">
              <p className="text-xs text-muted-foreground">{attachedSourceLabel}</p>
              <div className="flex gap-2">
                <Button type="button" variant="outline" onClick={() => setSourceDrawerOpen(false)}>Done</Button>
                <Button type="submit" className="gap-2">
                  <Plus aria-hidden="true" className="size-4" />
                  Attach reference
                </Button>
              </div>
            </div>
          </form>

          {sources.length > 0 && (
            <div className="space-y-3 border-t border-border/60 pt-4">
              <h3 className="text-sm font-medium text-foreground">Attached references</h3>
              {sources.map((source, index) => (
                <div key={`${source.title}-${index}`} className="flex items-start justify-between gap-3 py-1">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-medium text-foreground">{source.title}</p>
                    <p className="mt-1 line-clamp-2 text-xs leading-5 text-muted-foreground">{source.content}</p>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove ${source.title}`}
                    onClick={() => removeSource(index)}
                  >
                    <Trash2 aria-hidden="true" className="size-4" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      </Dialog>

      <footer className="mx-auto flex w-full max-w-screen-2xl flex-wrap items-center justify-between gap-3 border-t border-border/60 px-6 py-4 text-xs text-muted-foreground">
        <span>Kavora Research · evidence-led synthesis</span>
        <Link href="/" className="inline-flex items-center gap-1 transition hover:text-foreground">
          Return to workspace
          <ArrowUpRight aria-hidden="true" className="size-3.5" />
        </Link>
      </footer>
    </div>
  );
}

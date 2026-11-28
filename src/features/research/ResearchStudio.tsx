'use client';

import Link from 'next/link';
import {
  ArrowUpRight,
  BookOpen,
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
import { Separator } from '@/components/ui/separator';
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
    <div className="min-w-0 rounded-[var(--radius-md)] border border-border bg-elevated px-3 py-2">
      <p className="truncate text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground">
        {label}
      </p>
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
        className="mx-1 inline-flex items-center rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 align-baseline font-mono text-xs font-semibold text-foreground transition hover:bg-primary/20"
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
        active ? 'border-primary/60 bg-elevated' : 'border-border bg-background'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <a
          href={`#source-${source.citationIndex}`}
          aria-label={`Citation ${source.citationIndex} source card`}
          className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-elevated px-2.5 py-1 font-mono text-xs font-semibold text-foreground"
        >
          [{source.citationIndex}]
        </a>
        <span className="rounded-full border border-border bg-surface px-2 py-1 text-right text-xs text-muted-foreground">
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

      <p className="mt-3 rounded-[var(--radius-sm)] border border-border bg-surface p-3 text-xs leading-6 text-muted-foreground">
        {source.snippet || 'No excerpt was supplied.'}
      </p>

      <div className="mt-3 grid grid-cols-2 gap-2">
        <div className="rounded-[var(--radius-sm)] bg-elevated px-3 py-2">
          <p className="text-xs text-muted-foreground">Relevance</p>
          <p className="mt-1 font-mono text-sm font-medium tabular-nums text-foreground">
            {source.relevanceScore}%
          </p>
        </div>
        <div className="rounded-[var(--radius-sm)] bg-elevated px-3 py-2">
          <p className="text-xs text-muted-foreground">Credibility signal</p>
          <p className="mt-1 font-mono text-sm font-medium tabular-nums text-foreground">
            {source.credibilityScore}%
          </p>
        </div>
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
      <header className="sticky top-0 z-20 border-b border-border bg-background/95 backdrop-blur">
        <div className="mx-auto flex w-full max-w-screen-2xl flex-col gap-4 px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex min-w-0 items-center gap-3">
              <span
                aria-hidden="true"
                className="grid size-10 shrink-0 place-items-center rounded-full border border-border bg-surface text-foreground"
              >
                <BookOpen className="size-4" />
              </span>
              <div className="min-w-0">
                <p className="text-xs font-medium uppercase tracking-[var(--tracking-wide)] text-muted-foreground">
                  Kavora Research
                </p>
                <h1 className="truncate text-lg font-semibold tracking-tight">
                  Deep Research &amp; Citation Synthesis Studio
                </h1>
              </div>
            </div>
            <nav aria-label="Kavora surfaces" className="flex flex-wrap items-center gap-1">
              {NAV_LINKS.map((link) => (
                <Link
                  key={link.href}
                  href={link.href}
                  aria-current={link.href === '/research' ? 'page' : undefined}
                  className="rounded-full border border-transparent px-3 py-1.5 text-sm text-muted-foreground transition hover:border-border hover:bg-elevated hover:text-foreground"
                >
                  {link.label}
                </Link>
              ))}
            </nav>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
            <p className="text-sm text-muted-foreground">
              A four-pass evidence workflow for technical and market decisions.
            </p>
            <span className="inline-flex items-center gap-2 rounded-full border border-border bg-surface px-3 py-1 text-xs text-muted-foreground">
              <Sparkles aria-hidden="true" className="size-3.5" />
              Source-aware synthesis
            </span>
          </div>
        </div>
      </header>

      <main className="mx-auto grid w-full max-w-screen-2xl grid-cols-1 items-start gap-4 px-5 py-6 xl:grid-cols-12">
        <aside
          aria-label="Research query composer"
          className="flex min-w-0 flex-col gap-5 rounded-[var(--radius-lg)] border border-border bg-surface p-5 xl:col-span-3"
        >
          <div>
            <p className="text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground">
              Research brief
            </p>
            <h2 className="mt-1 text-xl font-semibold tracking-tight">Frame the question</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              Start with a decision, technical unknown, or market thesis you need to resolve.
            </p>
          </div>

          <Separator />

          <form onSubmit={runResearch} className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="research-query" className="text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground">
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
              <Label className="text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground">
                Synthesis depth
              </Label>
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

            <div className="rounded-[var(--radius-md)] border border-border bg-background p-3">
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
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                <span className="text-xs tabular-nums text-muted-foreground">{attachedSourceLabel}</span>
                {sources.length > 0 && (
                  <ul className="flex min-w-0 flex-wrap gap-1.5" aria-label="Attached references">
                    {sources.map((source, index) => (
                      <li
                        key={`${source.title}-${index}`}
                        className="inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-elevated py-1 pl-2.5 pr-1 text-xs text-foreground"
                      >
                        <span className="max-w-32 truncate">{source.title}</span>
                        <button
                          type="button"
                          aria-label={`Remove ${source.title}`}
                          onClick={() => removeSource(index)}
                          className="grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground transition hover:bg-surface hover:text-foreground"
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
              <p role="alert" className="rounded-[var(--radius-md)] border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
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
          className="flex min-w-0 flex-col gap-5 rounded-[var(--radius-lg)] border border-border bg-surface p-5 xl:col-span-6"
        >
          {result ? (
            <>
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground">
                    Editorial research report
                  </p>
                  <h2 className="mt-1 text-2xl font-semibold tracking-tight">{result.report.title}</h2>
                  <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                    <span className="rounded-full border border-border bg-elevated px-2.5 py-1 text-muted-foreground">
                      {result.depth === 'deep' ? 'Deep Multi-Hop Synthesis' : 'Fast Scan'}
                    </span>
                    <span className="rounded-full border border-border bg-elevated px-2.5 py-1 text-muted-foreground">
                      {result.subQueries.length} research passes
                    </span>
                    <span className="rounded-full border border-border bg-elevated px-2.5 py-1 text-muted-foreground">
                      {result.sources.length} cited sources
                    </span>
                  </div>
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

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <MetricTile label="Input tokens" value={String(result.metrics.inputTokens)} />
                <MetricTile label="Output tokens" value={String(result.metrics.outputTokens)} />
                <MetricTile label="Total tokens" value={String(result.metrics.totalTokens)} />
                <MetricTile label="Latency" value={`${result.metrics.latencyMs} ms`} />
              </div>

              <Separator />

              <article className="space-y-5">
                <section aria-labelledby="executive-briefing-title" className="rounded-[var(--radius-md)] border border-border bg-background p-5">
                  <div className="flex items-center gap-2 text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground">
                    <FileText aria-hidden="true" className="size-3.5" />
                    Executive briefing
                  </div>
                  <h3 id="executive-briefing-title" className="sr-only">Executive briefing</h3>
                  <p className="mt-3 text-base leading-7 text-foreground">
                    <CitationText
                      text={result.report.executiveSummary}
                      sources={result.sources}
                      onSelect={setActiveCitation}
                    />
                  </p>
                </section>

                <details className="group rounded-[var(--radius-md)] border border-border bg-background">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-medium text-foreground">
                    <span className="inline-flex items-center gap-2">
                      <Sparkles aria-hidden="true" className="size-4 text-muted-foreground" />
                      Decomposition Trace
                    </span>
                    <span className="text-xs text-muted-foreground group-open:hidden">Show four passes</span>
                    <span className="hidden text-xs text-muted-foreground group-open:inline">Hide trace</span>
                  </summary>
                  <ol className="space-y-3 border-t border-border p-4">
                    {result.subQueries.map((item, index) => (
                      <li key={item.id} className="flex gap-3">
                        <span className="grid size-7 shrink-0 place-items-center rounded-full border border-border bg-elevated font-mono text-xs tabular-nums text-muted-foreground">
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
                                  className="rounded-full border border-border bg-elevated px-2 py-0.5 font-mono text-xs text-muted-foreground transition hover:text-foreground"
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

                <section aria-labelledby="key-findings-title" className="space-y-3">
                  <div className="flex flex-wrap items-end justify-between gap-2">
                    <div>
                      <p className="text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground">Evidence synthesis</p>
                      <h3 id="key-findings-title" className="mt-1 text-lg font-semibold tracking-tight">Key findings</h3>
                    </div>
                    <span className="text-xs text-muted-foreground">Select a citation to inspect its evidence.</span>
                  </div>
                  <div className="overflow-hidden rounded-[var(--radius-md)] border border-border bg-background">
                    {result.report.keyFindings.map((finding, index) => (
                      <article key={finding.id} className={`${index > 0 ? 'border-t border-border' : ''} p-4`}>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h4 className="text-sm font-semibold text-foreground">{finding.title}</h4>
                          <span className="rounded-full border border-border bg-elevated px-2.5 py-1 text-xs text-muted-foreground">
                            {finding.signalLabel}
                          </span>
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

                <section aria-labelledby="recommendations-title" className="space-y-3">
                  <div>
                    <p className="text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground">Decision support</p>
                    <h3 id="recommendations-title" className="mt-1 text-lg font-semibold tracking-tight">Architecture &amp; strategic recommendations</h3>
                  </div>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                    {result.report.recommendations.map((recommendation) => (
                      <article key={recommendation.id} className="flex min-w-0 flex-col rounded-[var(--radius-md)] border border-border bg-background p-4">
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

                <details className="rounded-[var(--radius-md)] border border-border bg-background">
                  <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-foreground">
                    Evidence limitations
                  </summary>
                  <ul className="list-disc space-y-2 border-t border-border px-8 py-4 text-sm leading-6 text-muted-foreground">
                    {result.report.limitations.map((limitation) => <li key={limitation}>{limitation}</li>)}
                  </ul>
                </details>
              </article>
            </>
          ) : (
            <div className="flex min-h-96 flex-1 flex-col justify-between gap-8 rounded-[var(--radius-md)] border border-dashed border-border bg-background p-6">
              <div>
                <p className="text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground">Research desk</p>
                <h2 className="mt-2 max-w-xl text-3xl font-semibold tracking-tight">From a complex question to a decision-ready brief.</h2>
                <p className="mt-4 max-w-2xl text-sm leading-7 text-muted-foreground">
                  Kavora turns the question into four research passes, maps attached evidence to each pass, then assembles findings, limitations, and next-step recommendations with numbered citations.
                </p>
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                {[
                  ['01', 'Decompose', 'Separate scope, options, trade-offs, and validation.'],
                  ['02', 'Synthesize', 'Compare supplied evidence and expose uncertainty.'],
                  ['03', 'Decide', 'Export a cited brief with practical next actions.'],
                ].map(([number, title, detail]) => (
                  <div key={number} className="rounded-[var(--radius-md)] border border-border bg-surface p-4">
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
          className="flex min-w-0 flex-col gap-4 rounded-[var(--radius-lg)] border border-border bg-surface p-5 xl:col-span-3"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground">Citation ledger</p>
              <h2 className="mt-1 text-lg font-semibold tracking-tight">Verified Sources &amp; Evidence</h2>
            </div>
            <span className="rounded-full border border-border bg-elevated px-2.5 py-1 text-xs text-muted-foreground">
              {result ? result.sources.length : sources.length} items
            </span>
          </div>
          <p className="text-xs leading-5 text-muted-foreground">
            Provenance is visible here. URLs and excerpts are provided by the researcher and are not fetched in this studio.
          </p>
          <Separator />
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
                <article key={`${source.title}-${index}`} className="rounded-[var(--radius-md)] border border-border bg-background p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="rounded-full border border-border bg-elevated px-2.5 py-1 font-mono text-xs text-muted-foreground">
                      Pending citation
                    </span>
                    <button
                      type="button"
                      aria-label={`Remove ${source.title}`}
                      onClick={() => removeSource(index)}
                      className="grid size-8 place-items-center rounded-full text-muted-foreground transition hover:bg-elevated hover:text-foreground"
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
            <div className="flex flex-col items-start gap-3 rounded-[var(--radius-md)] border border-dashed border-border bg-background p-4">
              <span className="grid size-10 place-items-center rounded-full border border-border bg-elevated text-muted-foreground">
                <BookOpen aria-hidden="true" className="size-4" />
              </span>
              <div>
                <h3 className="text-sm font-semibold text-foreground">No references attached</h3>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  Add a URL and a supporting excerpt or paste document text to create an evidence card.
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
        <div className="flex min-h-full flex-col gap-5 p-5">
          <div className="flex items-start justify-between gap-3 border-b border-border pb-4">
            <div>
              <p className="text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground">Evidence library</p>
              <h2 className="mt-1 text-lg font-semibold tracking-tight">Attach a source</h2>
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
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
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
            <div className="space-y-3 border-t border-border pt-4">
              <h3 className="text-sm font-semibold text-foreground">Attached references</h3>
              {sources.map((source, index) => (
                <div key={`${source.title}-${index}`} className="flex items-start justify-between gap-3 rounded-[var(--radius-md)] border border-border bg-background p-3">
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

      <footer className="mx-auto flex w-full max-w-screen-2xl flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-4 text-xs text-muted-foreground">
        <span>Kavora Research · evidence-led synthesis</span>
        <Link href="/" className="inline-flex items-center gap-1 transition hover:text-foreground">
          Return to workspace
          <ArrowUpRight aria-hidden="true" className="size-3.5" />
        </Link>
      </footer>
    </div>
  );
}

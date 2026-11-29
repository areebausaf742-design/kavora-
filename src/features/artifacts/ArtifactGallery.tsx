'use client';

import { useMemo, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  GitCompareArrows,
  Plus,
  Search,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { formatCompactTokens } from '@/lib/token-estimator';
import {
  ARTIFACT_CATEGORIES,
  FLAGSHIP_ARTIFACTS,
  bumpVersion,
  createRevision,
  diffArtifact,
  EMPTY_ARTIFACT_SNAPSHOT,
  filterArtifacts,
  getThreadArtifactSnapshot,
  splitLines,
  type ArtifactCategoryFilter,
  type ArtifactItem,
} from '@/features/artifacts/artifact-store';

type ViewMode = 'source' | 'diff' | 'spec';

const STUDIO_NAV_LINKS: ReadonlyArray<{ href: string; label: string }> = [
  { href: '/', label: 'Workspace' },
  { href: '/compare', label: 'Compare' },
  { href: '/workflows', label: 'Workflows' },
  { href: '/memory', label: 'Memory' },
  { href: '/artifacts', label: 'Artifacts' },
] as const;

const subscribeToThreadArtifacts = () => () => {};
const getServerThreadSnapshot = (): readonly ArtifactItem[] => EMPTY_ARTIFACT_SNAPSHOT;

const EXTENSIONS: Record<string, string> = {
  TypeScript: 'ts',
  TSX: 'tsx',
  SQL: 'sql',
  Markdown: 'md',
  Text: 'txt',
};

function lineBadge(value: number): string {
  return `${value.toLocaleString('en-US')} lines`;
}

function SourceView({ artifact }: { artifact: ArtifactItem }) {
  const lines = artifact.code.split('\n');
  return (
    <div className="overflow-x-auto rounded-[var(--radius-md)] border border-border/60 bg-background py-3">
      <pre aria-label={`${artifact.title} source`} className="min-w-full font-mono text-xs leading-relaxed">
        <code className="block">
          {lines.map((line, index) => (
            <span key={index} data-line={index + 1} className="flex items-start gap-3 px-3">
              <span className="w-[var(--space-8)] shrink-0 select-none text-right tabular-nums text-muted-foreground">
                {index + 1}
              </span>
              <span className="whitespace-pre text-foreground">{line || ' '}</span>
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
}

function DiffView({ artifact }: { artifact: ArtifactItem }) {
  const diff = useMemo(() => diffArtifact(artifact), [artifact]);
  const marker: Record<string, string> = { added: '+', removed: '-', unchanged: ' ' };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
        <span className="tabular-nums text-success">+{diff.addedLines} added</span>
        <span className="tabular-nums text-danger">−{diff.removedLines} removed</span>
        <span className="tabular-nums">{diff.unchangedLines} unchanged</span>
        <span className="tabular-nums">
          v{diff.previousVersion} → v{diff.currentVersion}
        </span>
      </div>
      <div className="overflow-x-auto rounded-[var(--radius-md)] border border-border/60 bg-background">
        <pre
          aria-label={`${artifact.title} version diff`}
          className="min-w-full py-3 font-mono text-xs leading-relaxed"
        >
          <code className="block">
            {diff.lines.map((line, index) => (
              <span
                key={index}
                data-kind={line.kind}
                className={
                  line.kind === 'added'
                    ? 'flex items-start gap-2 bg-success/10 px-3'
                    : line.kind === 'removed'
                      ? 'flex items-start gap-2 bg-danger/10 px-3'
                      : 'flex items-start gap-2 px-3'
                }
              >
                <span className="w-[var(--space-6)] shrink-0 select-none text-right tabular-nums text-muted-foreground">
                  {line.oldLineNumber ?? ''}
                </span>
                <span className="w-[var(--space-6)] shrink-0 select-none text-right tabular-nums text-muted-foreground">
                  {line.newLineNumber ?? ''}
                </span>
                <span
                  className={
                    line.kind === 'added'
                      ? 'w-[var(--space-3)] shrink-0 select-none text-success'
                      : line.kind === 'removed'
                        ? 'w-[var(--space-3)] shrink-0 select-none text-danger'
                        : 'w-[var(--space-3)] shrink-0 select-none text-muted-foreground'
                  }
                  aria-hidden="true"
                >
                  {marker[line.kind]}
                </span>
                <span className="whitespace-pre text-foreground">{line.value || ' '}</span>
              </span>
            ))}
          </code>
        </pre>
      </div>
    </div>
  );
}

function SpecView({ artifact }: { artifact: ArtifactItem }) {
  const diff = useMemo(() => diffArtifact(artifact), [artifact]);
  const rows = [
    { label: 'Category', value: artifact.category },
    { label: 'Language', value: artifact.language },
    { label: 'Revision', value: `v${artifact.version}` },
    { label: 'Lines', value: artifact.lineCount.toLocaleString('en-US') },
    { label: 'Tokens', value: formatCompactTokens(artifact.tokenCount) },
    { label: 'Updated', value: artifact.updatedAt },
  ];
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">Specification summary</h3>
        <p className="max-w-[var(--reading-width)] text-sm text-muted-foreground">
          {artifact.summary}
        </p>
      </div>
      <dl className="grid gap-4 border-y border-border/60 py-4 sm:grid-cols-2 lg:grid-cols-3">
        {rows.map((row) => (
          <div key={row.label} className="flex flex-col gap-1">
            <dt className="text-xs text-muted-foreground">{row.label}</dt>
            <dd className="truncate text-sm font-medium">{row.value}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">Revision posture</h3>
        <p className="text-sm text-muted-foreground">
          {diff.hasPrevious
            ? `Compared with v${diff.previousVersion}, this revision adds ${diff.addedLines} lines, removes ${diff.removedLines} lines, and keeps ${diff.unchangedLines} lines unchanged.`
            : 'This is the first recorded revision, so there is no prior delta to compare.'}
        </p>
        <p className="tabular-nums text-xs text-muted-foreground">
          {diff.currentLineCount} current lines · {artifact.tokenCount.toLocaleString('en-US')} estimated tokens · {artifact.source === 'thread' ? 'captured from a workspace thread' : 'library entry'}
        </p>
      </div>
    </div>
  );
}

export function ArtifactGallery() {
  const threadArtifacts = useSyncExternalStore(
    subscribeToThreadArtifacts,
    getThreadArtifactSnapshot,
    getServerThreadSnapshot,
  );
  const [revisions, setRevisions] = useState<ArtifactItem[]>([]);
  const [activeCategory, setActiveCategory] = useState<ArtifactCategoryFilter>('All');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string>(FLAGSHIP_ARTIFACTS[0]?.id ?? '');
  const [viewMode, setViewMode] = useState<ViewMode>('source');
  const [copied, setCopied] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftSummary, setDraftSummary] = useState('');
  const [draftCode, setDraftCode] = useState('');

  const artifacts = useMemo(
    () => [...revisions, ...threadArtifacts, ...FLAGSHIP_ARTIFACTS],
    [revisions, threadArtifacts],
  );

  const filtered = useMemo(
    () => filterArtifacts(artifacts, { category: activeCategory, query }),
    [artifacts, activeCategory, query],
  );

  const selected = useMemo(
    () => artifacts.find((artifact) => artifact.id === selectedId) ?? filtered[0] ?? artifacts[0],
    [artifacts, filtered, selectedId],
  );

  const diffSummary = useMemo(
    () => (selected ? diffArtifact(selected) : null),
    [selected],
  );

  const views: { id: ViewMode; label: string }[] = selected
    ? [
        { id: 'source', label: 'Source Code' },
        {
          id: 'diff',
          label: `Version Diff v${diffSummary?.previousVersion ?? '1'} → v${selected.version}`,
        },
        { id: 'spec', label: 'Spec Summary' },
      ]
    : [];

  async function handleCopy() {
    if (!selected) return;
    try {
      if (!navigator.clipboard) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(selected.code);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  function handleDownload() {
    if (!selected || typeof document === 'undefined') return;
    const extension = EXTENSIONS[selected.language] ?? 'txt';
    const blob = new Blob([selected.code], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${selected.id || 'artifact'}.${extension}`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  }

  function openRevisionDialog() {
    if (!selected) return;
    setDraftTitle(selected.title);
    setDraftSummary(selected.summary);
    setDraftCode(selected.code);
    setDialogOpen(true);
  }

  function handleCreateRevision() {
    if (!selected || !draftCode.trim()) return;
    const nextVersion = bumpVersion(selected.version);
    const revision = createRevision(
      selected,
      { title: draftTitle, code: draftCode, summary: draftSummary },
      {
        id: `${selected.id}-v${nextVersion.replace('.', '-')}`,
        updatedAt: new Date().toISOString().slice(0, 10),
      },
    );
    setRevisions((current) => [revision, ...current]);
    setSelectedId(revision.id);
    setViewMode('diff');
    setDialogOpen(false);
  }

  return (
    <main className="min-h-dvh bg-background text-foreground">
      <header className="border-b border-border/60 bg-background">
        <div className="mx-auto flex w-full max-w-[var(--page-max-width)] flex-col gap-5 px-5 py-6 md:px-8">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <Link
              href="/"
              aria-label="← Workspace"
              className="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition hover:text-foreground"
            >
              <ArrowLeft aria-hidden="true" className="size-3.5" />
              Workspace
            </Link>
            <nav aria-label="Studio navigation" className="flex flex-wrap items-center gap-x-5 gap-y-2">
              {STUDIO_NAV_LINKS.map((link) => (
                <Link
                  key={link.href}
                  href={link.href}
                  aria-current={link.href === '/artifacts' ? 'page' : undefined}
                  className="text-sm text-muted-foreground transition hover:text-foreground aria-[current=page]:font-medium aria-[current=page]:text-foreground"
                >
                  {link.label}
                </Link>
              ))}
            </nav>
          </div>

          <div className="min-w-0">
            <h1
              aria-label="Kavora Artifacts · Code & Specification Workbench"
              className="text-xl font-semibold tracking-tight sm:text-2xl"
            >
              Artifacts
            </h1>
            <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
              Browse generated code, architecture specs, and version diffs from your workspace.
            </p>
          </div>

          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Artifact categories">
              {ARTIFACT_CATEGORIES.map((category) => (
                <Button
                  key={category}
                  type="button"
                  size="sm"
                  variant={activeCategory === category ? 'secondary' : 'ghost'}
                  aria-pressed={activeCategory === category}
                  onClick={() => setActiveCategory(category)}
                >
                  {category}
                </Button>
              ))}
            </div>
            <div className="relative w-full md:w-72">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 left-3 my-auto size-4 text-muted-foreground"
              />
              <Input
                aria-label="Search artifacts"
                placeholder="Search artifacts"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                className="pl-9"
              />
            </div>
          </div>
        </div>
      </header>

      <div className="mx-auto grid w-full max-w-[var(--page-max-width)] gap-8 px-5 py-8 md:px-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] lg:items-start">
        <section aria-label="Artifact library" className="flex flex-col gap-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-xs font-medium text-muted-foreground">Artifact library</h2>
            <span className="tabular-nums text-xs text-muted-foreground">
              {filtered.length} of {artifacts.length}
            </span>
          </div>
          {filtered.length === 0 ? (
            <p className="py-6 text-sm text-muted-foreground">
              No artifacts match the current category and search.
            </p>
          ) : (
            <ul className="divide-y divide-border/60 border-y border-border/60">
              {filtered.map((artifact) => {
                const isSelected = selected?.id === artifact.id;
                return (
                  <li key={artifact.id}>
                    <button
                      type="button"
                      aria-pressed={isSelected}
                      aria-label={`Artifact: ${artifact.title}`}
                      onClick={() => {
                        setSelectedId(artifact.id);
                        setCopied(false);
                      }}
                      className={
                        isSelected
                          ? 'flex w-full flex-col gap-1.5 bg-elevated px-3.5 py-3.5 text-left transition'
                          : 'flex w-full flex-col gap-1.5 px-3.5 py-3.5 text-left transition hover:bg-elevated/60'
                      }
                    >
                      <span className="flex items-baseline justify-between gap-3">
                        <span className="text-sm font-medium text-foreground">{artifact.title}</span>
                        <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                          v{artifact.version}
                        </span>
                      </span>
                      <span className="line-clamp-2 text-xs text-muted-foreground">
                        {artifact.summary}
                      </span>
                      <span className="flex flex-wrap items-center gap-2 pt-0.5 text-xs text-muted-foreground">
                        <span>{artifact.language}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{lineBadge(artifact.lineCount)}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          {formatCompactTokens(artifact.tokenCount)} tokens
                        </span>
                        {artifact.source === 'thread' ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-foreground">Thread</span>
                          </>
                        ) : null}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section
          aria-label="Code and diff inspector"
          className="flex min-w-0 min-h-[var(--space-24)] flex-col gap-5 rounded-[var(--radius-lg)] border border-border/60 bg-surface p-4 sm:p-6"
        >
          {selected ? (
            <>
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex min-w-0 flex-col gap-1">
                  <p className="text-xs text-muted-foreground">{selected.category}</p>
                  <h2 className="truncate text-lg font-semibold tracking-tight">
                    {selected.title}
                  </h2>
                  <p className="tabular-nums text-xs text-muted-foreground">
                    v{selected.version} · updated {selected.updatedAt} ·{' '}
                    {selected.lineCount.toLocaleString('en-US')} lines ·{' '}
                    {formatCompactTokens(selected.tokenCount)} tokens
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" variant="ghost" size="sm" className="min-h-[44px]" onClick={handleCopy}>
                    {copied ? (
                      <Check aria-hidden="true" className="size-4" />
                    ) : (
                      <Copy aria-hidden="true" className="size-4" />
                    )}
                    {copied ? 'Copied' : 'Copy Code'}
                  </Button>
                  <Button type="button" variant="ghost" size="sm" className="min-h-[44px]" onClick={handleDownload}>
                    <Download aria-hidden="true" className="size-4" />
                    Download File
                  </Button>
                  <Button type="button" size="sm" className="min-h-[44px]" onClick={openRevisionDialog}>
                    <Plus aria-hidden="true" className="size-4" />
                    Create New Artifact Revision
                  </Button>
                </div>
              </div>

              <div
                role="group"
                aria-label="Inspector view mode"
                className="flex w-full flex-wrap gap-1 border-y border-border/60 py-2"
              >
                {views.map((view) => (
                  <Button
                    key={view.id}
                    type="button"
                    size="sm"
                    variant={viewMode === view.id ? 'secondary' : 'ghost'}
                    aria-pressed={viewMode === view.id}
                    onClick={() => setViewMode(view.id)}
                  >
                    {view.id === 'diff' ? (
                      <GitCompareArrows aria-hidden="true" className="size-4" />
                    ) : null}
                    {view.label}
                  </Button>
                ))}
              </div>

              <div className="flex min-w-0 flex-col gap-3 overflow-x-auto">
                {viewMode === 'source' ? <SourceView artifact={selected} /> : null}
                {viewMode === 'diff' ? <DiffView artifact={selected} /> : null}
                {viewMode === 'spec' ? <SpecView artifact={selected} /> : null}
              </div>

              <Separator className="bg-border/60" />

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span className="tabular-nums">
                  {diffSummary
                    ? `${diffSummary.addedLines} added · ${diffSummary.removedLines} removed · ${diffSummary.unchangedLines} unchanged since v${diffSummary.previousVersion}`
                    : 'No prior revision'}
                </span>
                <span className="tabular-nums">
                  {splitLines(selected.code).length} comparable lines
                </span>
              </div>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              Select an artifact to inspect its source, revision diff, and specification.
            </p>
          )}
        </section>
      </div>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent showCloseButton={false} className="top-auto bottom-0 left-0 max-h-[90dvh] w-full max-w-full translate-x-0 translate-y-0 overflow-y-auto rounded-b-none md:top-1/2 md:bottom-auto md:left-1/2 md:max-w-[var(--dialog-max-width)] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-[var(--radius-lg)]">
          <DialogHeader>
            <Button type="button" variant="outline" className="min-h-[44px] self-end" onClick={() => setDialogOpen(false)} aria-label="Close revision dialog">Close</Button>
            <DialogTitle>Create new artifact revision</DialogTitle>
            <DialogDescription>
              The current code becomes the comparison baseline, and the new revision is bumped to
              the next version.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="revision-title">Title</Label>
              <Input
                id="revision-title"
                value={draftTitle}
                onChange={(event) => setDraftTitle(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="revision-summary">Summary</Label>
              <Textarea
                id="revision-summary"
                rows={2}
                value={draftSummary}
                onChange={(event) => setDraftSummary(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="revision-code">Code</Label>
              <Textarea
                id="revision-code"
                rows={10}
                className="font-mono text-xs"
                value={draftCode}
                onChange={(event) => setDraftCode(event.target.value)}
              />
              <p className="tabular-nums text-xs text-muted-foreground">
                {splitLines(draftCode).length} lines · next version v{bumpVersion(selected?.version ?? '1.0')}
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>
              Cancel
            </Button>
            <Button type="button" onClick={handleCreateRevision} disabled={!draftCode.trim()}>
              Save revision
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </main>
  );
}

"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Pin, Plus, RotateCcw, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { chunkDocument, retrieveRelevantChunks, DEFAULT_TOKEN_BUDGET } from "@/lib/context-chunker";
import { estimateMarkdownTokens } from "@/lib/token-estimator";
import {
  addMemory,
  filterMemories,
  getPinnedTokenTotal,
  loadMemories,
  MEMORY_BUDGET_TOKENS,
  MEMORY_CATEGORIES,
  removeMemory,
  resetMemories,
  saveMemories,
  syncVaultToServerRag,
  searchServerHybridRag,
  type HybridSearchResult,
  togglePinned,
  type MemoryCategory,
  type MemoryItem,
} from "./memory-store";

type CategoryFilter = MemoryCategory | "All";

const RETRIEVAL_BUDGET = DEFAULT_TOKEN_BUDGET;

export function MemoryVault() {
  const [memories, setMemories] = useState<MemoryItem[]>(() => loadMemories());
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("All");
  const [searchQuery, setSearchQuery] = useState("");
  const [hybridMode, setHybridMode] = useState(false);
  const [hybridResults, setHybridResults] = useState<HybridSearchResult[]>([]);
  const syncQueue = useRef<Promise<unknown>>(Promise.resolve());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [retrievalQuery, setRetrievalQuery] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newCategory, setNewCategory] = useState<MemoryCategory>("Architecture");
  const [newContent, setNewContent] = useState("");

  useEffect(() => {
    saveMemories(memories);
    syncQueue.current = syncQueue.current.catch(() => {}).then(() => syncVaultToServerRag(memories));
    void syncQueue.current.catch(() => {});
  }, [memories]);

  useEffect(() => {
    if (!hybridMode || !searchQuery.trim()) return;
    let active = true;
    void syncQueue.current.catch(() => {}).then(() => searchServerHybridRag(searchQuery, 100)).then((results) => {
      if (active) setHybridResults(results);
    });
    return () => { active = false; };
  }, [hybridMode, searchQuery, memories]);

  const pinnedTotal = getPinnedTokenTotal(memories);
  const pinnedCount = memories.filter((item) => item.pinned).length;
  const budgetPercent = Math.min(
    100,
    Math.round((pinnedTotal / MEMORY_BUDGET_TOKENS) * 100),
  );

  const filtered = useMemo(
    () => filterMemories(memories, { category: categoryFilter, query: searchQuery }),
    [memories, categoryFilter, searchQuery],
  );

  const selectedMemory = useMemo(
    () =>
      memories.find((item) => item.id === selectedId) ??
      filtered[0] ??
      memories[0] ??
      null,
    [memories, selectedId, filtered],
  );

  const selectedChunks = useMemo(
    () => (selectedMemory ? chunkDocument(selectedMemory.content) : []),
    [selectedMemory],
  );

  const retrievalResults = useMemo(
    () =>
      retrievalQuery.trim()
        ? retrieveRelevantChunks(retrievalQuery, memories, {
            topK: 5,
            tokenBudget: RETRIEVAL_BUDGET,
          })
        : [],
    [retrievalQuery, memories],
  );

  const retrievalCost = retrievalResults.reduce(
    (sum, result) => sum + result.chunk.tokenCount,
    0,
  );

  const injectedKeys = useMemo(
    () => new Set(retrievalResults.map((result) => `${result.sourceId}:${result.chunk.id}`)),
    [retrievalResults],
  );

  const handleTogglePin = (id: string) => {
    setMemories((previous) => togglePinned(previous, id));
  };

  const handleDelete = (id: string) => {
    setMemories((previous) => removeMemory(previous, id));
    if (selectedId === id) setSelectedId(null);
  };

  const handleReset = () => {
    const fresh = resetMemories();
    setMemories(fresh);
    setSelectedId(null);
    setRetrievalQuery("");
    setSearchQuery("");
    setCategoryFilter("All");
  };

  const handleCreate = () => {
    const title = newTitle.trim();
    const content = newContent.trim();
    if (!title || !content) return;
    const next = addMemory(memories, { title, category: newCategory, content });
    setMemories(next);
    setSelectedId(next[next.length - 1].id);
    setNewTitle("");
    setNewContent("");
    setNewCategory("Architecture");
    setDialogOpen(false);
  };

  const newContentTokens = newContent.trim() ? estimateMarkdownTokens(newContent) : 0;

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border bg-background">
        <div className="mx-auto flex max-w-[var(--page-max-width)] flex-wrap items-center justify-between gap-4 px-5 py-4 md:px-8">
          <div className="flex items-center gap-4">
            <Link
              href="/"
              className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
              aria-label="Back to Kavora workspace"
            >
              <ArrowLeft aria-hidden="true" />
              <span>Back to workspace</span>
            </Link>
            <Separator orientation="vertical" />
            <div className="flex flex-col gap-1">
              <p className="text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground">
                Kavora Memory
              </p>
              <h1 className="text-xl font-semibold tracking-tight">
                {"Kavora Memory · Context & Knowledge Vault"}
              </h1>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <div
              aria-label="Active Context Budget"
              className="flex min-w-56 flex-col gap-2 rounded-[var(--radius-md)] border border-border bg-surface px-4 py-3"
            >
              <span className="text-xs uppercase tracking-[var(--tracking-wide)] text-muted-foreground">
                Active Context Budget
              </span>
              <span className="tabular-nums text-sm font-medium">
                {pinnedTotal} tokens pinned
              </span>
              <span className="tabular-nums text-xs text-muted-foreground">
                {pinnedCount} active memories · budget {MEMORY_BUDGET_TOKENS} tokens
              </span>
              <span
                role="progressbar"
                aria-label="Pinned token budget used"
                aria-valuenow={budgetPercent}
                aria-valuemin={0}
                aria-valuemax={100}
                className="block h-2 w-full overflow-hidden rounded-[var(--radius-sm)] bg-elevated"
              >
                <span
                  className="block h-full rounded-[var(--radius-sm)] bg-accent"
                  style={{ width: `${budgetPercent}%` }}
                />
              </span>
            </div>
            <Button variant="outline" size="sm" onClick={handleReset}>
              <RotateCcw aria-hidden="true" />
              Reset vault
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto grid max-w-[var(--page-max-width)] grid-cols-1 gap-6 px-5 py-6 md:px-8 lg:grid-cols-2">
        <section
          aria-label="Knowledge library"
          className="flex flex-col gap-4 rounded-[var(--radius-lg)] border border-border bg-surface p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold tracking-tight">Knowledge Library</h2>
            <span className="tabular-nums text-sm text-muted-foreground">
              {filtered.length} of {memories.length} entries
            </span>
          </div>

          <div role="group" aria-label="Filter by category" className="flex flex-wrap gap-2">
            {(["All", ...MEMORY_CATEGORIES] as const).map((category) => (
              <Button
                key={category}
                size="sm"
                variant={categoryFilter === category ? "primary" : "outline"}
                aria-pressed={categoryFilter === category}
                onClick={() => setCategoryFilter(category)}
              >
                {category}
              </Button>
            ))}
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="memory-search">Search memories</Label>
            <Input
              id="memory-search"
              placeholder="Search titles, categories, or content"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
          </div>

          <Button variant={hybridMode ? "primary" : "outline"} size="sm" aria-pressed={hybridMode} onClick={() => setHybridMode((value) => !value)}>
            Hybrid RAG Search (BM25 + Vector)
          </Button>
          {hybridMode && searchQuery.trim() ? (
            <div aria-label="Hybrid search results" className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-border bg-elevated p-4">
              {hybridResults.filter((result) => memories.some((entry) =>
                (result.chunkId === entry.id || result.chunkId.startsWith(`${entry.id}:`)) && entry.content.includes(result.text) &&
                (categoryFilter === "All" || entry.category === categoryFilter)
              )).slice(0, 5).map((result) => (
                <article key={result.chunkId} className="rounded-[var(--radius-sm)] border border-border bg-surface p-3">
                  <h3 className="text-sm font-medium">{result.title}</h3>
                  {result.source === "local" ? <p className="text-xs text-muted-foreground">Local keyword fallback; relevance scores unavailable</p> : (
                    <p className="tabular-nums text-xs text-muted-foreground">BM25 {result.bm25Score.toFixed(3)} · Vector {result.vectorScore.toFixed(3)} · RRF {result.fusedScore.toFixed(3)}</p>
                  )}
                  <p className="whitespace-pre-wrap text-sm text-muted-foreground">{result.text}</p>
                </article>
              ))}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => setDialogOpen(true)}>
              <Plus aria-hidden="true" />
              New Memory Entry
            </Button>
            <span className="text-xs text-muted-foreground">
              Add markdown Kavora can retrieve as context.
            </span>
          </div>

          <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>New Memory Entry</DialogTitle>
                <DialogDescription>
                  Add a knowledge entry Kavora can retrieve as context.
                </DialogDescription>
              </DialogHeader>
              <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-2">
                  <Label htmlFor="new-memory-title">Title</Label>
                  <Input
                    id="new-memory-title"
                    placeholder="e.g. Release checklist"
                    value={newTitle}
                    onChange={(event) => setNewTitle(event.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-2">
                  <span id="new-memory-category-label" className="text-sm font-medium">Category</span>
                  <div role="radiogroup" aria-labelledby="new-memory-category-label" className="flex flex-wrap gap-2">
                    {MEMORY_CATEGORIES.map((category) => (
                      <Button key={category} type="button" role="radio" aria-checked={newCategory === category}
                        variant={newCategory === category ? "primary" : "outline"} size="sm" onClick={() => setNewCategory(category)}>
                        {category}
                      </Button>
                    ))}
                  </div>
                </div>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="new-memory-content">Content (Markdown)</Label>
                  <Textarea
                    id="new-memory-content"
                    placeholder="Write headings, paragraphs, and lists Kavora should remember"
                    value={newContent}
                    onChange={(event) => setNewContent(event.target.value)}
                  />
                  <p className="tabular-nums text-xs text-muted-foreground">
                    {newContentTokens} tokens estimated
                  </p>
                </div>
                <div className="flex justify-end gap-2">
                  <Button variant="outline" onClick={() => setDialogOpen(false)}>
                    Cancel
                  </Button>
                  <Button
                    onClick={handleCreate}
                    disabled={!newTitle.trim() || !newContent.trim()}
                  >
                    Save memory
                  </Button>
                </div>
              </div>
            </DialogContent>
          </Dialog>

          <Separator />

          {filtered.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No memories match the current filter.
            </p>
          ) : (
            <ul className="flex flex-col gap-3">
              {filtered.map((item) => {
                const isSelected = selectedMemory?.id === item.id;
                return (
                  <li key={item.id}>
                    <article
                      onClick={() => setSelectedId(item.id)}
                      data-selected={isSelected}
                      aria-label={`Memory: ${item.title}`}
                      className={
                        isSelected
                          ? "flex cursor-pointer items-start justify-between gap-3 rounded-[var(--radius-md)] border border-accent bg-elevated p-4"
                          : "flex cursor-pointer items-start justify-between gap-3 rounded-[var(--radius-md)] border border-border bg-background p-4"
                      }
                    >
                      <div className="flex min-w-0 flex-col gap-2">
                        <h3 className="text-sm font-medium">{item.title}</h3>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-[var(--radius-sm)] border border-border bg-elevated px-2 py-1 text-xs">
                            {item.category}
                          </span>
                          <span className="tabular-nums rounded-[var(--radius-sm)] border border-border bg-background px-2 py-1 text-xs text-muted-foreground">
                            {item.tokenCount} tokens
                          </span>
                          {item.pinned ? (
                            <span className="rounded-[var(--radius-sm)] bg-accent px-2 py-1 text-xs text-primary-foreground">
                              Active
                            </span>
                          ) : null}
                        </div>
                        <p className="line-clamp-3 text-sm text-muted-foreground">
                          {item.content}
                        </p>
                      </div>
                      <div className="flex shrink-0 flex-col gap-2">
                        <Button
                          size="sm"
                          variant={item.pinned ? "secondary" : "outline"}
                          aria-pressed={item.pinned}
                          aria-label={
                            item.pinned ? `Unpin ${item.title}` : `Pin ${item.title}`
                          }
                          onClick={(event) => {
                            event.stopPropagation();
                            handleTogglePin(item.id);
                          }}
                        >
                          <Pin aria-hidden="true" />
                          {item.pinned ? "Active" : "Pin"}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Delete ${item.title}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            handleDelete(item.id);
                          }}
                        >
                          <Trash2 aria-hidden="true" />
                          Delete
                        </Button>
                      </div>
                    </article>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section
          aria-label="Live Context Simulator"
          className="flex flex-col gap-4 rounded-[var(--radius-lg)] border border-border bg-surface p-5"
        >
          <div className="flex flex-col gap-2">
            <h2 className="text-base font-semibold tracking-tight">Live Context Simulator</h2>
            <p className="text-sm text-muted-foreground">
              Chunk Inspector for the selected memory. Ask a question to preview retrieval.
            </p>
          </div>

          {selectedMemory ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border border-border bg-background p-4">
              <div className="flex min-w-0 flex-col gap-1">
                <h3 className="truncate text-sm font-medium">{selectedMemory.title}</h3>
                <span className="text-xs text-muted-foreground">{selectedMemory.category}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="tabular-nums rounded-[var(--radius-sm)] border border-border bg-elevated px-2 py-1 text-xs text-muted-foreground">
                  {selectedMemory.tokenCount} tokens
                </span>
                <span className="tabular-nums rounded-[var(--radius-sm)] border border-border bg-elevated px-2 py-1 text-xs text-muted-foreground">
                  {selectedChunks.length} chunks
                </span>
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              Select a memory to inspect its chunks.
            </p>
          )}

          <div className="flex flex-col gap-2">
            <Label htmlFor="retrieval-query">Test Retrieval Query</Label>
            <Input
              id="retrieval-query"
              placeholder="e.g. How should I style buttons?"
              value={retrievalQuery}
              onChange={(event) => setRetrievalQuery(event.target.value)}
            />
            <p className="tabular-nums text-xs text-muted-foreground">
              Retrieval budget {RETRIEVAL_BUDGET} tokens · top 5 chunks
            </p>
          </div>

          {retrievalQuery.trim() ? (
            <div
              aria-label="Retrieval results"
              className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-border bg-background p-4"
            >
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-sm font-medium">Injected chunks</h3>
                <span className="tabular-nums text-sm font-medium">
                  {retrievalCost} tokens
                </span>
              </div>
              <p className="tabular-nums text-xs text-muted-foreground">
                Total injected: {retrievalCost} tokens across {retrievalResults.length} chunks
              </p>
              {retrievalResults.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No relevant chunks found for this query.
                </p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {retrievalResults.map((result) => (
                    <li
                      key={`${result.sourceId}-${result.chunk.id}`}
                      className="flex flex-col gap-1 rounded-[var(--radius-sm)] border border-border bg-elevated p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-medium">
                          {result.sourceTitle} · {result.chunk.heading}
                        </span>
                        <span className="tabular-nums text-xs text-muted-foreground">
                          {result.chunk.tokenCount} tokens · score {result.score.toFixed(2)}
                        </span>
                      </div>
                      <p className="text-sm text-muted-foreground">{result.chunk.content}</p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}

          <Separator />

          <div className="flex flex-col gap-3">
            <h3 className="text-sm font-medium">Semantic chunks</h3>
            {selectedChunks.length === 0 ? (
              <p className="text-sm text-muted-foreground">No chunks to inspect.</p>
            ) : (
              <ol className="flex flex-col gap-3">
                {selectedChunks.map((chunk) => {
                  const isInjected = selectedMemory
                    ? injectedKeys.has(`${selectedMemory.id}:${chunk.id}`)
                    : false;
                  return (
                    <li
                      key={chunk.id}
                      data-injected={isInjected}
                      className={
                        isInjected
                          ? "flex flex-col gap-2 rounded-[var(--radius-md)] border border-accent bg-elevated p-4"
                          : "flex flex-col gap-2 rounded-[var(--radius-md)] border border-border bg-background p-4"
                      }
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-medium">
                          Chunk {chunk.index + 1} · {chunk.heading}
                        </span>
                        <span className="flex items-center gap-2">
                          <span className="tabular-nums text-xs text-muted-foreground">
                            {chunk.tokenCount} tokens
                          </span>
                          {isInjected ? (
                            <span className="rounded-[var(--radius-sm)] bg-accent px-2 py-1 text-xs text-primary-foreground">
                              Injected
                            </span>
                          ) : null}
                        </span>
                      </div>
                      <p className="whitespace-pre-wrap text-sm text-muted-foreground">
                        {chunk.content}
                      </p>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}

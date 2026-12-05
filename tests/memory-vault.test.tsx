import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { chunkDocument, retrieveRelevantChunks, tokenize } from "@/lib/context-chunker";
import {
  addMemory,
  DEFAULT_MEMORIES,
  deriveMemoryTitle,
  filterMemories,
  getPinnedTokenTotal,
  loadMemories,
  MEMORY_STORAGE_KEY,
  parseMemories,
  removeMemory,
  resetMemories,
  saveMemories,
  togglePinned,
  updateMemory,
} from "@/features/memory/memory-store";
import { MemoryVault } from "@/features/memory/MemoryVault";

const HASH = String.fromCharCode(35);
const FENCE_TS = "```tsx";
const FENCE_END = "```";

function heading(level: number, text: string): string {
  return `${HASH.repeat(level)} ${text}`;
}

beforeAll(() => {
  window.matchMedia = vi.fn().mockImplementation(() => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  window.PointerEvent = MouseEvent as typeof PointerEvent;
  window.HTMLElement.prototype.hasPointerCapture = () => false;
  window.HTMLElement.prototype.setPointerCapture = vi.fn();
  window.HTMLElement.prototype.releasePointerCapture = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

beforeEach(() => {
  localStorage.clear();
});

describe("semantic chunking", () => {
  it("splits markdown by headings and paragraphs with token counts", () => {
    const doc = [
      heading(2, "Design Tokens"),
      "",
      "First paragraph about tokens and surfaces.",
      "",
      "Second paragraph about borders and accents.",
      "",
      heading(2, "Zero Raw Pixel Law"),
      "",
      "Never use raw values in components.",
    ].join("\n");
    const chunks = chunkDocument(doc);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    expect(chunks[0].heading).toBe("Design Tokens");
    expect(chunks.some((chunk) => chunk.heading === "Zero Raw Pixel Law")).toBe(true);
    expect(chunks.every((chunk) => chunk.tokenCount > 0)).toBe(true);
    expect(chunks.every((chunk) => chunk.content.length > 0)).toBe(true);
    expect(chunks.every((chunk) => chunk.startLine <= chunk.endLine)).toBe(true);
    const starts = chunks.map((chunk) => chunk.startLine);
    expect([...starts].sort((a, b) => a - b)).toEqual(starts);
  });

  it("keeps fenced code together as one chunk", () => {
    const doc = [
      heading(2, "Example"),
      "",
      FENCE_TS,
      "const a = 1;",
      "",
      "const b = 2;",
      FENCE_END,
      "",
      "After code paragraph.",
    ].join("\n");
    const chunks = chunkDocument(doc);
    const codeChunk = chunks.find((chunk) => chunk.content.includes("const a"));
    expect(codeChunk).toBeDefined();
    expect(codeChunk?.content).toContain("const b");
  });

  it("splits long paragraphs to respect the token limit", () => {
    const long = Array.from(
      { length: 20 },
      (_, index) => `Sentence number ${index} explains tokens and surfaces.`,
    ).join(" ");
    const chunks = chunkDocument(long, { maxTokens: 20 });
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.tokenCount <= 20)).toBe(true);
  });

  it("returns no chunks for empty input and tokenizes without stopwords", () => {
    expect(chunkDocument("")).toEqual([]);
    expect(chunkDocument("   \n  ")).toEqual([]);
    const tokens = tokenize("What is the Design Token?");
    expect(tokens).toContain("design");
    expect(tokens).toContain("token");
    expect(tokens).not.toContain("the");
    expect(tokens).not.toContain("what");
  });
});

describe("relevance ranking within a token budget", () => {
  const sources = [
    {
      id: "a",
      title: "Design Tokens",
      content: [
        heading(2, "Tokens"),
        "",
        "Design tokens define colors and spacing for surfaces.",
      ].join("\n"),
    },
    {
      id: "b",
      title: "Cooking",
      content: [
        heading(2, "Recipes"),
        "",
        "Bake bread with flour and water in a hot oven.",
      ].join("\n"),
    },
  ];

  it("ranks the most relevant source first", () => {
    const results = retrieveRelevantChunks("design tokens colors surfaces", sources, {
      topK: 5,
      tokenBudget: 500,
    });
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].sourceId).toBe("a");
    expect(results.every((result) => result.score > 0)).toBe(true);
  });

  it("respects topK and the token budget", () => {
    const limited = retrieveRelevantChunks("design tokens", sources, {
      topK: 1,
      tokenBudget: 500,
    });
    expect(limited.length).toBeLessThanOrEqual(1);
    const budgeted = retrieveRelevantChunks("design tokens colors surfaces", sources, {
      topK: 5,
      tokenBudget: 500,
    });
    const total = budgeted.reduce((sum, result) => sum + result.chunk.tokenCount, 0);
    expect(total).toBeLessThanOrEqual(500);
    const tiny = retrieveRelevantChunks("design tokens colors surfaces", sources, {
      topK: 5,
      tokenBudget: 1,
    });
    expect(tiny.reduce((sum, result) => sum + result.chunk.tokenCount, 0)).toBeLessThanOrEqual(1);
  });

  it("boosts title matches and handles empty queries", () => {
    const titled = [
      { id: "x", title: "Alpha Guide", content: "Shared content about systems." },
      { id: "y", title: "Beta Guide", content: "Shared content about systems." },
    ];
    const results = retrieveRelevantChunks("alpha", titled, { topK: 5, tokenBudget: 500 });
    expect(results[0].sourceId).toBe("x");
    expect(retrieveRelevantChunks("   ", sources)).toEqual([]);
    expect(retrieveRelevantChunks("design", [])).toEqual([]);
  });
});

describe("deriveMemoryTitle", () => {
  it("names a memory after its first meaningful line, without Markdown marks", () => {
    expect(deriveMemoryTitle("## Release checklist\nRun the smoke suite.")).toBe("Release checklist");
    expect(deriveMemoryTitle("- Always cite the source\n- Keep answers short")).toBe("Always cite the source");
    expect(deriveMemoryTitle("**Bold start** and more")).toBe("Bold start and more");
    expect(deriveMemoryTitle("1. Ship on Tuesday")).toBe("Ship on Tuesday");
    expect(deriveMemoryTitle("> Quoted line")).toBe("Quoted line");
    expect(deriveMemoryTitle("See [the guide](https://example.test) first")).toBe("See the guide first");
  });

  it("skips blank lines and code fences", () => {
    expect(deriveMemoryTitle("\n\n   \nThe real first line")).toBe("The real first line");
    expect(deriveMemoryTitle("```ts\nconst a = 1;\n```")).toBe("const a = 1;");
  });

  it("caps the title at 60 characters on a word boundary", () => {
    const title = deriveMemoryTitle(
      "This is a very long sentence that keeps going and going well past the sixty character limit",
    );
    expect(title.length).toBeLessThanOrEqual(60);
    expect(title.length).toBeGreaterThan(20);
    expect(title.endsWith(" ")).toBe(false);
    expect("This is a very long sentence that keeps going and going well past the sixty character limit".startsWith(title)).toBe(true);
  });

  it("falls back to a neutral title when there is nothing to name", () => {
    expect(deriveMemoryTitle("")).toBe("Untitled memory");
    expect(deriveMemoryTitle("   \n  ")).toBe("Untitled memory");
  });
});

describe("memory store CRUD and pinning", () => {
  it("ships six rich defaults across all categories", () => {
    expect(DEFAULT_MEMORIES.length).toBe(6);
    const categories = new Set(DEFAULT_MEMORIES.map((item) => item.category));
    expect(categories.has("Architecture")).toBe(true);
    expect(categories.has("Codebase Rules")).toBe(true);
    expect(categories.has("Domain Knowledge")).toBe(true);
    expect(categories.has("Persona")).toBe(true);
    expect(DEFAULT_MEMORIES.every((item) => item.tokenCount > 0)).toBe(true);
    expect(DEFAULT_MEMORIES.every((item) => item.id && item.title && item.content)).toBe(true);
  });

  it("supports add, update, toggle, remove, totals, and filtering", () => {
    const base = [...DEFAULT_MEMORIES];
    const withNew = addMemory(base, {
      title: "New Rule",
      category: "Architecture",
      content: "New content about routing and layouts.",
    });
    expect(withNew.length).toBe(base.length + 1);
    const created = withNew[withNew.length - 1];
    expect(created.title).toBe("New Rule");
    expect(created.tokenCount).toBeGreaterThan(0);

    const updated = updateMemory(withNew, created.id, {
      title: "Updated Rule",
      content: "Updated content with more words about systems.",
    });
    expect(updated.find((item) => item.id === created.id)?.title).toBe("Updated Rule");
    expect(updated.find((item) => item.id === created.id)?.tokenCount).toBeGreaterThan(0);

    const toggled = togglePinned(updated, created.id);
    expect(toggled.find((item) => item.id === created.id)?.pinned).toBe(!created.pinned);

    const removed = removeMemory(toggled, created.id);
    expect(removed.find((item) => item.id === created.id)).toBeUndefined();

    const expectedTotal = DEFAULT_MEMORIES.filter((item) => item.pinned).reduce(
      (sum, item) => sum + item.tokenCount,
      0,
    );
    expect(getPinnedTokenTotal(DEFAULT_MEMORIES)).toBe(expectedTotal);
    expect(filterMemories(DEFAULT_MEMORIES, { category: "Persona" }).every((item) => item.category === "Persona")).toBe(true);
    expect(filterMemories(DEFAULT_MEMORIES, { query: "token" }).length).toBeGreaterThan(0);
  });

  it("persists safely and resets to defaults", () => {
    saveMemories(DEFAULT_MEMORIES);
    expect(loadMemories()).toEqual(DEFAULT_MEMORIES);
    expect(parseMemories("{broken")).toBeNull();
    expect(parseMemories(JSON.stringify([{ id: "x" }]))).toBeNull();
    localStorage.setItem(MEMORY_STORAGE_KEY, "{broken");
    expect(loadMemories()).toEqual(DEFAULT_MEMORIES);
    resetMemories();
    expect(localStorage.getItem(MEMORY_STORAGE_KEY)).toBeNull();
    expect(resetMemories()).toEqual(DEFAULT_MEMORIES);
  });
});

describe("MemoryVault interface", () => {
  it("renders the header, budget meter, library, and simulator", () => {
    render(<MemoryVault />);
    expect(
      screen.getByRole("heading", { name: "Kavora Memory · Context & Knowledge Vault" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/tokens pinned/)).toBeInTheDocument();
    expect(screen.getByLabelText("Search memories")).toBeInTheDocument();
    expect(screen.getByLabelText("Test Retrieval Query")).toBeInTheDocument();
    expect(screen.getByText("Live Context Simulator")).toBeInTheDocument();
    expect(screen.getByText(/Chunk Inspector/)).toBeInTheDocument();
    expect(screen.getAllByText("Design Token & Zero-Raw-Pixel Law").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Architecture" })).toBeInTheDocument();
    // Adding is the page's first job: the form is on the page, not behind a dialog.
    expect(screen.getByRole("heading", { name: "Add memory" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save memory" })).toBeInTheDocument();
  });

  it("filters by category and search and updates the budget on pin", () => {
    render(<MemoryVault />);
    const initialText = screen.getByText(/tokens pinned/).textContent ?? "";
    const initialTotal = Number(initialText.match(/\d+/)?.[0] ?? 0);
    fireEvent.click(screen.getByRole("button", { name: "Pin API Security & Rate-Limit Spec" }));
    const updatedText = screen.getByText(/tokens pinned/).textContent ?? "";
    const updatedTotal = Number(updatedText.match(/\d+/)?.[0] ?? 0);
    expect(updatedTotal).toBeGreaterThan(initialTotal);

    fireEvent.click(screen.getByRole("button", { name: "Persona" }));
    expect(screen.getAllByText("Executive Communication Style").length).toBeGreaterThan(0);
    expect(screen.queryAllByText("Design Token & Zero-Raw-Pixel Law")).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "All" }));
    fireEvent.change(screen.getByLabelText("Search memories"), {
      target: { value: "Next.js" },
    });
    expect(screen.getAllByText("Next.js App Router Conventions").length).toBeGreaterThan(0);
    expect(screen.queryAllByText("Executive Communication Style")).toHaveLength(0);
  });

  it("highlights injected chunks and shows the exact token cost", () => {
    render(<MemoryVault />);
    fireEvent.change(screen.getByLabelText("Test Retrieval Query"), {
      target: { value: "design tokens surfaces" },
    });
    expect(screen.getByText("Injected chunks")).toBeInTheDocument();
    expect(screen.getByText(/Total injected:/)).toBeInTheDocument();
    expect(screen.getAllByText("Injected").length).toBeGreaterThan(0);
  });

  it("creates a new memory from the inline form and clears it", () => {
    render(<MemoryVault />);
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "My Custom Rule" },
    });
    fireEvent.change(screen.getByLabelText("Content (Markdown)"), {
      target: { value: "Custom content about custom systems and tokens." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save memory" }));
    expect(screen.getAllByText("My Custom Rule").length).toBeGreaterThan(0);
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Content (Markdown)") as HTMLTextAreaElement).value).toBe("");
  });

  it("saves a memory without a title by naming it after its first line", () => {
    render(<MemoryVault />);
    fireEvent.change(screen.getByLabelText("Content (Markdown)"), {
      target: { value: "## Release checklist\nRun the smoke suite before tagging." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save memory" }));
    expect(screen.getAllByText("Release checklist").length).toBeGreaterThan(0);
  });

  it("keeps Save memory disabled until there is content to save", () => {
    render(<MemoryVault />);
    expect(screen.getByRole("button", { name: "Save memory" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Only a title" } });
    expect(screen.getByRole("button", { name: "Save memory" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Content (Markdown)"), { target: { value: "Now there is content." } });
    expect(screen.getByRole("button", { name: "Save memory" })).toBeEnabled();
  });

  it("saves with Mod+Enter from the content field", () => {
    render(<MemoryVault />);
    const content = screen.getByLabelText("Content (Markdown)");
    fireEvent.change(content, { target: { value: "Keyboard saved note" } });
    fireEvent.keyDown(content, { key: "Enter", metaKey: true });
    expect(screen.getAllByText("Keyboard saved note").length).toBeGreaterThan(0);
  });
});

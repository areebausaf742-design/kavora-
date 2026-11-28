import { createElement } from "react";
import { beforeAll, afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  DEFAULT_MEMORIES,
  MEMORY_STORAGE_KEY,
  loadMemories,
  searchServerHybridRag,
  syncVaultToServerRag,
  syncVaultToServerRagWithStatus,
} from "@/features/memory/memory-store";
import { MemoryVault } from "@/features/memory/MemoryVault";

const doc = DEFAULT_MEMORIES[0];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Stubs global fetch so every call gets a fresh, single-use Response. */
function stubJsonFetch(body: unknown, status = 200): void {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(() => Promise.resolve(jsonResponse(body, status))),
  );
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

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  localStorage.clear();
});

describe("memory sync durability truthfulness (Findings #3/#4)", () => {
  it("does not claim durable persistence when the server reports persisted: false", async () => {
    stubJsonFetch({ documentsIndexed: 1, chunksIndexed: 2, persisted: false });

    const status = await syncVaultToServerRagWithStatus([doc]);
    expect(status.state).toBe("local-only");
    expect(status.durable).toBe(false);
    expect(status.message).toMatch(/local-only/i);
    expect(status.message).toMatch(/browser only/i);

    const outcome = await syncVaultToServerRag([doc]);
    expect(outcome.durable).toBe(false);
    expect(outcome.state).toBe("local-only");
    expect(outcome).not.toEqual({ indexedCount: 1, chunkCount: 2 });
  });

  it("reports persistence unavailable for HTTP 503 without throwing or claiming sync", async () => {
    stubJsonFetch({ error: "PERSISTENCE_UNAVAILABLE" }, 503);

    const status = await syncVaultToServerRagWithStatus([doc]);
    expect(status.state).toBe("persistence-unavailable");
    expect(status.durable).toBe(false);
    expect(status.httpStatus).toBe(503);
    expect(status.indexedCount).toBe(0);

    const outcome = await syncVaultToServerRag([doc]);
    expect(outcome.durable).toBe(false);
    expect(outcome.state).toBe("persistence-unavailable");
    expect(outcome.indexedCount).toBe(0);
    expect(outcome.message).toMatch(/PERSISTENCE_UNAVAILABLE/);
  });

  it("reports sync disabled for HTTP 403 (RAG_SERVER_SYNC_DISABLED)", async () => {
    stubJsonFetch({ error: "RAG_SERVER_SYNC_DISABLED" }, 403);

    const status = await syncVaultToServerRagWithStatus([doc]);
    expect(status.state).toBe("sync-disabled");
    expect(status.durable).toBe(false);
    expect(status.httpStatus).toBe(403);

    const outcome = await syncVaultToServerRag([doc]);
    expect(outcome.durable).toBe(false);
    expect(outcome.state).toBe("sync-disabled");
    expect(outcome.message).toMatch(/RAG_SERVER_SYNC_DISABLED/);
  });

  it("reports rate limited for HTTP 429 without claiming sync", async () => {
    stubJsonFetch({ error: "Rate limit exceeded." }, 429);

    const status = await syncVaultToServerRagWithStatus([doc]);
    expect(status.state).toBe("rate-limited");
    expect(status.durable).toBe(false);
    expect(status.httpStatus).toBe(429);

    const outcome = await syncVaultToServerRag([doc]);
    expect(outcome.durable).toBe(false);
    expect(outcome.state).toBe("rate-limited");
    expect(outcome.message).toMatch(/rate limited/i);
  });

  it("marks durable server sync when the response confirms persistence", async () => {
    stubJsonFetch({ documentsIndexed: 1, chunksIndexed: 2, persisted: true });

    const status = await syncVaultToServerRagWithStatus([doc]);
    expect(status.state).toBe("synced");
    expect(status.durable).toBe(true);
    expect(status.indexedCount).toBe(1);
    expect(status.chunkCount).toBe(2);

    const outcome = await syncVaultToServerRag([doc]);
    expect(outcome).toEqual({ indexedCount: 1, chunkCount: 2 });
  });

  it("keeps the legacy durable success shape for responses without a persisted field", async () => {
    stubJsonFetch({ documentsIndexed: 1, chunksIndexed: 2 });

    const outcome = await syncVaultToServerRag([doc]);
    expect(outcome).toEqual({ indexedCount: 1, chunkCount: 2 });

    const status = await syncVaultToServerRagWithStatus([doc]);
    expect(status.state).toBe("synced");
    expect(status.durable).toBe(true);
  });

  it("preserves local browser memories when server sync fails or is disabled", async () => {
    const local = [doc];
    localStorage.setItem(MEMORY_STORAGE_KEY, JSON.stringify(local));
    const raw = localStorage.getItem(MEMORY_STORAGE_KEY);

    stubJsonFetch({ error: "PERSISTENCE_UNAVAILABLE" }, 503);
    await syncVaultToServerRagWithStatus(local);
    expect(localStorage.getItem(MEMORY_STORAGE_KEY)).toBe(raw);
    expect(loadMemories().map((item) => item.id)).toContain(doc.id);

    stubJsonFetch({ error: "RAG_SERVER_SYNC_DISABLED" }, 403);
    await syncVaultToServerRag(local);
    expect(localStorage.getItem(MEMORY_STORAGE_KEY)).toBe(raw);
    expect(loadMemories().map((item) => item.id)).toContain(doc.id);

    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("offline")),
    );
    await expect(syncVaultToServerRag(local)).rejects.toThrow();
    expect(localStorage.getItem(MEMORY_STORAGE_KEY)).toBe(raw);
    expect(loadMemories().map((item) => item.id)).toContain(doc.id);
  });

  it("falls back to labeled local results when the query endpoint is unavailable", async () => {
    localStorage.setItem(MEMORY_STORAGE_KEY, JSON.stringify([doc]));
    stubJsonFetch({ error: "Rate limit exceeded." }, 429);
    const results = await searchServerHybridRag("design tokens", 3);
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((result) => result.source === "local")).toBe(true);
  });
});

describe("MemoryVault sync status banner", () => {
  it("shows a persistence-unavailable warning and keeps memories visible on HTTP 503", async () => {
    vi.stubEnv("KAVORA_MEMORY_SERVER_SYNC", "on");
    stubJsonFetch({ error: "PERSISTENCE_UNAVAILABLE" }, 503);

    render(createElement(MemoryVault));
    await screen.findByText(/PERSISTENCE_UNAVAILABLE/);
    const banner = screen.getByTestId("vault-sync-status");
    expect(banner).toHaveAttribute("data-state", "persistence-unavailable");
    expect(banner.textContent).toMatch(/browser only/i);
    expect(screen.getAllByText("Design Token & Zero-Raw-Pixel Law").length).toBeGreaterThan(0);
    expect(localStorage.getItem(MEMORY_STORAGE_KEY)).toContain("mem-design-tokens");
  });

  it("labels a 200 persisted: false response as local-only instead of durable", async () => {
    vi.stubEnv("KAVORA_MEMORY_SERVER_SYNC", "on");
    stubJsonFetch({ documentsIndexed: 6, chunksIndexed: 20, persisted: false });

    render(createElement(MemoryVault));
    await screen.findByText(/Local-only sync/);
    const banner = screen.getByTestId("vault-sync-status");
    expect(banner).toHaveAttribute("data-state", "local-only");
    expect(banner.textContent).toMatch(/not configured/i);
    expect(banner.textContent).not.toMatch(/durably synced/i);
  });

  it("surfaces rate limiting from the server as a warning", async () => {
    vi.stubEnv("KAVORA_MEMORY_SERVER_SYNC", "on");
    stubJsonFetch({ error: "Rate limit exceeded." }, 429);

    render(createElement(MemoryVault));
    await screen.findByText(/rate limited/i);
    const banner = screen.getByTestId("vault-sync-status");
    expect(banner).toHaveAttribute("data-state", "rate-limited");
  });

  it("marks durable success as synced when the server confirms persistence", async () => {
    vi.stubEnv("KAVORA_MEMORY_SERVER_SYNC", "on");
    stubJsonFetch({ documentsIndexed: 6, chunksIndexed: 20, persisted: true });

    render(createElement(MemoryVault));
    await screen.findByText(/durably synced/i);
    const banner = screen.getByTestId("vault-sync-status");
    expect(banner).toHaveAttribute("data-state", "synced");
  });

  it("states plainly when server sync is off by configuration", async () => {
    render(createElement(MemoryVault));
    await screen.findByText(/Server sync is off/);
    const banner = screen.getByTestId("vault-sync-status");
    expect(banner).toHaveAttribute("data-state", "off");
    expect(banner.textContent).toMatch(/saved in this browser/i);
  });
});

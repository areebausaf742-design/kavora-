import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ARTIFACT_CATEGORIES,
  FLAGSHIP_ARTIFACTS,
  bumpVersion,
  countLines,
  createRevision,
  derivePreviousVersion,
  diffArtifact,
  diffLines,
  extractThreadArtifacts,
  filterArtifacts,
  splitLines,
} from '@/features/artifacts/artifact-store';
import { ArtifactGallery } from '@/features/artifacts/ArtifactGallery';

const STORAGE_KEY = 'kavora.workspace.v1';

function seedWorkspaceWithArtifact() {
  const snapshot = {
    version: 1,
    activeId: null,
    modelId: 'kavora',
    threads: [
      {
        id: 'thread-1',
        title: 'Ledger refactor',
        updatedAt: '2026-11-20',
        group: 'Today',
        modelId: 'kavora',
      },
    ],
    conversations: {
      'thread-1': [
        {
          id: 'message-1',
          role: 'assistant',
          content: 'Here is the ledger you asked for.',
          artifact: {
            id: 'ledger-from-thread',
            title: 'Thread Ledger Snippet',
            language: 'TypeScript',
            code: 'export const ledger = new Map<string, number>();\nledger.set("run", 1);',
          },
        },
      ],
    },
  };
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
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
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

beforeEach(() => {
  window.localStorage.clear();
});

describe('artifact registry', () => {
  it('exposes six flagship artifacts with revisions and derived metrics', () => {
    expect(FLAGSHIP_ARTIFACTS).toHaveLength(6);
    expect(new Set(FLAGSHIP_ARTIFACTS.map((artifact) => artifact.id)).size).toBe(6);

    for (const artifact of FLAGSHIP_ARTIFACTS) {
      expect(artifact.source).toBe('flagship');
      expect(artifact.previousCode?.length).toBeGreaterThan(0);
      expect(artifact.code.length).toBeGreaterThan(0);
      expect(artifact.summary.length).toBeGreaterThan(0);
      expect(artifact.version).toMatch(/^\d+\.\d+$/);
      expect(artifact.lineCount).toBe(countLines(artifact.code));
      expect(artifact.tokenCount).toBeGreaterThan(0);
    }

    expect(new Set(FLAGSHIP_ARTIFACTS.map((artifact) => artifact.category))).toEqual(
      new Set(['TypeScript', 'Architecture Spec', 'SQL / Schema', 'UI Component']),
    );
  });

  it('filters by category and by free-text query', () => {
    const all = filterArtifacts(FLAGSHIP_ARTIFACTS);
    expect(all).toHaveLength(6);

    const sql = filterArtifacts(FLAGSHIP_ARTIFACTS, { category: 'SQL / Schema' });
    expect(sql).toHaveLength(1);
    expect(sql[0]?.id).toBe('context-window-schema');

    const components = filterArtifacts(FLAGSHIP_ARTIFACTS, { category: 'UI Component' });
    expect(components.map((artifact) => artifact.id).sort()).toEqual([
      'token-telemetry-panel',
      'workspace-command-palette',
    ]);

    const searched = filterArtifacts(FLAGSHIP_ARTIFACTS, { query: '  ranker ' });
    expect(searched).toHaveLength(1);
    expect(searched[0]?.title).toBe('Hybrid Retrieval Ranker');

    const byLanguage = filterArtifacts(FLAGSHIP_ARTIFACTS, { query: 'markdown' });
    expect(byLanguage[0]?.id).toBe('agent-orchestration-architecture');

    expect(filterArtifacts(FLAGSHIP_ARTIFACTS, { query: 'no-such-artifact' })).toHaveLength(0);
    expect(ARTIFACT_CATEGORIES).toContain('All');
  });

  it('extracts user-generated artifacts from localStorage threads', () => {
    expect(extractThreadArtifacts()).toEqual([]);

    seedWorkspaceWithArtifact();
    const extracted = extractThreadArtifacts();
    expect(extracted).toHaveLength(1);
    expect(extracted[0]).toMatchObject({
      title: 'Thread Ledger Snippet',
      category: 'TypeScript',
      language: 'TypeScript',
      source: 'thread',
      version: '1.0',
    });
    expect(extracted[0]?.lineCount).toBe(2);
    expect(extracted[0]?.summary).toContain('Ledger refactor');

    window.localStorage.setItem(STORAGE_KEY, '{"version":1}');
    expect(extractThreadArtifacts()).toEqual([]);
  });

  it('derives previous versions and bumps revisions', () => {
    expect(derivePreviousVersion('2.0')).toBe('1.0');
    expect(derivePreviousVersion('3.2')).toBe('2.2');
    expect(derivePreviousVersion('1')).toBe('1');
    expect(derivePreviousVersion('draft')).toBe('draft');

    expect(bumpVersion('2.0')).toBe('2.1');
    expect(bumpVersion('3')).toBe('4');
    expect(bumpVersion('nope')).toBe('1.0');
  });
});

describe('line-by-line diff calculation', () => {
  it('splits lines and normalises trailing newlines', () => {
    expect(splitLines('')).toEqual([]);
    expect(splitLines('a\nb\n')).toEqual(['a', 'b']);
    expect(splitLines('a\r\nb')).toEqual(['a', 'b']);
    expect(countLines('a\nb')).toBe(2);
  });

  it('classifies added, removed, and unchanged lines with line numbers', () => {
    const result = diffLines('alpha\nbeta\ngamma', 'alpha\nBETA\ngamma');

    expect(result.hasPrevious).toBe(true);
    expect(result.addedLines).toBe(1);
    expect(result.removedLines).toBe(1);
    expect(result.unchangedLines).toBe(2);

    const removed = result.lines.find((line) => line.kind === 'removed');
    expect(removed).toMatchObject({ value: 'beta', oldLineNumber: 2, newLineNumber: null });

    const added = result.lines.find((line) => line.kind === 'added');
    expect(added).toMatchObject({ value: 'BETA', oldLineNumber: null, newLineNumber: 2 });

    const unchanged = result.lines.filter((line) => line.kind === 'unchanged');
    expect(unchanged[0]).toMatchObject({ value: 'alpha', oldLineNumber: 1, newLineNumber: 1 });
    expect(unchanged[1]).toMatchObject({ value: 'gamma', oldLineNumber: 3, newLineNumber: 3 });
  });

  it('treats a missing revision as wholly added and an identical revision as unchanged', () => {
    const fresh = diffLines(undefined, 'one\ntwo');
    expect(fresh.hasPrevious).toBe(false);
    expect(fresh.addedLines).toBe(2);
    expect(fresh.removedLines).toBe(0);
    expect(fresh.lines.every((line) => line.newLineNumber !== null)).toBe(true);

    const identical = diffLines('one\ntwo', 'one\ntwo');
    expect(identical.addedLines).toBe(0);
    expect(identical.removedLines).toBe(0);
    expect(identical.unchangedLines).toBe(2);
  });

  it('diffs a flagship artifact against its stored revision', () => {
    const artifact = FLAGSHIP_ARTIFACTS.find((item) => item.id === 'execution-ledger-service');
    expect(artifact).toBeDefined();
    if (!artifact) return;

    const diff = diffArtifact(artifact);
    expect(diff.hasPrevious).toBe(true);
    expect(diff.currentVersion).toBe('2.0');
    expect(diff.previousVersion).toBe('1.0');
    expect(diff.addedLines).toBeGreaterThan(0);
    expect(diff.removedLines).toBeGreaterThan(0);
    expect(diff.lines.length).toBeGreaterThan(0);
    expect(diff.previousLineCount).toBe(countLines(artifact.previousCode ?? ''));
    expect(diff.currentLineCount).toBe(artifact.lineCount);
  });

  it('keeps the current code as history when creating a revision', () => {
    const artifact = FLAGSHIP_ARTIFACTS[0];
    const revision = createRevision(
      artifact,
      { title: 'Execution Ledger Service v2.1', code: `${artifact.code}\nexport const ready = true;` },
      { id: 'execution-ledger-service-v2-1', updatedAt: '2026-11-28' },
    );

    expect(revision.id).toBe('execution-ledger-service-v2-1');
    expect(revision.version).toBe('2.1');
    expect(revision.previousCode).toBe(artifact.code);
    expect(revision.lineCount).toBe(artifact.lineCount + 1);
    expect(revision.tokenCount).toBeGreaterThan(artifact.tokenCount);
    expect(revision.summary).toBe(artifact.summary);
  });
});

describe('ArtifactGallery', () => {
  it('renders the workbench, filters the library, and switches inspector views', () => {
    render(<ArtifactGallery />);

    expect(
      screen.getByRole('heading', {
        name: 'Kavora Artifacts · Code & Specification Workbench',
      }),
    ).toBeInTheDocument();

    expect(screen.getAllByRole('button', { name: /^Artifact: / })).toHaveLength(6);
    expect(
      screen.getByRole('heading', { name: 'Execution Ledger Service' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Execution Ledger Service source')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Version Diff/ }));
    const diffView = screen.getByLabelText('Execution Ledger Service version diff');
    expect(diffView).toBeInTheDocument();
    expect(screen.getByText(/\+\d+ added/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Spec Summary' }));
    expect(screen.getByText('Specification summary')).toBeInTheDocument();
    expect(screen.getByText(/this revision adds \d+ lines/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Source Code' }));
    expect(screen.getByLabelText('Execution Ledger Service source')).toBeInTheDocument();

    const search = screen.getByLabelText('Search artifacts');
    fireEvent.change(search, { target: { value: 'ranker' } });
    expect(screen.getByText('1 of 6')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Artifact: Hybrid Retrieval Ranker' }),
    ).toBeInTheDocument();

    fireEvent.change(search, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'SQL / Schema' }));
    expect(screen.getByText('1 of 6')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Artifact: Context Window Telemetry Schema' }),
    ).toBeInTheDocument();
  });

  it('loads thread artifacts and copies the selected source', async () => {
    seedWorkspaceWithArtifact();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    render(<ArtifactGallery />);

    expect(screen.getByText('7 of 7')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Artifact: Thread Ledger Snippet' }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Copy Code' }));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('class ExecutionLedger'));
  });

  it('creates a new artifact revision from the inspector dialog', () => {
    render(<ArtifactGallery />);

    fireEvent.click(screen.getByRole('button', { name: 'Create New Artifact Revision' }));
    expect(
      screen.getByRole('heading', { name: 'Create new artifact revision' }),
    ).toBeInTheDocument();

    const codeEditor = screen.getByLabelText('Code');
    fireEvent.change(codeEditor, {
      target: { value: `${FLAGSHIP_ARTIFACTS[0].code}\nexport const revisioned = true;` },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save revision' }));

    expect(screen.getAllByText('v2.1').length).toBeGreaterThan(0);
    expect(screen.getByLabelText(/version diff/i)).toBeInTheDocument();
  });
});

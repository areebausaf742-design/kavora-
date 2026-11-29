import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ArtifactGallery } from '@/features/artifacts/ArtifactGallery';
import { CompareStudio } from '@/features/compare/CompareStudio';
import { MemoryVault } from '@/features/memory/MemoryVault';
import { WorkflowStudio } from '@/features/workflows/WorkflowStudio';

const STUDIO_ROUTES = ['/', '/compare', '/workflows', '/memory', '/artifacts'] as const;

const STUDIO_FILES = [
  'src/features/compare/CompareStudio.tsx',
  'src/features/workflows/WorkflowStudio.tsx',
  'src/features/memory/MemoryVault.tsx',
  'src/features/artifacts/ArtifactGallery.tsx',
] as const;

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
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  localStorage.clear();
});

describe('Claude Audit Priority #5 — Studio Navigation, 100dvh Geometry, Compare Header & Product Copy', () => {
  it.each([
    {
      name: 'CompareStudio',
      Component: CompareStudio,
      title: 'Compare',
      currentHref: '/compare',
    },
    {
      name: 'WorkflowStudio',
      Component: WorkflowStudio,
      title: 'Workflows',
      currentHref: '/workflows',
    },
    {
      name: 'MemoryVault',
      Component: MemoryVault,
      title: 'Memory',
      currentHref: '/memory',
    },
    {
      name: 'ArtifactGallery',
      Component: ArtifactGallery,
      title: 'Artifacts',
      currentHref: '/artifacts',
    },
  ])('$name renders unified studio navigation, clean h1 title, and min-h-dvh root', ({ Component, title, currentHref }) => {
    const { container } = render(createElement(Component));

    // Fix D8: min-h-dvh on studio root instead of min-h-screen
    const root = container.firstElementChild;
    expect(root).not.toBeNull();
    expect(root?.className).toContain('min-h-dvh');
    expect(root?.className).not.toContain('min-h-screen');

    // Fix C6: clean studio h1 text content
    const h1 = container.querySelector('h1');
    expect(h1).not.toBeNull();
    expect(h1?.textContent?.trim()).toBe(title);

    // Fix D7: top Studio navigation strip includes /, /compare, /workflows, /memory, /artifacts
    const nav = screen.getByRole('navigation', { name: 'Studio navigation' });
    const links = within(nav).getAllByRole('link');
    const hrefs = links.map((link) => link.getAttribute('href'));
    for (const route of STUDIO_ROUTES) {
      expect(hrefs).toContain(route);
    }

    const activeLink = links.find((link) => link.getAttribute('href') === currentHref);
    expect(activeLink).toBeDefined();
    expect(activeLink).toHaveAttribute('aria-current', 'page');
  });

  it('guarantees min-h-dvh and zero min-h-screen usage across all 4 studio source files', () => {
    for (const relativePath of STUDIO_FILES) {
      const source = readFileSync(join(process.cwd(), relativePath), 'utf8');
      expect(source, relativePath).toContain('min-h-dvh');
      expect(source, relativePath).not.toContain('min-h-screen');
    }
  });

  it('de-clutters CompareStudio ResultColumn headers to at most 2 compact badges and moves telemetry to footer', () => {
    const { container } = render(createElement(CompareStudio));
    const cards = Array.from(container.querySelectorAll('[data-slot="compare-card"]'));
    expect(cards.length).toBeGreaterThanOrEqual(2);

    for (const card of cards) {
      const header = card.querySelector('[data-slot="compare-card-header"]');
      expect(header).not.toBeNull();
      const badgeGroup = header?.querySelector('[data-slot="compare-card-badges"]');
      expect(badgeGroup).not.toBeNull();
      expect(badgeGroup!.children.length).toBeLessThanOrEqual(2);

      // Secondary telemetry and rubric scores live in the quiet footer row, not the card header.
      expect(header?.textContent).not.toContain('Throughput');
      expect(header?.textContent).not.toContain('Clarity');
      const footerTelemetry = card.querySelector('footer [data-slot="compare-card-telemetry"]');
      expect(footerTelemetry).not.toBeNull();
      expect(footerTelemetry?.textContent).toContain('Throughput');
      expect(footerTelemetry?.textContent).toContain('Clarity');
    }

    // Picking a winner still keeps the header badge count <= 2.
    fireEvent.click(screen.getAllByRole('button', { name: 'Pick winner' })[0]!);
    const winnerBadgeGroup = container.querySelector(
      '[data-slot="compare-card"][data-winner="true"] [data-slot="compare-card-badges"]',
    );
    expect(winnerBadgeGroup).not.toBeNull();
    expect(winnerBadgeGroup!.children.length).toBeLessThanOrEqual(2);
    expect(winnerBadgeGroup?.textContent).toContain('Picked winner');
  });

  it('replaces internal RAG/DAG debug vocabulary with clear product copy in MemoryVault and WorkflowStudio', async () => {
    vi.stubEnv('KAVORA_MEMORY_SERVER_SYNC', 'on');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/rag/query')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                chunks: [
                  {
                    id: 'mem-design-tokens:0',
                    title: 'Design Token & Zero-Raw-Pixel Law',
                    content: 'Never introduce raw color values or raw dimensional values in component sources.',
                    rrfScore: 0.031,
                    vectorScore: 0.88,
                    bm25Score: 0.74,
                  },
                ],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({ documentsIndexed: 6, chunksIndexed: 20, persisted: true }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }),
    );

    const { unmount } = render(createElement(MemoryVault));

    // Clear product terminology in MemoryVault
    expect(screen.getByRole('button', { name: 'Search' })).toBeInTheDocument();
    expect(screen.queryByText(/Hybrid RAG Search/i)).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Context Preview' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Excerpts' })).toBeInTheDocument();
    expect(screen.queryByText('Semantic chunks')).not.toBeInTheDocument();

    // Hybrid search surfaces clean relevance percentage badge instead of raw RRF score
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.change(screen.getByLabelText('Search memories'), {
      target: { value: 'pixel' },
    });
    expect(await screen.findByText(/93% match|88% match/)).toBeInTheDocument();
    expect(screen.queryByText(/RRF 0\./)).not.toBeInTheDocument();

    unmount();

    // Clear product terminology in WorkflowStudio
    render(createElement(WorkflowStudio));
    expect(screen.getByText('Workflow Goal')).toBeInTheDocument();
    expect(screen.getByText(/Step-by-Step Pipeline/)).toBeInTheDocument();
    expect(screen.queryByText(/Sequential DAG/)).not.toBeInTheDocument();
  });

  it('uses dimensional tokens and concise studio copy in MemoryVault and ArtifactGallery', () => {
    const memorySource = readFileSync(join(process.cwd(), 'src/features/memory/MemoryVault.tsx'), 'utf8');
    const artifactSource = readFileSync(join(process.cwd(), 'src/features/artifacts/ArtifactGallery.tsx'), 'utf8');

    // ChatGPT Audit 2.6 / 3.1 / 4.6: zero raw 44px literals, tokenised control target instead.
    expect(memorySource).not.toContain('min-h-[44px]');
    expect(artifactSource).not.toContain('min-h-[44px]');
    expect(artifactSource).toContain('min-h-[var(--control-target)]');
    expect(memorySource).not.toMatch(/\b\d+(?:\.\d+)?(?:px|rem|em|ms)\b/i);
    expect(artifactSource).not.toMatch(/\b\d+(?:\.\d+)?(?:px|rem|em|ms)\b/i);

    // Concise copy: MemoryVault
    expect(memorySource).toContain('Your memory');
    expect(memorySource).toContain('Search memory');
    expect(memorySource).toContain('Add memory');
    expect(memorySource).toContain('What should Kavora remember?');
    expect(memorySource).not.toContain('Knowledge Library');
    expect(memorySource).not.toContain('Search titles, categories, or content');
    expect(memorySource).not.toContain('Keyword match');
    expect(memorySource).not.toContain('Search Memory');
    expect(memorySource).not.toContain('New Memory Entry');
    expect(memorySource).not.toContain('Write headings, paragraphs, and lists Kavora should remember');

    // Concise copy: ArtifactGallery
    expect(artifactSource).toContain('New revision');
    expect(artifactSource).toContain('Download');
    expect(artifactSource).toContain('Copy code');
    expect(artifactSource).toContain('Specification');
    expect(artifactSource).toContain('Library');
    expect(artifactSource).toContain('Code and diff inspector');
    expect(artifactSource).not.toContain('Create New Artifact Revision');
    expect(artifactSource).not.toContain('Download File');
    expect(artifactSource).not.toContain('Copy Code');
    expect(artifactSource).not.toContain('Spec Summary');
    expect(artifactSource).not.toContain('Artifact library');
  });
});

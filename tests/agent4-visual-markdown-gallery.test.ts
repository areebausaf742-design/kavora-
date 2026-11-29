import { createElement } from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MemoizedMarkdown } from '../src/components/chat/MemoizedMarkdown';
import {
  VisualExplanationStrip,
  isDiagramImage,
  isSafeImageUrl,
} from '../src/components/chat/VisualExplanationCard';
import { SourceList, faviconUrl } from '../src/components/chat/WebSearch';
import { GET as getFavicon } from '../src/app/api/favicon/route';
import type { WebSource } from '../src/types/web-search';

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');

const SOURCES: WebSource[] = [
  {
    title: 'Solar cycle 25 peaks',
    url: 'https://www.nasa.gov/solar-cycle-25/',
    domain: 'nasa.gov',
    snippet: 'Sunspot activity reached its predicted maximum.',
    publishedAt: '2026-02-01T00:00:00.000Z',
  },
  {
    title: 'Forecast update',
    url: 'https://www.noaa.gov/forecast',
    domain: 'noaa.gov',
    snippet: 'Updated outlook for the next cycle.',
  },
];

describe('visual markdown', () => {
  it('renders a captioned card and opens and closes the lightbox', () => {
    render(createElement(MemoizedMarkdown, { content: '![Jupiter — Gas Giant Planet](https://upload.wikimedia.org/wikipedia/commons/e/e2/Jupiter.jpg)' }));
    expect(screen.getByTestId('visual-explanation-card')).toBeInTheDocument();
    expect(screen.getByText('Jupiter — Gas Giant Planet')).toBeInTheDocument();
    fireEvent.load(screen.getByRole('img', { name: 'Jupiter — Gas Giant Planet' }));
    expect(screen.queryByTestId('visual-explanation-skeleton')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /expand image/i }));
    expect(screen.getByRole('dialog', { name: 'Jupiter — Gas Giant Planet' })).toHaveAttribute('aria-modal', 'true');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it('blocks unsafe images and does not render raw HTML', () => {
    const { container } = render(createElement(MemoizedMarkdown, { content: '![bad](javascript:alert(1))\n\n<img src="https://example.com/raw.jpg" onerror="alert(1)">' }));
    expect(container.querySelector('img')).toBeNull();
    expect(isSafeImageUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeImageUrl('data:text/html,<script>')).toBe(false);
  });
  it('shows a fallback when an image fails', () => {
    render(createElement(MemoizedMarkdown, { content: '![Broken](https://example.com/broken.jpg)' }));
    fireEvent.error(screen.getByRole('img', { name: 'Broken' }));
    expect(screen.getByTestId('visual-explanation-fallback')).toHaveTextContent('Image unavailable: Broken');
  });
});

describe('warm-monochrome visual card contract', () => {
  it('uses token styling with zero indigo or zinc-950 classes', () => {
    const source = read('src/components/chat/VisualExplanationCard.tsx');
    expect(source).not.toContain('indigo');
    expect(source).not.toContain('zinc-950');
    expect(source).not.toContain('zinc-800');
    expect(source).not.toContain('zinc-700');
    expect(source).not.toContain('zinc-400');
    expect(source).not.toContain('zinc-300');
    expect(source).not.toContain('zinc-200');
    expect(source).not.toContain('shadow-');
    expect(source).not.toContain('backdrop-blur');
    expect(source).toContain('border-[var(--hairline)]');
    expect(source).toContain('bg-[var(--surface)]');
    expect(source).toContain('rounded-2xl');
    expect(source).toContain('aspect-video');
    expect(source).toContain('aspect-4/3');
    expect(source).toContain('object-cover');
    expect(source).toContain('object-contain p-3');
    expect(source).toContain('Maximize2');
    expect(source).toContain('h-8 w-8');
    expect(source).toContain('group-hover:opacity-100');
    expect(source).toContain('group-focus-within:opacity-100');
    expect(source).toContain('mt-2 flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]');
    expect(source).toContain('grid grid-cols-2 gap-2');
    expect(source).not.toContain('Click to expand');
  });

  it('reserves the wide frame before load and keeps the caption outside the image frame', () => {
    const { container } = render(
      createElement(MemoizedMarkdown, {
        content: '![Jupiter](https://upload.wikimedia.org/wikipedia/commons/e/e2/Jupiter.jpg)',
      }),
    );
    const card = screen.getByTestId('visual-explanation-card');
    const button = screen.getByRole('button', { name: /expand image/i });
    expect(button.className).toContain('aspect-video');
    expect(button.className).toContain('border-[var(--hairline)]');
    expect(button.className).toContain('bg-[var(--surface)]');
    expect(button.className).toContain('rounded-2xl');
    const caption = container.querySelector('figcaption');
    expect(caption).not.toBeNull();
    expect(caption!.className).toContain('mt-2');
    expect(caption!.className).toContain('text-xs');
    expect(caption!.className).toContain('text-[var(--text-muted)]');
    expect(button.contains(caption)).toBe(false);
    expect(caption!.parentElement).toBe(card);
    expect(button.parentElement).toBe(card);
    const badge = screen.getByTestId('visual-explanation-expand-badge');
    expect(badge).not.toBeNull();
    expect(badge!.className).toContain('h-8 w-8');
    expect(badge!.className).toContain('rounded-full');
    expect(badge!.className).toContain('bg-[var(--elevated)]');
    expect(badge!.className).toContain('text-[var(--text)]');
    expect(badge!.className).toContain('opacity-0');
    expect(badge!.className).toContain('group-hover:opacity-100');
  });

  it('fits diagrams with contain and photos with cover', () => {
    expect(isDiagramImage('https://example.com/chart.svg')).toBe(true);
    expect(isDiagramImage('https://example.com/photo.jpg', 'Solar chart')).toBe(true);
    expect(isDiagramImage('https://example.com/photo.jpg', 'Jupiter')).toBe(false);
    const { container, rerender } = render(
      createElement(MemoizedMarkdown, {
        content: '![Solar chart](https://example.com/solar-chart.png)',
      }),
    );
    expect(container.querySelector('img')!.className).toContain('object-contain');
    expect(container.querySelector('img')!.className).toContain('p-3');
    rerender(
      createElement(MemoizedMarkdown, {
        content: '![Jupiter](https://example.com/jupiter.jpg)',
      }),
    );
    expect(container.querySelector('img')!.className).toContain('object-cover');
  });

  it('renders multiple images as a hero plus grid gallery', () => {
    const { container } = render(
      createElement(MemoizedMarkdown, {
        content:
          '![First](https://example.com/first.jpg) ![Second](https://example.com/second.jpg) ![Third](https://example.com/third.jpg)',
      }),
    );
    expect(screen.getByTestId('visual-explanation-strip')).toBeInTheDocument();
    const grid = container.querySelector('.grid.grid-cols-2');
    expect(grid).not.toBeNull();
    const buttons = screen.getAllByRole('button', { name: /expand image/i });
    expect(buttons).toHaveLength(3);
    expect(buttons[0]!.className).toContain('aspect-video');
    expect(buttons[1]!.className).toContain('aspect-4/3');
    expect(buttons[2]!.className).toContain('aspect-4/3');
  });

  it('renders the strip with a hero and grid items', () => {
    const { container } = render(
      createElement(VisualExplanationStrip, {
        images: [
          { src: 'https://example.com/a.jpg', alt: 'A' },
          { src: 'https://example.com/b.jpg', alt: 'B' },
        ],
      }),
    );
    expect(screen.getByTestId('visual-explanation-strip')).toBeInTheDocument();
    expect(container.querySelector('.grid.grid-cols-2')).not.toBeNull();
    const buttons = screen.getAllByRole('button', { name: /expand image/i });
    expect(buttons[0]!.className).toContain('aspect-video');
    expect(buttons[1]!.className).toContain('aspect-4/3');
  });
});

describe('lightbox and code block contracts', () => {
  it('uses a token-safe lightbox z-index', () => {
    const source = read('src/components/chat/ImageLightbox.tsx');
    expect(source).not.toContain('z-[100]');
    expect(source).toContain('z-50');
    expect(source).toContain('var(--z-lightbox, 90)');
  });

  it('unifies fenced code on token styling with a direct pre element', () => {
    const markdownSource = read('src/components/chat/MemoizedMarkdown.tsx');
    expect(markdownSource).not.toContain('bg-zinc-800');
    expect(markdownSource).not.toContain('text-white hover:bg-zinc-700');
    expect(markdownSource).toContain('var(--surface)');
    expect(markdownSource).toContain('var(--hairline)');
    expect(markdownSource).toContain('min-h-4 min-w-4');
    const codeSource = read('src/components/chat/CodeBlock.tsx');
    expect(codeSource).not.toContain('inline-flex!');
    expect(codeSource).not.toContain('size-3.5!');
    expect(codeSource).toContain('var(--surface)');
    expect(codeSource).toContain('var(--hairline)');
    const { container } = render(
      createElement(MemoizedMarkdown, {
        content: '```js\nconst x = 1;\n```',
      }),
    );
    const pre = container.querySelector('pre');
    expect(pre).not.toBeNull();
    expect(pre!.className).toContain('bg-[var(--surface)]');
    expect(pre!.className).toContain('border-[var(--hairline)]');
    expect(pre!.querySelector('button')).not.toBeNull();
  });

  it('labels citation pills with domain and title when sources are known', () => {
    const { container } = render(
      createElement(MemoizedMarkdown, {
        content: 'Peak [1](#source-m1-1) confirmed.',
        sources: [{ domain: 'nasa.gov', title: 'Solar cycle 25 peaks' }],
      }),
    );
    const pill = screen.getByRole('link', { name: '1' });
    expect(pill.className).toContain('min-h-4');
    expect(pill.className).toContain('min-w-4');
    expect(pill.className).toContain('kv-msg-citation');
    expect(pill).toHaveAttribute('title', 'nasa.gov — Solar cycle 25 peaks');
    expect(container.querySelector('a.citation-ref')).toBe(pill);
  });
});

describe('favicon proxy', () => {
  it('returns a deterministic SVG monogram for a valid domain', async () => {
    const first = await getFavicon(
      new Request('http://localhost/api/favicon?domain=example.com'),
    );
    expect(first.status).toBe(200);
    expect(first.headers.get('Content-Type')).toBe('image/svg+xml');
    expect(first.headers.get('Cache-Control')).toContain('max-age=86400');
    const body = await first.text();
    expect(body).toContain('<svg');
    expect(body).toContain('E');
    const second = await getFavicon(
      new Request('http://localhost/api/favicon?domain=example.com'),
    );
    expect(await second.text()).toBe(body);
  });

  it('rejects missing or unsafe domains', async () => {
    const missing = await getFavicon(new Request('http://localhost/api/favicon'));
    expect(missing.status).toBe(400);
    const unsafe = await getFavicon(
      new Request('http://localhost/api/favicon?domain=javascript:alert(1)'),
    );
    expect(unsafe.status).toBe(400);
    const garbage = await getFavicon(
      new Request('http://localhost/api/favicon?domain=not%20a%20domain'),
    );
    expect(garbage.status).toBe(400);
  });
});

describe('compact source stack', () => {
  it('renders the collapsed summary trigger with snippet disclosure in the title', () => {
    const { container } = render(
      createElement(SourceList, { messageId: 'm1', sources: SOURCES }),
    );
    const trigger = screen.getByRole('button', { name: /2 sources/i });
    expect(trigger.className).toContain('h-7');
    expect(trigger.className).toContain('kv-src-pill');
    expect(trigger.className).toContain('font-medium');
    expect(trigger).toHaveAttribute(
      'title',
      'Built from search result snippets. The pages themselves were not opened or verified.',
    );
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    const stack = trigger.querySelector('span[aria-hidden="true"]');
    expect(stack!.className).toContain('-space-x-1');
    const favicons = trigger.querySelectorAll('img');
    expect(favicons.length).toBeGreaterThan(0);
    expect(favicons.length).toBeLessThanOrEqual(3);
    expect(favicons[0]!.getAttribute('src')).toContain('/api/favicon?domain=');
    expect(favicons[0]!.className).toContain('ring-1');
    expect(favicons[0]!.className).toContain('ring-[var(--bg)]');
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    expect(screen.queryByText(/Built from search result snippets/)).not.toBeInTheDocument();
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(2);
    expect(links[0]!.className).toContain('kv-src-row');
    expect(links[0]!.getAttribute('href')).toBe('https://www.nasa.gov/solar-cycle-25/');
    expect(links[0]).toHaveAttribute('title', 'Solar cycle 25 peaks — nasa.gov');
    expect(screen.getByText('Solar cycle 25 peaks')).toBeInTheDocument();
    expect(screen.getByText(/nasa\.gov/)).toBeInTheDocument();
    expect(screen.queryByText('Sunspot activity reached its predicted maximum.')).not.toBeInTheDocument();
    expect(faviconUrl('nasa.gov')).toBe('/api/favicon?domain=nasa.gov');
    expect(container.querySelector('[data-testid="source-list"]')).not.toBeNull();
  });

  it('collapses and expands the source panel from the trigger', () => {
    render(createElement(SourceList, { messageId: 'm1', sources: SOURCES }));
    const trigger = screen.getByRole('button', { name: /2 sources/i });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByRole('link')).toHaveLength(2);
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });
});

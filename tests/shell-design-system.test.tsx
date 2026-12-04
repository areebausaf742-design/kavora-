import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { viewport } from '@/app/layout';
import { Sidebar } from '@/components/layout/Sidebar';
import { TopBar } from '@/components/layout/TopBar';
import { WorkspaceShell } from '@/components/layout/WorkspaceShell';
import { models } from '@/lib/mock-threads';
import type { Message, Thread } from '@/types/workspace';

const root = process.cwd();
const read = (relative: string) => readFileSync(join(root, relative), 'utf8');
const tokens = read('src/styles/tokens.css');
const shell = read('src/styles/shell.css');
const globals = read('src/app/globals.css');

const noop = () => {};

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
});

beforeEach(() => localStorage.clear());

const sidebarProps = {
  threads: [] as Thread[],
  activeId: null,
  toggle: noop,
  newThread: noop,
  search: noop,
  select: noop,
  pin: noop,
  rename: noop,
  remove: noop,
  setTheme: noop,
  openSettings: noop,
  openShortcuts: noop,
};

describe('shell palette tokens', () => {
  const darkBlock = tokens.slice(tokens.indexOf(':root {'), tokens.indexOf('.light {'));
  const lightBlock = tokens.slice(tokens.indexOf('.light {'));

  it.each([
    ['bg', '#0c100e', '#f5f7f3'],
    ['surface', '#111613', '#edf0ea'],
    ['elevated', '#181e1a', '#ffffff'],
    ['border', '#303831', '#d1d8cf'],
    ['hairline', '#222a24', '#e0e5dc'],
    ['text', '#f0f3ed', '#172019'],
    ['text-muted', '#a7b0a7', '#536056'],
    ['text-faint', '#849087', '#606d62'],
    ['accent', '#bfd5c2', '#294f38'],
    ['accent-contrast', '#122018', '#f6f9f4'],
    ['kv-web', '#80bfa7', '#216e59'],
    ['kv-think', '#d0b47a', '#795d22'],
  ])('defines --%s for dark and light themes', (name, dark, light) => {
    expect(darkBlock).toMatch(new RegExp(`--${name}:\\s*${dark};`, 'i'));
    expect(lightBlock).toMatch(new RegExp(`--${name}:\\s*${light};`, 'i'));
  });

  it('defines exact hover and active overlays per theme', () => {
    expect(darkBlock).toContain('--hover: rgb(240 243 237 / 0.055);');
    expect(darkBlock).toContain('--active: rgb(240 243 237 / 0.09);');
    expect(lightBlock).toContain('--hover: rgb(23 32 25 / 0.05);');
    expect(lightBlock).toContain('--active: rgb(23 32 25 / 0.085);');
    // shell.css re-asserts the same mineral overlay values from tokens.css.
    expect(shell).toContain('--hover: rgb(240 243 237 / 0.055);');
    expect(shell).toContain('--active: rgb(23 32 25 / 0.085);');
  });

  it('defines the menu shadow per theme', () => {
    expect(darkBlock).toContain('--shadow-menu: 0 8px 24px -4px rgb(0 0 0 / 0.5);');
    expect(lightBlock).toContain('--shadow-menu: 0 8px 24px -6px rgb(17 17 16 / 0.14);');
  });

  it('keeps the radius scale: 8 rows/inputs, 12 cards/menus/code, 16 dialogs, 18 composer, 999 pills', () => {
    expect(darkBlock).toContain('--radius-sm: 8px;');
    expect(darkBlock).toContain('--radius-md: 12px;');
    expect(darkBlock).toContain('--radius-lg: 16px;');
    expect(darkBlock).toContain('--radius-card: 12px;');
    expect(darkBlock).toContain('--radius-composer: 18px;');
    expect(darkBlock).toContain('--pill-radius: 999px;');
  });

  it('updates the browser theme colors to the new backgrounds', () => {
    expect(viewport.themeColor).toEqual([
      { media: '(prefers-color-scheme: dark)', color: '#0C100E' },
      { media: '(prefers-color-scheme: light)', color: '#F5F7F3' },
    ]);
  });
});

describe('shell stylesheet contract', () => {
  it('imports shell.css after shadcn/tailwind.css, removes workspace.css, and only uses kv- class names', () => {
    expect(globals).not.toContain('../styles/workspace.css');
    expect(globals.indexOf("@import '../styles/shell.css';")).toBeGreaterThan(
      globals.indexOf("@import 'shadcn/tailwind.css';"),
    );
    const withoutComments = shell.replace(/\/\*[\s\S]*?\*\//g, '');
    const classNames = [...withoutComments.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]);
    const allowedLegacy = new Set([
      'light',
      'desktop-sidebar',
      'sidebar',
      'sidebar-header',
      'sidebar-new-thread',
      'is-collapsed',
      'action',
      'scroll',
      'group-label',
      'empty',
      'row',
      'active',
      'row-button',
      'row-menu',
      'footer',
      'footer-settings',
      'dialog',
      'dialog-close',
      'topbar-side',
      'topbar-actions',
    ]);
    for (const name of classNames) {
      expect(name.startsWith('kv-') || allowedLegacy.has(name), `.${name}`).toBe(true);
    }
  });

  it('pins sidebar, topbar, menu, dialog, drawer, and dock geometry', () => {
    expect(tokens).toContain('--sidebar-width: 272px;');
    expect(tokens).toContain('--sidebar-rail-width: 64px;');
    expect(tokens).toContain('--kv-sidebar-header-height: 64px;');
    expect(tokens).toContain('--kv-footer-height: 64px;');
    expect(tokens).toContain('--kv-row-height: 38px;');
    expect(tokens).toContain('--kv-icon-button: 36px;');
    expect(tokens).toContain('--kv-row-menu-button: 28px;');
    expect(tokens).toContain('--kv-menu-width: 280px;');
    expect(tokens).toContain('--kv-menu-row-height: 52px;');
    expect(tokens).toContain('--duration-menu: 140ms;');
    expect(shell).toContain('width: min(480px, calc(100vw - 32px));');
    expect(shell).toContain('width: min(300px, 86vw);');
    expect(shell).toContain('padding: 12px 24px 20px;');
    expect(shell).toContain('padding: 8px 12px max(14px, env(safe-area-inset-bottom));');
    expect(shell).toContain('transform: translateY(-3vh);');
    expect(shell).toContain('margin: 0 0 16px;');
    expect(shell).toMatch(/\.kv-sidebar-links \.group-label\s*\{\s*margin: 20px 22px 6px;/);
    expect(shell).toMatch(
      /@media \(pointer: coarse\)[\s\S]*?min-height: var\(--kv-touch-target\);/,
    );
    expect(tokens).toContain('--kv-touch-target: 40px;');
  });

  it('defines the type scale and the Instrument Sans editorial greeting', () => {
    for (const [cls, size, leading, weight] of [
      ['kv-caption', '12px', '16px', '500'],
      ['kv-control', '13px', '20px', '500'],
      ['kv-ui', '14px', '20px', '400'],
      ['kv-body', '16px', '28px', '400'],
      ['kv-h3', '18px', '28px', '600'],
      ['kv-h2', '20px', '28px', '600'],
      ['kv-h1', '24px', '32px', '600'],
    ] as const) {
      const block = shell.slice(shell.indexOf(`.${cls} {`));
      const rule = block.slice(0, block.indexOf('}'));
      expect(rule).toContain(`font-size: ${size};`);
      expect(rule).toContain(`line-height: ${leading};`);
      expect(rule).toContain(`font-weight: ${weight};`);
    }
    expect(tokens).toContain("--font-instrument: 'Instrument Sans Variable';");
    expect(tokens).toContain('--kv-greeting-size: 52px;');
    expect(tokens).toContain('--kv-greeting-leading: 56px;');
    expect(tokens).toContain('--kv-greeting-size-mobile: 36px;');
    expect(tokens).toContain('--kv-greeting-leading-mobile: 40px;');
    expect(shell).toMatch(/\.kv-greeting \{[\s\S]*?font-family: var\(--font-greeting\);/);
    expect(shell).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.kv-greeting/);
    expect(read('src/app/layout.tsx')).toContain("import '@fontsource-variable/instrument-sans';");
    expect(read('package.json')).toContain('@fontsource-variable/instrument-sans');
    expect(read('package.json')).not.toContain('@fontsource-variable/newsreader');
  });
});

describe('shell components', () => {
  it('renders the authored greeting, composer, and actionable starters in the empty state', () => {
    render(createElement(WorkspaceShell));
    fireEvent.click(screen.getAllByRole('button', { name: /New thread/ })[0]);
    const greeting = screen.getByRole('heading', { name: 'Start with the hard part.' });
    expect(greeting.className).toContain('kv-greeting');
    expect(screen.getByRole('region', { name: 'Starter prompts' })).toBeInTheDocument();
    expect(
      screen.getAllByRole('button').filter((button) => button.className === 'kv-starter-chip'),
    ).toHaveLength(4);
    expect(screen.queryByText('What can I help with?')).not.toBeInTheDocument();
    const source = read('src/components/layout/WorkspaceShell.tsx');
    expect(source).not.toContain('PromptMinimap');
    expect(source).toContain('kv-shell');
  });

  it('keeps sidebar row aria-labels while showing New chat and Search chats', () => {
    render(createElement(Sidebar, sidebarProps));
    const nav = screen.getByRole('navigation', { name: 'Threads' });
    expect(within(nav).getByRole('button', { name: 'New thread' })).toHaveTextContent('New chat');
    expect(within(nav).getByRole('button', { name: 'Search threads' })).toHaveTextContent(
      'Search chats',
    );
    // The branded rail replaces the old unadorned text wordmark.
    const brand = within(nav).getByLabelText('Kavora workspace');
    expect(brand.textContent).toBe('Kavora');
    expect(brand.className).toContain('kv-brand');
    expect(brand.querySelector('.kv-brand-mark')).toBeTruthy();
    expect(nav.querySelector('.monogram')).toBeNull();
  });

  it('renders the model picker menu with names, descriptions, and a selected check', async () => {
    const messages: Message[] = [];
    render(
      createElement(TopBar, {
        collapsed: true,
        modelId: 'kavora',
        toggle: noop,
        selectModel: noop,
        messages,
      }),
    );
    const trigger = screen.getByRole('button', { name: 'Select model' });
    expect(trigger.className).toContain('kv-model-picker');
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    const item = await screen.findByRole('menuitem', { name: /Kavora Pro/ });
    expect(item.textContent).toContain('Deeper reasoning');
    expect(item.querySelector('.kv-model-option')).toBeTruthy();
    const selected = screen.getByRole('menuitem', { name: /Fast everyday answers/ });
    expect(selected.querySelector('[aria-label="Selected"]')).toBeTruthy();
  });

  it('uses the spec model display names and descriptions without changing ids', () => {
    expect(models.map((m) => m.id)).toEqual(['kavora', 'pro', 'light']);
    expect(models.map((m) => m.name)).toEqual(['Kavora', 'Kavora Pro', 'Kavora Light']);
    expect(models.map((m) => m.description)).toEqual([
      'Fast everyday answers',
      'Deeper reasoning',
      'Lowest latency',
    ]);
  });
});

describe('feature removal', () => {
  it('removes the retired studio routes, APIs, features, and design components', () => {
    for (const path of [
      'src/app/compare',
      'src/app/workflows',
      'src/app/analytics',
      'src/app/evals',
      'src/app/prompts',
      'src/app/research',
      'src/app/design',
      'src/app/api/compare',
      'src/app/api/workflow',
      'src/app/api/workflows',
      'src/features/compare',
      'src/features/workflows',
      'src/features/analytics',
      'src/features/evals',
      'src/features/prompts',
      'src/components/design',
      'src/features/research/ResearchStudio.tsx',
      'src/styles/workspace.css',
      'src/components/chat/PromptMinimap.tsx',
      'src/components/chat/VisualExplanationCard.tsx',
    ]) {
      expect(existsSync(join(root, path)), path).toBe(false);
    }
  });

  it('keeps memory, artifacts, providers, and the research engine used by /api/research', () => {
    for (const path of [
      'src/app/memory/page.tsx',
      'src/app/artifacts/page.tsx',
      'src/app/providers/page.tsx',
      'src/app/api/research/route.ts',
      'src/features/research/research-engine.ts',
    ]) {
      expect(existsSync(join(root, path)), path).toBe(true);
    }
  });

  it('keeps emoji and banned iconography out of shell sources', () => {
    const emoji =
      /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{1F000}-\u{1F02F}\u{2B00}-\u{2BFF}]/u;
    for (const path of [
      'src/components/layout/Sidebar.tsx',
      'src/components/layout/TopBar.tsx',
      'src/components/layout/WorkspaceShell.tsx',
      'src/components/layout/CommandPalette.tsx',
      'src/components/layout/ShortcutsDialog.tsx',
      'src/components/ui/index.tsx',
      'src/app/layout.tsx',
      'src/app/page.tsx',
      'src/styles/tokens.css',
      'src/styles/shell.css',
    ]) {
      const source = read(path);
      expect(emoji.test(source), path).toBe(false);
      expect(source, path).not.toMatch(/\b(Sparkles?|Zap|Bot)\b/);
    }
  });
});

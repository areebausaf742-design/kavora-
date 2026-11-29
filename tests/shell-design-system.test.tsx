import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { viewport } from '@/app/layout';
import { Sidebar } from '@/components/layout/Sidebar';
import { TopBar } from '@/components/layout/TopBar';
import { WorkspaceShell } from '@/components/layout/WorkspaceShell';
import { SettingsDialog } from '@/components/layout/SettingsDialog';
import {
  PROVIDER_STORAGE_KEY,
  readProviderState,
} from '@/features/providers/provider-store';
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
  exportThread: noop,
  openSettings: noop,
  openShortcuts: noop,
};

describe('shell palette tokens', () => {
  const darkBlock = tokens.slice(tokens.indexOf(':root {'), tokens.indexOf('.light {'));
  const lightBlock = tokens.slice(tokens.indexOf('.light {'));

  it.each([
    ['bg', '#0e0e0d', '#f6f6f3'],
    ['surface', '#141413', '#efefea'],
    ['elevated', '#1b1b1a', '#ffffff'],
    ['border', '#262625', '#deded8'],
    ['hairline', '#1f1f1e', '#e7e7e2'],
    ['text', '#f2f1ec', '#111110'],
    ['text-muted', '#a3a199', '#5f5e58'],
    ['text-faint', '#8a8982', '#6e6d66'],
    ['accent', '#f2f1ec', '#111110'],
    ['accent-contrast', '#0e0e0d', '#f6f6f3'],
    ['kv-web', '#56b8a8', '#0b7a6c'],
    ['kv-think', '#d9ae62', '#8f5f0a'],
  ])('defines --%s for dark and light themes', (name, dark, light) => {
    expect(darkBlock).toMatch(new RegExp(`--${name}:\\s*${dark};`, 'i'));
    expect(lightBlock).toMatch(new RegExp(`--${name}:\\s*${light};`, 'i'));
  });

  it('defines exact hover and active overlays per theme', () => {
    expect(darkBlock).toContain('--hover: rgb(255 255 255 / 0.05);');
    expect(darkBlock).toContain('--active: rgb(255 255 255 / 0.08);');
    expect(lightBlock).toContain('--hover: rgb(17 17 16 / 0.05);');
    expect(lightBlock).toContain('--active: rgb(17 17 16 / 0.08);');
    // shell.css re-asserts exact rgb hover/active values from tokens.css.
    expect(shell).toContain('--hover: rgb(255 255 255 / 0.05);');
    expect(shell).toContain('--active: rgb(17 17 16 / 0.08);');
  });

  it('defines the menu shadow per theme', () => {
    expect(darkBlock).toContain('--shadow-menu: 0 8px 24px -4px rgb(0 0 0 / 0.5);');
    expect(lightBlock).toContain('--shadow-menu: 0 8px 24px -6px rgb(17 17 16 / 0.14);');
  });

  it('keeps the radius scale: 8 rows/inputs, 12 cards/menus/code, 16 dialogs, 24 composer, 999 pills', () => {
    expect(darkBlock).toContain('--radius-sm: 8px;');
    expect(darkBlock).toContain('--radius-md: 12px;');
    expect(darkBlock).toContain('--radius-lg: 16px;');
    expect(darkBlock).toContain('--radius-card: 12px;');
    expect(darkBlock).toContain('--radius-composer: 24px;');
    expect(darkBlock).toContain('--pill-radius: 999px;');
  });

  it('updates the browser theme colors to the new backgrounds', () => {
    expect(viewport.themeColor).toEqual([
      { media: '(prefers-color-scheme: dark)', color: '#0E0E0D' },
      { media: '(prefers-color-scheme: light)', color: '#F6F6F3' },
    ]);
  });
});

describe('shell stylesheet contract', () => {
  it('imports shell.css after shadcn/tailwind.css, removes workspace.css, and only uses kv- class names', () => {
    expect(globals).not.toContain("../styles/workspace.css");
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
      'dialog',
      'dialog-close',
    ]);
    for (const name of classNames) {
      expect(name.startsWith('kv-') || allowedLegacy.has(name), `.${name}`).toBe(true);
    }
  });

  it('pins sidebar, topbar, menu, dialog, drawer, and dock geometry', () => {
    expect(tokens).toContain('--sidebar-width: 260px;');
    expect(tokens).toContain('--sidebar-rail-width: 56px;');
    expect(tokens).toContain('--kv-sidebar-header-height: 56px;');
    expect(tokens).toContain('--kv-footer-height: 56px;');
    expect(tokens).toContain('--kv-row-height: 36px;');
    expect(tokens).toContain('--kv-icon-button: 32px;');
    expect(tokens).toContain('--kv-row-menu-button: 28px;');
    expect(tokens).toContain('--kv-menu-width: 280px;');
    expect(tokens).toContain('--kv-menu-row-height: 52px;');
    expect(tokens).toContain('--duration-menu: 140ms;');
    expect(shell).toContain('width: min(480px, calc(100vw - 32px));');
    expect(shell).toContain('width: min(300px, 86vw);');
    expect(shell).toContain('padding: 8px 24px 16px;');
    expect(shell).toContain('padding: 8px 12px max(12px, env(safe-area-inset-bottom));');
    expect(shell).toContain('transform: translateY(-6vh);');
    expect(shell).toContain('margin: 0 0 28px;');
    expect(shell).toContain('margin: 20px 10px 6px;');
    expect(shell).toMatch(/@media \(pointer: coarse\)[\s\S]*?min-height: var\(--kv-touch-target\);/);
    expect(tokens).toContain('--kv-touch-target: 40px;');
  });

  it('defines the type scale and the Newsreader greeting', () => {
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
    expect(tokens).toContain("--font-newsreader: 'Newsreader Variable';");
    expect(tokens).toContain('--kv-greeting-size: 40px;');
    expect(tokens).toContain('--kv-greeting-leading: 48px;');
    expect(tokens).toContain('--kv-greeting-size-mobile: 32px;');
    expect(tokens).toContain('--kv-greeting-leading-mobile: 40px;');
    expect(shell).toMatch(/\.kv-greeting \{[\s\S]*?font-family: var\(--font-greeting\);/);
    expect(shell).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.kv-greeting/);
    expect(read('src/app/layout.tsx')).toContain("import '@fontsource-variable/newsreader';");
    expect(read('package.json')).toContain('@fontsource-variable/newsreader');
  });
});

describe('shell components', () => {
  it('renders the Newsreader greeting and no legacy heading in the empty state', () => {
    render(createElement(WorkspaceShell));
    fireEvent.click(screen.getAllByRole('button', { name: /New thread/ })[0]);
    const greeting = screen.getByRole('heading', { name: 'Where should we begin?' });
    expect(greeting.className).toContain('kv-greeting');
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
    // Text wordmark without the boxed K monogram.
    const wordmark = within(nav).getByLabelText('Kavora workspace');
    expect(wordmark.textContent).toBe('Kavora');
    expect(wordmark.className).toContain('kv-wordmark');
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
        onExport: noop,
        onImport: noop,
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

describe('settings dialog', () => {
  const settingsProps = {
    open: true,
    onOpenChange: noop,
    settings: { systemInstructions: '', defaultExtendedThinking: true },
    onChange: noop,
    onExportAll: noop,
    onImport: noop,
    onReset: noop,
  };

  it('clears browser-saved provider keys from PROVIDER_STORAGE_KEY', () => {
    localStorage.setItem(
      PROVIDER_STORAGE_KEY,
      JSON.stringify({
        activeProvider: 'openai',
        keys: { openai: 'sk-saved-test-key' },
        rememberKeys: { openai: true },
        models: {},
      }),
    );
    window.sessionStorage.setItem(
      'kavora.provider-session-keys.v1',
      JSON.stringify({ groq: 'gsk-session-test-key' }),
    );
    expect(readProviderState(localStorage).keys.openai).toBe('sk-saved-test-key');

    render(createElement(SettingsDialog, settingsProps));
    const dialog = screen.getByRole('dialog', { name: 'Settings' });
    expect(within(dialog).getByText('Saved API keys')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear' }));

    const state = readProviderState(localStorage);
    expect(state.keys).toEqual({});
    expect(state.activeProvider).toBe('openai');
    const saved = JSON.parse(localStorage.getItem(PROVIDER_STORAGE_KEY)!) as {
      keys: Record<string, string>;
    };
    expect(saved.keys).toEqual({});
    expect(window.sessionStorage.getItem('kavora.provider-session-keys.v1')).toBeNull();
    window.sessionStorage.clear();
  });

  it('links Memory, Artifacts, and Providers from Settings', () => {
    render(createElement(SettingsDialog, settingsProps));
    const nav = screen.getByRole('navigation', { name: 'Workspace pages' });
    for (const [label, href] of [
      ['Memory', '/memory'],
      ['Artifacts', '/artifacts'],
      ['Providers', '/providers'],
    ] as const) {
      expect(within(nav).getByRole('link', { name: label })).toHaveAttribute('href', href);
    }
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
      'src/components/layout/SettingsDialog.tsx',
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

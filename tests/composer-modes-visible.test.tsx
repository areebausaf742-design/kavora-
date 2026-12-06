import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ComposerDock } from '@/components/chat/ComposerDock';

const root = process.cwd();
const composerCss = readFileSync(join(root, 'src/styles/composer.css'), 'utf8');
const premiumCss = readFileSync(join(root, 'src/styles/premium.css'), 'utf8');
const dockSource = readFileSync(join(root, 'src/components/chat/ComposerDock.tsx'), 'utf8');

function renderDock(overrides: Partial<Parameters<typeof ComposerDock>[0]> = {}) {
  const props = {
    streaming: false,
    onSend: vi.fn(() => true),
    onStop: vi.fn(),
    extended: false,
    onExtendedChange: vi.fn(),
    webSearch: false,
    onWebSearchChange: vi.fn(),
    deepResearch: false,
    onDeepResearchChange: vi.fn(),
    ...overrides,
  };
  render(<ComposerDock {...props} />);
  return props;
}

describe('composer modes are first-class at every width', () => {
  it('renders Web Search, Deep Research and Think inside a labelled mode group', () => {
    renderDock();
    const group = screen.getByRole('group', { name: 'Response modes' });
    expect(within(group).getByRole('button', { name: 'Web Search' })).toBeVisible();
    expect(within(group).getByRole('button', { name: 'Deep Research' })).toBeVisible();
    expect(within(group).getByRole('button', { name: 'Think' })).toBeVisible();
  });

  it('never marks the mode controls as secondary or overflow tools', () => {
    renderDock();
    for (const id of ['web-search-toggle', 'deep-research-toggle', 'think-toggle']) {
      const el = screen.getByTestId(id);
      expect(el.className).not.toMatch(/secondary-tool|overflow-tool/);
    }
    expect(dockSource).not.toContain('kv-composer-secondary-tool');
    expect(dockSource).not.toContain('kv-composer-overflow-tool');
  });

  it('does not duplicate Web Search or Deep Research inside the + menu', () => {
    renderDock();
    fireEvent.click(screen.getByTestId('command-menu-trigger'));
    const menu = screen.getByRole('menu', { name: 'Composer options' });
    expect(within(menu).queryByText('Web Search')).not.toBeInTheDocument();
    expect(within(menu).queryByText('Deep Research')).not.toBeInTheDocument();
    expect(within(menu).getByText('Attach file')).toBeInTheDocument();
  });

  it('reflects pressed state for each mode', () => {
    renderDock({ webSearch: true, extended: true });
    expect(screen.getByRole('button', { name: 'Web Search' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Think' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Deep Research' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('keeps Web Search and Deep Research mutually exclusive in both directions', () => {
    const a = renderDock({ webSearch: true });
    fireEvent.click(screen.getByRole('button', { name: 'Deep Research' }));
    expect(a.onDeepResearchChange).toHaveBeenCalledWith(true);
    expect(a.onWebSearchChange).toHaveBeenCalledWith(false);
  });

  it('turns Web Search on and switches Deep Research off', () => {
    const b = renderDock({ deepResearch: true });
    fireEvent.click(screen.getByRole('button', { name: 'Web Search' }));
    expect(b.onWebSearchChange).toHaveBeenCalledWith(true);
    expect(b.onDeepResearchChange).toHaveBeenCalledWith(false);
  });

  it('keeps the mode descriptions wired for assistive tech', () => {
    renderDock();
    expect(screen.getByRole('button', { name: 'Web Search' })).toHaveAttribute(
      'aria-describedby',
      'composer-web-search-hint',
    );
    expect(screen.getByRole('button', { name: 'Deep Research' })).toHaveAttribute(
      'aria-describedby',
      'composer-deep-research-hint',
    );
  });
});

describe('composer CSS never hides a mode', () => {
  it('has no container-query or mobile rule that hides the mode pills', () => {
    expect(composerCss).not.toContain('kv-composer-secondary-tool');
    expect(composerCss).not.toContain('kv-composer-overflow-tool');
    expect(composerCss).not.toMatch(/\.kv-composer-pill\s*\{[^}]*display:\s*none/);
    expect(composerCss).not.toMatch(/\.kv-composer-modes\s*\{[^}]*display:\s*none/);
  });

  it('keeps a 44px target on the mode rail', () => {
    expect(composerCss).toMatch(/\.kv-composer-modes\s*\{[^}]*min-height:\s*var\(--control-target\)/);
  });

  it('removed the conflicting legacy pill-shaped composer block from premium.css', () => {
    expect(premiumCss).not.toMatch(/\.kv-composer-root\s*\{\s*max-width:\s*560px/);
    expect(premiumCss).not.toMatch(/border-radius:\s*32px/);
    expect(premiumCss).not.toMatch(/\.kv-composer-pill:not\(\[aria-pressed='true'\]\)\s*\.kv-composer-pill-label/);
  });
});

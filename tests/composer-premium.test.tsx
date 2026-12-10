import { readFileSync } from 'node:fs';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ComposerDock } from '@/components/chat/ComposerDock';

const css = readFileSync('src/styles/composer.css', 'utf8');
const flagshipCss = readFileSync('src/styles/composer-flagship.css', 'utf8');

describe('premium composer', () => {
  it('uses warm graphite tokens for the composer surface, active modes, and send button', () => {
    expect(css).toMatch(
      /\.kv-composer-box\s*\{[^}]*background: var\(--elevated\);[^}]*border: 1px solid var\(--border\);/,
    );
    expect(css).toMatch(
      /\.kv-composer-pill\[aria-pressed='true'\],\s*\.kv-composer-pill-web\[aria-pressed='true'\]\s*\{[^}]*color: var\(--accent-contrast\);[^}]*background: var\(--accent\);[^}]*border-color: var\(--accent\);/,
    );
    expect(css).toMatch(
      /\.kv-composer-send\s*\{[^}]*min-width: var\(--control-target\);[^}]*min-height: var\(--control-target\);[^}]*background: var\(--accent\);[^}]*color: var\(--accent-contrast\);/,
    );
    expect(css).toMatch(
      /\.kv-composer-send:disabled\s*\{[^}]*background: var\(--active\);[^}]*color: var\(--text-faint\);/,
    );
    expect(css).not.toMatch(/gradient\(|ring-sweep|rgb\(204 105 127/);
  });

  it('keeps visible focus, reduced motion, and the unified content column', () => {
    expect(css).toMatch(/\.kv-composer-box:focus-within\s*\{[^}]*border-color: var\(--accent\);/);
    // Focus rings moved to the dedicated brand token (WCAG contrast).
    expect(css).toMatch(
      /\.kv-composer-send:focus-visible,[^{]*\{[^}]*outline: 2px solid var\(--brand\);[^}]*outline-offset: 2px;/,
    );
    // The five conflicting box rules collapsed into one flagship rule, so the
    // light-theme duplicates are gone.
    expect(css).not.toContain(":where([data-theme='light'], .light) .kv-composer-box {");
    expect(css).not.toContain(
      ":where([data-theme='light'], .light) .kv-composer-box:focus-within {",
    );
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.kv-composer-box,\s*\.kv-composer-send/,
    );
    expect(css).toContain('max-width: var(--content-width)');
  });

  it('adds an accessible, reduced-motion-safe aurora on composer focus', () => {
    const { container } = render(
      <ComposerDock
        streaming={false}
        onSend={vi.fn(() => true)}
        onStop={vi.fn()}
        extended={false}
        onExtendedChange={vi.fn()}
      />,
    );

    expect(container.querySelector('.kv-composer-aurora')).toHaveAttribute('aria-hidden', 'true');
    expect(flagshipCss).toMatch(/\.kv-composer-root:focus-within::after\s*\{/);
    expect(flagshipCss).toMatch(/\.kv-composer-box:focus-within \.kv-composer-aurora\s*\{/);
    expect(flagshipCss).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
  });

  it('preserves mode controls, send and stop interactions', () => {
    const onSend = vi.fn(() => true);
    const onStop = vi.fn();
    const onExtendedChange = vi.fn();
    const onWebSearchChange = vi.fn();
    const onDeepResearchChange = vi.fn();
    const props = {
      streaming: false,
      onSend,
      onStop,
      extended: false,
      onExtendedChange,
      webSearch: true,
      onWebSearchChange,
      deepResearch: false,
      onDeepResearchChange,
    };
    const { rerender } = render(<ComposerDock {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Think' }));
    expect(onExtendedChange).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: 'Deep Research' }));
    expect(onDeepResearchChange).toHaveBeenCalledWith(true);
    expect(onWebSearchChange).toHaveBeenCalledWith(false);
    fireEvent.change(screen.getByLabelText('Message Kavora'), { target: { value: 'Hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(onSend).toHaveBeenCalledWith('Hello', false, true, false, []);
    rerender(<ComposerDock {...props} streaming />);
    fireEvent.click(screen.getByRole('button', { name: 'Stop response' }));
    expect(onStop).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Web Search' })).toBeDisabled();
  });
});

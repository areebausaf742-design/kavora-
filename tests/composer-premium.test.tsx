import { readFileSync } from 'node:fs';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ComposerDock } from '@/components/chat/ComposerDock';

const css = readFileSync('src/styles/composer.css', 'utf8');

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

  it('keeps visible focus, light theme, reduced motion, and mobile layout', () => {
    expect(css).toMatch(
      /\.kv-composer-box:focus-within\s*\{[^}]*border-color: var\(--accent\);/,
    );
    expect(css).toMatch(
      /\.kv-composer-send:focus-visible,[^{]*\{[^}]*outline: 2px solid var\(--accent\);[^}]*outline-offset: 2px;/,
    );
    expect(css).toContain(":where([data-theme='light'], .light) .kv-composer-box {");
    expect(css).toContain(":where([data-theme='light'], .light) .kv-composer-box:focus-within {");
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.kv-composer-box,\s*\.kv-composer-send/,
    );
    expect(css).toContain('max-width: 760px');
  });

  it('preserves mode controls, send and stop interactions', () => {
    const onSend = vi.fn(() => true);
    const onStop = vi.fn();
    const onExtendedChange = vi.fn();
    const onWebSearchChange = vi.fn();
    const onDeepResearchChange = vi.fn();
    const props = { streaming: false, onSend, onStop, extended: false, onExtendedChange,
      webSearch: true, onWebSearchChange, deepResearch: false, onDeepResearchChange };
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

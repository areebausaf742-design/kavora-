import { readFileSync } from 'node:fs';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ComposerDock } from '@/components/chat/ComposerDock';

const css = readFileSync('src/styles/composer.css', 'utf8');

describe('premium composer', () => {
  it('uses the restrained forest accent for the composer, active modes, and send button', () => {
    expect(css).toMatch(
      /\.kv-composer-box\s*\{[^}]*background: var\(--elevated\);[^}]*border: 1px solid var\(--border\);/,
    );
    expect(css).toMatch(
      /\.kv-composer-pill\[aria-pressed='true'\],\s*\.kv-composer-pill-web\[aria-pressed='true'\]\s*\{[^}]*color: var\(--accent\);[^}]*background: var\(--accent-subtle\);/,
    );
    expect(css).toMatch(
      /\.kv-composer-send\s*\{[^}]*width: 36px;[^}]*height: 36px;[^}]*background: var\(--accent\);[^}]*color: var\(--accent-contrast\);/,
    );
    expect(css).toMatch(
      /\.kv-composer-send:disabled\s*\{[^}]*background: var\(--active\);[^}]*color: var\(--text-faint\);/,
    );
    expect(css).not.toMatch(/gradient\(|ring-sweep|rgb\(204 105 127/);
  });

  it('keeps visible focus, light theme, reduced motion, and safe mobile sizing', () => {
    expect(css).toMatch(
      /\.kv-composer-box:focus-within\s*\{[^}]*border-color: color-mix\(in srgb, var\(--accent\) 58%, var\(--border\)\);/,
    );
    expect(css).toMatch(
      /\.kv-composer-send:focus-visible,[^{]*\{[^}]*outline: 2px solid var\(--text-muted\);[^}]*outline-offset: 2px;/,
    );
    expect(css).toContain(":where([data-theme='light'], .light) .kv-composer-box {");
    expect(css).toContain(":where([data-theme='light'], .light) .kv-composer-box:focus-within {");
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.kv-composer-box,\s*\.kv-composer-send\s*\{\s*transition: none;/,
    );
    expect(css).toMatch(
      /@media \(max-width: 640px\)[\s\S]*?\.kv-composer-root\s*\{[^}]*width: 100%;/,
    );
    expect(css).toContain('.kv-composer-deep-compact');
    expect(css).toMatch(/@media \(max-width: 360px\)[\s\S]*?flex-wrap: wrap;/);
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
    expect(onSend).toHaveBeenCalledWith('Hello', false, true, false);
    rerender(<ComposerDock {...props} streaming />);
    fireEvent.click(screen.getByRole('button', { name: 'Stop response' }));
    expect(onStop).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Web Search' })).toBeDisabled();
  });
});

import { readFileSync } from 'node:fs';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ComposerDock } from '@/components/chat/ComposerDock';

const css = readFileSync('src/styles/composer.css', 'utf8');

describe('handoff beam composer', () => {
  it('uses the focused pill layout and the handoff beam', () => {
    expect(css).toMatch(/\.kv-composer-root\s*\{[^}]*max-width: 560px;/);
    expect(css).toMatch(
      /\.kv-composer-box\s*\{[^}]*border-radius: 32px;[^}]*background: var\(--bg\);/,
    );
    expect(css).toMatch(/\.kv-composer-beam\s*\{[^}]*pointer-events: none;/);
  });

  it('keeps the focus indicator and respects reduced motion', () => {
    expect(css).toMatch(
      /\.kv-composer-box:focus-within\s*\{[^}]*border-color: var\(--text-muted\);/,
    );
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.kv-composer-beam\s*\{\s*animation: none;/,
    );
  });

  it('sends, clears the draft, and stops streaming', () => {
    const onSend = vi.fn(() => true);
    const onStop = vi.fn();
    const props = { streaming: false, onSend, onStop, extended: false, onExtendedChange: vi.fn() };
    const { rerender } = render(<ComposerDock {...props} />);
    const input = screen.getByRole('textbox', { name: 'Message Kavora' });
    fireEvent.change(input, { target: { value: 'Hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(onSend).toHaveBeenCalledWith('Hello', false, false, false);
    expect(input).toHaveValue('');
    rerender(<ComposerDock {...props} streaming />);
    fireEvent.click(screen.getByRole('button', { name: 'Stop response' }));
    expect(onStop).toHaveBeenCalledOnce();
  });
});

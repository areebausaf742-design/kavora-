import { readFileSync } from 'node:fs';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ComposerDock } from '@/components/chat/ComposerDock';

const css = readFileSync('src/styles/composer.css', 'utf8');

describe('premium composer', () => {
  it('keeps a restrained rose surface, visible focus, light theme and reduced motion', () => {
    expect(css).toContain('rgb(204 105 127 / 0.24)');
    expect(css).toContain('.kv-composer-box:focus-within');
    expect(css).toContain('.kv-composer-send:focus-visible');
    expect(css).toContain("[data-theme='light'] .kv-composer-box:focus-within");
    expect(css).toContain("[data-theme='light'] .kv-composer-pill[aria-pressed='true']");
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).not.toMatch(/conic-gradient|ring-sweep/);
    expect(css).toContain('width: calc(100% - 24px)');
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
    expect(onSend).toHaveBeenCalledWith('Hello', false, true, false);
    rerender(<ComposerDock {...props} streaming />);
    fireEvent.click(screen.getByRole('button', { name: 'Stop response' }));
    expect(onStop).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Web Search' })).toBeDisabled();
  });
});

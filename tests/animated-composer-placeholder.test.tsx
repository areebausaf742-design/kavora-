import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ComposerDock } from '@/components/chat/ComposerDock';
import { AnimatedComposerTextarea, ROTATING_PLACEHOLDER_PROMPTS, TYPE_CHARACTER_MS } from '@/components/chat/AnimatedPromptPlaceholder';

const props = { streaming: false, onSend: vi.fn(() => true), onStop: vi.fn(), extended: false, onExtendedChange: vi.fn() };
const input = () => screen.getByRole('textbox', { name: 'Message Kavora' }) as HTMLTextAreaElement;
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('quiet composer placeholder', () => {
  it('keeps a complete hint before and after focusing instead of typing partial text', () => {
    vi.useFakeTimers();
    render(<ComposerDock {...props} />);
    act(() => vi.advanceTimersByTime(12000));
    expect(input().placeholder).toBe('Message Kavora…');
    expect(input().value).toBe('');
    fireEvent.focus(input());
    fireEvent.change(input(), { target: { value: 'My own words' } });
    act(() => vi.advanceTimersByTime(12000));
    expect(input().value).toBe('My own words');
    expect(input().placeholder).toBe('Message Kavora…');
  });

  it('keeps the same hint in private mode and during streaming', () => {
    const view = render(<ComposerDock {...props} privateMode />);
    expect(input().placeholder).toBe('Message Kavora…');
    view.rerender(<ComposerDock {...props} streaming />);
    expect(input().placeholder).toBe('Message Kavora…');
  });

  it('retains the optional animated leaf for other consumers', () => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    render(<AnimatedComposerTextarea aria-label="Example prompt" value="" readOnly animatePlaceholder />);
    act(() => vi.advanceTimersByTime(2 * TYPE_CHARACTER_MS));
    const field = screen.getByRole('textbox', { name: 'Example prompt' }) as HTMLTextAreaElement;
    expect(field.placeholder).toBe(ROTATING_PLACEHOLDER_PROMPTS[0].slice(0, 2));
    expect(field.value).toBe('');
  });
});

/**
 * The live thinking box.
 *
 * Acceptance: it renders optimistically in the Send frame, appends the
 * provider's real reasoning tokens (no simulation), keeps itself pinned to the
 * bottom unless the reader scrolls away, and collapses to "Thought for N s" on
 * the first answer byte.
 */
import { createElement, type ReactElement } from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { formatThinkingSeconds, ThinkingBox } from '@/components/chat/ThinkingBox';
import { MessageTurn } from '@/components/chat/MessageTurn';
import type { Message } from '@/types/workspace';

const noop = () => {};

function box(props: {
  text: string;
  streaming: boolean;
  answered?: boolean;
  elapsedMs?: number;
}): ReactElement {
  return createElement(ThinkingBox, props);
}

function turn(message: Message) {
  return createElement(MessageTurn, {
    message,
    busy: message.status === 'streaming',
    onOpen: noop,
    onRevise: noop,
    onBranch: noop,
  });
}

/** Run the next animation frame the component schedules. */
async function nextFrame() {
  await act(async () => {
    await new Promise<void>((resolve) => {
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
      else setTimeout(resolve, 0);
    });
  });
}

describe('ThinkingBox', () => {
  it('renders the box with a pulse and no content before the first token', () => {
    const { container } = render(box({ text: '', streaming: true }));
    const root = container.querySelector('.kv-thinking');
    expect(root).not.toBeNull();
    expect(root).toHaveAttribute('data-state', 'thinking');
    expect(container.querySelector('.kv-thinking-title')?.textContent).toBe('Thinking');
    expect(container.querySelector('.kv-thinking-dot')).not.toBeNull();
    expect(container.querySelector('.kv-thinking-body')?.textContent).toBe(
      'Waiting for reasoning…',
    );
  });

  it('appends real reasoning tokens one frame at a time', async () => {
    const { container, rerender } = render(box({ text: '', streaming: true }));
    rerender(box({ text: 'Checking ', streaming: true }));
    rerender(box({ text: 'Checking the edge cases.', streaming: true }));
    await nextFrame();
    expect(container.querySelector('.kv-thinking-body')?.textContent).toBe(
      'Checking the edge cases.',
    );
    // Only one frame commit happened for two deltas.
    expect(container.querySelectorAll('.kv-thinking-body')).toHaveLength(1);
  });

  it('keeps pinning the body to the bottom while streaming', async () => {
    const { container, rerender } = render(box({ text: '', streaming: true }));
    const body = container.querySelector('.kv-thinking-body') as HTMLDivElement;
    await nextFrame();
    Object.defineProperty(body, 'scrollHeight', { configurable: true, value: 900 });
    Object.defineProperty(body, 'clientHeight', { configurable: true, value: 300 });
    rerender(box({ text: 'A long reasoning trace.'.repeat(20), streaming: true }));
    await nextFrame();
    expect(body.scrollTop).toBe(900);
  });

  it('pauses auto-scroll when the reader scrolls up, and resumes near the bottom', async () => {
    const { container, rerender } = render(box({ text: 'start', streaming: true }));
    const body = container.querySelector('.kv-thinking-body') as HTMLDivElement;
    Object.defineProperty(body, 'scrollHeight', { configurable: true, value: 1000 });
    Object.defineProperty(body, 'clientHeight', { configurable: true, value: 300 });

    // Reader scrolls 200px away from the bottom: pinning is paused.
    body.scrollTop = 500;
    fireEvent.scroll(body);
    rerender(box({ text: 'start and more', streaming: true }));
    await nextFrame();
    expect(body.scrollTop).toBe(500);

    // Back within 24px of the bottom: following resumes.
    body.scrollTop = 700;
    fireEvent.scroll(body);
    rerender(box({ text: 'start and more and more', streaming: true }));
    await nextFrame();
    expect(body.scrollTop).toBe(1000);
  });

  it('collapses to a measured "Thought for N s" once the answer starts', () => {
    const { container } = render(
      box({ text: 'Reasoning trace.', streaming: true, answered: true, elapsedMs: 4_200 }),
    );
    const root = container.querySelector('.kv-thinking');
    expect(root).toHaveAttribute('data-state', 'done');
    expect(container.querySelector('.kv-thinking-title')?.textContent).toBe('Thought for 4.2 s');
    // The pulse stops when the answer starts.
    expect(container.querySelector('.kv-thinking-dot')).toBeNull();
  });

  it('stays expandable after collapsing', async () => {
    const { container } = render(
      box({ text: 'Reasoning trace.', streaming: false, answered: true, elapsedMs: 8_000 }),
    );
    const trigger = container.querySelector('.kv-thinking-header') as HTMLButtonElement;
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('.kv-thinking-collapse')).toHaveAttribute('data-open', 'false');
    fireEvent.click(trigger);
    expect(container.querySelector('.kv-thinking-collapse')).toHaveAttribute('data-open', 'true');
  });

  it('formats tenths under ten seconds and whole seconds above', () => {
    expect(formatThinkingSeconds(820)).toBe('0.8 s');
    expect(formatThinkingSeconds(9_940)).toBe('9.9 s');
    expect(formatThinkingSeconds(12_000)).toBe('12 s');
  });

  it('renders nothing when told it is not visible (a model with no reasoning channel)', () => {
    const { container } = render(
      createElement(ThinkingBox, { text: '', streaming: true, visible: false }),
    );
    expect(container.querySelector('.kv-thinking')).toBeNull();
  });
});

describe('MessageTurn thinking box', () => {
  it('shows the box immediately while the turn streams with no answer yet', () => {
    const { container } = render(
      turn({ id: 'a1', role: 'assistant', content: '', thinking: true, status: 'streaming' }),
    );
    expect(container.querySelectorAll('.kv-thinking')).toHaveLength(1);
    expect(container.querySelector('.kv-thinking-title')?.textContent).toBe('Thinking');
  });

  it('streams reasoning tokens into the box', async () => {
    const { container, rerender } = render(
      turn({ id: 'a1', role: 'assistant', content: '', thinking: true, status: 'streaming' }),
    );
    rerender(
      turn({
        id: 'a1',
        role: 'assistant',
        content: '',
        thinking: true,
        thought: 'Weighing the options',
        status: 'streaming',
      }),
    );
    await nextFrame();
    expect(container.querySelector('.kv-thinking-body')?.textContent).toBe('Weighing the options');
    // The reasoning never renders inline with the answer.
    expect(container.querySelector('.kv-msg-prose')?.textContent ?? '').not.toContain('Weighing');
  });

  it('collapses to "Thought for N s" when the answer begins', () => {
    const { container } = render(
      turn({
        id: 'a1',
        role: 'assistant',
        content: 'The answer is 42.',
        thinking: true,
        thought: 'First check the edge cases.',
        thoughtMs: 3_000,
        status: 'streaming',
      }),
    );
    expect(container.querySelector('.kv-thinking-title')?.textContent).toBe('Thought for 3.0 s');
  });

  it('shows no box for a turn the provider never reasoned on', () => {
    const { container } = render(
      turn({
        id: 'a1',
        role: 'assistant',
        content: 'Just an answer.',
        thinking: false,
        status: 'complete',
      }),
    );
    expect(container.querySelector('.kv-thinking')).toBeNull();
  });

  it('never simulates thinking for a failed turn with no reasoning', () => {
    const { container } = render(
      turn({
        id: 'a1',
        role: 'assistant',
        content: 'Partial answer',
        thinking: false,
        status: 'error',
        error: { code: 'network', message: 'Could not reach the server.' },
      }),
    );
    expect(container.querySelector('.kv-thinking')).toBeNull();
  });
});

describe('pulse accessibility', () => {
  it('respects reduced motion through the scoped style sheet', () => {
    const spy = vi.spyOn(document.head, 'appendChild');
    render(box({ text: '', streaming: true }));
    const styles = Array.from(document.querySelectorAll('style')).map((node) => node.textContent);
    expect(styles.some((css) => css?.includes('prefers-reduced-motion'))).toBe(true);
    spy.mockRestore();
  });
});

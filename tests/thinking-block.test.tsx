/** Live public summary rendering; no simulated or delayed tokens. */
import { createElement, type ReactElement } from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { formatThoughtDuration, ThinkingBlock } from '@/components/chat/ThinkingBlock';
import { MessageTurn } from '@/components/chat/MessageTurn';
import type { Message } from '@/types/workspace';

const noop = () => {};

function block(props: {
  text: string;
  active: boolean;
  durationMs?: number;
  streaming?: boolean;
}): ReactElement {
  return createElement(ThinkingBlock, props);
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

describe('ThinkingBlock', () => {
  it('streams the raw thought live in grey monospace while thinking', async () => {
    const { container } = render(
      block({ text: 'Check edge cases first.', active: true, streaming: true }),
    );

    const root = container.querySelector('.kv-msg-thought')!;
    expect(root).toHaveAttribute('data-open', 'true');
    expect(root).toHaveAttribute('data-active', 'true');
    expect(root).toHaveAttribute('data-streaming-indicator', 'true');

    const body = container.querySelector('.kv-msg-thought-body')!;
    expect(body.className).toContain('font-mono');
    expect(body.className).toContain('text-sm');
    expect(body.className).toContain('text-gray-500');
    expect(body.textContent).toBe('Check edge cases first.');
  });

  it('auto-scrolls the pane to the newest thought', async () => {
    const { container, rerender } = render(
      block({ text: 'A brief approach summary.', active: true }),
    );
    const body = container.querySelector('.kv-msg-thought-body')!;
    Object.defineProperty(body, 'scrollHeight', { configurable: true, get: () => 320 });
    Object.defineProperty(body, 'clientHeight', { configurable: true, get: (): number => 80 });
    rerender(block({ text: 'A brief approach summary. More context.', active: true }));
    expect(body.scrollTop).toBe(320);
  });

  it('renders large bursts and updates synchronously without a paced reveal', () => {
    const text = 'Summary context. '.repeat(1000);
    const { container, rerender } = render(block({ text, active: true }));
    expect(container.querySelector('.kv-msg-thought-body')!.textContent).toBe(text);
    rerender(block({ text: text + 'Done.', active: true }));
    expect(container.querySelector('.kv-msg-thought-body')!.textContent).toBe(text + 'Done.');
  });

  it('auto-collapses to a duration summary once the thought phase ends', async () => {
    const { container, rerender } = render(block({ text: 'The full transcript.', active: true }));
    await waitFor(() =>
      expect(container.querySelector('.kv-msg-thought-body')!.textContent).toBe(
        'The full transcript.',
      ),
    );

    rerender(block({ text: 'The full transcript.', active: false, durationMs: 4000 }));

    const root = container.querySelector('.kv-msg-thought')!;
    expect(root).toHaveAttribute('data-open', 'false');
    expect(root).not.toHaveAttribute('data-streaming-indicator');
    expect(root.textContent).toContain('Finished thinking · 4 seconds');
    expect(container.querySelector('.kv-msg-thought-body')).toBeNull();

    // Re-expanding shows the transcript again on demand.
    fireEvent.click(container.querySelector('.kv-msg-thought-toggle')!);
    expect(container.querySelector('.kv-msg-thought-body')!.textContent).toBe(
      'The full transcript.',
    );
  });

  it('formats elapsed thinking time for the summary', () => {
    expect(formatThoughtDuration(4000)).toBe('4 seconds');
    expect(formatThoughtDuration(1000)).toBe('1 second');
    expect(formatThoughtDuration(0)).toBe('0 seconds');
    expect(formatThoughtDuration(65_000)).toBe('1 minute 5 seconds');
  });
});

describe('MessageTurn approach summary', () => {
  it('shows the collapsed summary above the answer once the turn finished', () => {
    const { container } = render(
      turn({
        id: 'a1',
        role: 'assistant',
        content: 'The answer is 42.',
        thought: 'First check the edge cases.',
        thoughtMs: 3000,
        status: 'complete',
      }),
    );
    expect(container.querySelector('.kv-msg-thought')!).toHaveAttribute('data-open', 'false');
    expect(container.textContent).toContain('Finished thinking · 3 seconds');
    expect(container.textContent).toContain('The answer is 42.');
    // The raw transcript never renders inline with the answer.
    expect(container.textContent).not.toContain('edge cases');
  });

  it('replaces the generic sweep with the live block while thinking', () => {
    const { container } = render(
      turn({
        id: 'a1',
        role: 'assistant',
        content: '',
        thought: 'Weighing the options',
        status: 'streaming',
      }),
    );
    const root = container.querySelector('.kv-msg-thought')!;
    expect(root).toHaveAttribute('data-active', 'true');
    expect(root).toHaveAttribute('data-streaming-indicator', 'true');
    expect(container.querySelector('.kv-msg-thinking')).toBeNull();
    expect(container.querySelectorAll('[data-streaming-indicator="true"]')).toHaveLength(1);
  });

  it('keeps the original sweep for turns without a thought block', () => {
    const { container } = render(
      turn({ id: 'a1', role: 'assistant', content: '', status: 'streaming' }),
    );
    expect(container.querySelector('.kv-msg-thought')).toBeNull();
    expect(container.querySelector('.kv-msg-thinking')).not.toBeNull();
  });
});

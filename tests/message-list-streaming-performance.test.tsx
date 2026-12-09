import { act, render, screen } from '@testing-library/react';
import { Profiler } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { MessageList, shouldReuseTurn, type CachedTurn } from '@/components/chat/MessageList';
import type { Message } from '@/types/workspace';

const noop = vi.fn();

function conversation(turns: number, tail: string): Message[] {
  const messages: Message[] = [];
  for (let i = 0; i < turns; i += 1) {
    messages.push({ id: `u${i}`, role: 'user', content: `Question ${i}?` });
    messages.push({
      id: `a${i}`,
      role: 'assistant',
      content: `Settled answer ${i}. `.repeat(20),
      status: 'complete',
    });
  }
  messages.push({ id: 'streaming', role: 'assistant', content: tail, status: 'streaming' });
  return messages;
}

function streamFrame(messages: Message[], content: string): Message[] {
  const next = messages.slice();
  next[next.length - 1] = { ...messages[messages.length - 1]!, content };
  return next;
}

describe('MessageList settled-turn reuse', () => {
  it('keeps settled turn elements for a streamed frame instead of recreating every turn', () => {
    // Settled turns must not be re-rendered for a streamed frame. Asserting DOM
    // node identity is the user-visible proxy for a reused React element: the
    // subtree was not re-created.

    const initial = conversation(6, 'First streamed token');
    const { rerender, container } = render(
      <MessageList messages={initial} busy onOpen={noop} onRevise={noop} onBranch={noop} />,
    );

    const settledBefore = screen.getByText('Question 0?').closest('.message-turn');
    const settledAnswerBefore = screen.getByText(/Settled answer 3\./).closest('.message-turn');
    expect(settledBefore).toBeTruthy();
    expect(settledAnswerBefore).toBeTruthy();

    const streamed = streamFrame(initial, 'First streamed token plus another token');
    act(() => {
      rerender(
        <MessageList messages={streamed} busy onOpen={noop} onRevise={noop} onBranch={noop} />,
      );
    });

    // Settled turns keep the same DOM identities: their subtrees were reused.
    expect(screen.getByText('Question 0?').closest('.message-turn')).toBe(settledBefore);
    expect(screen.getByText(/Settled answer 3\./).closest('.message-turn')).toBe(
      settledAnswerBefore,
    );
    // The active turn did update.
    expect(screen.getByText(/plus another token/)).toBeInTheDocument();
    expect(container.querySelectorAll('.message-turn')).toHaveLength(initial.length);
  });

  it('re-renders a turn as soon as its props change (turn flags stay correct)', () => {
    const base: Message[] = [
      { id: 'u1', role: 'user', content: 'First question' },
      { id: 'a1', role: 'assistant', content: 'First answer', status: 'complete' },
      { id: 'u2', role: 'user', content: 'Second question' },
      { id: 'a2', role: 'assistant', content: 'Second answer', status: 'complete' },
    ];
    const { rerender, container } = render(
      <MessageList messages={base} busy={false} onOpen={noop} onRevise={noop} onBranch={noop} />,
    );
    // The latest assistant turn carries the action highlight.
    expect(container.querySelectorAll('.response-actions.is-latest')).toHaveLength(1);

    // Turn streaming: the previously settled turn becomes the active stream.
    const streaming: Message[] = [
      ...base.slice(0, 3),
      { ...base[3]!, status: 'streaming', content: 'Second answer' },
    ];
    act(() => {
      rerender(
        <MessageList messages={streaming} busy onOpen={noop} onRevise={noop} onBranch={noop} />,
      );
    });
    expect(container.querySelector('.assistant-turn[data-status="streaming"]')).toBeTruthy();
    expect(container.querySelectorAll('.response-actions.is-latest')).toHaveLength(1);

    // A changed callback must also invalidate the cached turns.
    const revise = vi.fn();
    act(() => {
      rerender(
        <MessageList
          messages={streaming}
          busy={false}
          onOpen={noop}
          onRevise={revise}
          onBranch={noop}
        />,
      );
    });
    const regenerate = screen.getAllByRole('button', { name: 'Regenerate response' }).at(-1)!;
    act(() => {
      regenerate.click();
    });
    expect(revise).toHaveBeenCalledWith('a2');
  });

  it('holds a steady message order while the tail streams', () => {
    const initial = conversation(4, 'tok');
    const seen: string[][] = [];
    const tree = (messages: Message[]) => (
      <Profiler
        id="order"
        onRender={() => {
          seen.push(
            [...document.querySelectorAll('.message-turn')].map(
              (node) => node.getAttribute('id') ?? '',
            ),
          );
        }}
      >
        <MessageList messages={messages} busy onOpen={noop} onRevise={noop} onBranch={noop} />
      </Profiler>
    );
    const { rerender, unmount } = render(tree(initial));
    for (const content of ['tok tok', 'tok tok tok', 'tok tok tok tok']) {
      act(() => {
        rerender(tree(streamFrame(initial, content)));
      });
    }
    const expected = [
      'turn-u0',
      'turn-a0',
      'turn-u1',
      'turn-a1',
      'turn-u2',
      'turn-a2',
      'turn-u3',
      'turn-a3',
      'turn-streaming',
    ];
    expect(seen.length).toBeGreaterThan(1);
    for (const order of seen) expect(order).toEqual(expected);
    unmount();
  });

  it('skips the turn cache for very large conversations without changing output', () => {
    // More messages than the turn-cache cap; light user turns keep this cheap.
    const huge: Message[] = Array.from({ length: 601 }, (_, index) => ({
      id: `m${index}`,
      role: 'user' as const,
      content: `Entry ${index}`,
    }));
    expect(huge.length).toBeGreaterThan(600);
    const { container } = render(
      <MessageList messages={huge} busy={false} onOpen={noop} onRevise={noop} onBranch={noop} />,
    );
    expect(container.querySelectorAll('.message-turn')).toHaveLength(huge.length);
    expect(screen.getByText('Entry 0')).toBeInTheDocument();
    expect(screen.getByText('Entry 600')).toBeInTheDocument();
  });

  it('reuses a turn only when every prop is unchanged', () => {
    const message: Message = {
      id: 'a1',
      role: 'assistant',
      content: 'Settled',
      status: 'complete',
    };
    const actions = { busy: false, onOpen: vi.fn(), onRevise: vi.fn(), onBranch: vi.fn() };
    const props = { message, isActiveStream: false, ...actions, isLatest: true };
    const cached: CachedTurn = { props, element: null as unknown as CachedTurn['element'] };

    expect(shouldReuseTurn(cached, props)).toBe(true);
    // The same prop values in a fresh object still reuse: every streamed frame
    // builds a new props object for each turn.
    expect(shouldReuseTurn(cached, { ...props })).toBe(true);
    // A new message object with new content must rebuild.
    expect(shouldReuseTurn(cached, { ...props, message: { ...message, content: 'More' } })).toBe(
      false,
    );
    // Turn flags are inputs too.
    expect(shouldReuseTurn(cached, { ...props, isActiveStream: true })).toBe(false);
    expect(shouldReuseTurn(cached, { ...props, isLatest: false })).toBe(false);
    // So are the shared actions.
    expect(shouldReuseTurn(cached, { ...props, busy: true })).toBe(false);
    expect(shouldReuseTurn(cached, { ...props, onRevise: vi.fn() })).toBe(false);
    expect(shouldReuseTurn(cached, { ...props, onOpen: vi.fn() })).toBe(false);
    expect(shouldReuseTurn(cached, { ...props, onBranch: vi.fn() })).toBe(false);
    // A prop this cache has never seen (added to MessageTurn later) rebuilds.
    expect(shouldReuseTurn(cached, { ...props, onSteerResearch: vi.fn() })).toBe(false);
  });

  it('keeps the pending thinking indicator working when no assistant turn exists yet', () => {
    const { container } = render(
      <MessageList
        messages={[{ id: 'u1', role: 'user', content: 'Hi' }]}
        busy
        onOpen={noop}
        onRevise={noop}
        onBranch={noop}
      />,
    );
    expect(container.querySelectorAll('.kv-msg-thought')).toHaveLength(1);
    expect(screen.getByText('Thinking...')).toBeInTheDocument();
    expect(screen.getByText('Hi')).toBeInTheDocument();
  });
});

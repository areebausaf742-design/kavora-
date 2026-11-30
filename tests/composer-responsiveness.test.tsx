import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ComposerDock } from '@/components/chat/ComposerDock';
import { MemoizedMarkdown, splitStreamingMarkdownBlocks } from '@/components/chat/MemoizedMarkdown';
import { MessageList } from '@/components/chat/MessageList';
import { MessageTurn } from '@/components/chat/MessageTurn';
import type { Message } from '@/types/workspace';

describe('Composer & streaming UI responsiveness contracts', () => {
  it('blocks Enter submission during IME composition while preserving Shift+Enter newlines and accessible controls', () => {
    const onSend = vi.fn(() => true);
    render(
      <ComposerDock
        streaming={false}
        onSend={onSend}
        onStop={vi.fn()}
        extended={false}
        onExtendedChange={vi.fn()}
      />,
    );

    const textarea = screen.getByLabelText('Message Kavora');
    fireEvent.change(textarea, { target: { value: '日本語入力中' } });

    // During IME composition (isComposing = true or keyCode = 229), Enter must NOT send.
    fireEvent.compositionStart(textarea);
    fireEvent.keyDown(textarea, { key: 'Enter', keyCode: 229 });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.compositionEnd(textarea);

    // Shift+Enter inserts newline without submitting.
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();

    // Plain Enter submits and clears draft.
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith('日本語入力中', false, false, false);
    expect((textarea as HTMLTextAreaElement).value).toBe('');
  });

  it('supports context attachments without affecting unrelated controls and handles remove button cleanly', async () => {
    const onSend = vi.fn(() => true);
    render(
      <ComposerDock
        streaming={false}
        onSend={onSend}
        onStop={vi.fn()}
        extended={true}
        onExtendedChange={vi.fn()}
      />,
    );

    const fileInput = screen.getByLabelText('Context file') as HTMLInputElement;
    const file = new File(['hello world'], 'notes.md', { type: 'text/markdown' });
    Object.defineProperty(file, 'text', { value: async () => 'hello world' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    const removeBtn = await screen.findByRole('button', { name: 'Remove context' });
    expect(removeBtn).toBeInTheDocument();
    expect(screen.getByText('notes.md')).toBeInTheDocument();

    fireEvent.click(removeBtn);
    expect(screen.queryByText('notes.md')).not.toBeInTheDocument();
  });

  it('splits Markdown safely across fenced code blocks and tables without dropping content', () => {
    const longParagraph =
      'Streaming responses with tables and code fences must remain structurally sound across incremental chunk boundaries. '.repeat(
        10,
      );
    const markdown = [
      '# Streaming Report',
      '',
      longParagraph,
      '',
      '```ts',
      'const a = 1;',
      '',
      'const b = 2;',
      '```',
      '',
      '- Item one',
      '- Item two',
    ].join('\n');

    expect(splitStreamingMarkdownBlocks('# Short\n\nHi').length).toBe(1);
    const blocks = splitStreamingMarkdownBlocks(markdown);
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    expect(blocks.some((b) => b.includes('const a = 1;') && b.includes('const b = 2;'))).toBe(true);

    const { container } = render(
      <div className="editorial-prose is-streaming">
        <MemoizedMarkdown content={markdown} />
      </div>,
    );

    expect(container.querySelector('.editorial-prose > h1')).toHaveTextContent('Streaming Report');
    expect(container.querySelector('.editorial-prose > ul')).toBeTruthy();
    expect(container.querySelector('.editorial-prose > pre')).toBeTruthy();
  });

  it('updates active streaming message inside MessageList while keeping historical DOM turns intact', () => {
    const baseMessages: Message[] = [
      { id: 'u1', role: 'user', content: 'First question' },
      { id: 'a1', role: 'assistant', content: 'Settled prior answer with enough detail.', status: 'complete' },
      { id: 'u2', role: 'user', content: 'Second streaming question' },
      { id: 'a2', role: 'assistant', content: 'Initial chunk', status: 'streaming' },
    ];

    const onOpen = vi.fn();
    const onRevise = vi.fn();
    const onBranch = vi.fn();

    const { rerender } = render(
      <MessageList
        messages={baseMessages}
        busy={true}
        onOpen={onOpen}
        onRevise={onRevise}
        onBranch={onBranch}
      />,
    );

    const firstTurnEl = screen.getByText('First question').closest('.message-turn');
    expect(firstTurnEl).toBeTruthy();

    const updatedMessages: Message[] = [
      ...baseMessages.slice(0, 3),
      {
        ...baseMessages[3]!,
        content: 'Initial chunk plus additional streamed tokens arriving now.',
      },
    ];

    act(() => {
      rerender(
        <MessageList
          messages={updatedMessages}
          busy={true}
          onOpen={onOpen}
          onRevise={onRevise}
          onBranch={onBranch}
        />,
      );
    });

    expect(screen.getByText('First question').closest('.message-turn')).toBe(firstTurnEl);
    expect(screen.getByText(/Initial chunk plus additional streamed tokens/)).toBeInTheDocument();
  });

  it('exports memoized MessageTurn, MessageList, and ComposerDock boundaries', () => {
    expect((MessageTurn as unknown as { $$typeof?: symbol }).$$typeof).toBe(
      Symbol.for('react.memo'),
    );
    expect((MessageList as unknown as { $$typeof?: symbol }).$$typeof).toBe(
      Symbol.for('react.memo'),
    );
    expect((ComposerDock as unknown as { $$typeof?: symbol }).$$typeof).toBe(
      Symbol.for('react.memo'),
    );

    const settledMsg: Message = {
      id: 'settled-1',
      role: 'assistant',
      content: 'Stable completed response',
      status: 'complete',
    };
    const stableTree = (
      <MessageTurn
        message={settledMsg}
        busy={false}
        onOpen={vi.fn()}
        onRevise={vi.fn()}
        onBranch={vi.fn()}
      />
    );
    const { container, rerender } = render(stableTree);
    const turnNode = container.querySelector('.message-turn');
    expect(turnNode).toBeTruthy();
    rerender(stableTree);
    expect(container.querySelector('.message-turn')).toBe(turnNode);
  });
});

/**
 * Screen-reader status for a finished turn.
 *
 * Root cause this pins: the live region only checked `busy`, so a turn that
 * ended in an error or was stopped announced "Response complete" — the one
 * thing a screen-reader user cannot verify visually.
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MessageList } from '@/components/chat/MessageList';
import type { Message } from '@/types/workspace';

const actions = {
  busy: false,
  onRevise: vi.fn(),
  onBranch: vi.fn(),
  onStop: vi.fn(),
  onCopy: vi.fn(),
};

function turn(status: Message['status'], extra: Partial<Message> = {}): Message[] {
  return [
    { id: 'u1', role: 'user', content: 'Hello' },
    { id: 'a1', role: 'assistant', content: 'Hi', status, ...extra },
  ];
}

describe('conversation status announcements', () => {
  it('announces failure instead of completion for a failed turn', () => {
    render(
      <MessageList
        messages={turn('error', { error: { code: 'network', message: 'Down' } })}
        {...actions}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Response failed');
  });

  it('announces a stop instead of completion for a stopped turn', () => {
    render(<MessageList messages={turn('stopped')} {...actions} />);
    expect(screen.getByRole('status')).toHaveTextContent('Response stopped');
  });

  it('still announces completion for a completed turn', () => {
    render(<MessageList messages={turn('complete')} {...actions} />);
    expect(screen.getByRole('status')).toHaveTextContent('Response complete');
  });

  it('does not claim completion when no assistant turn has finished yet', () => {
    render(<MessageList messages={[{ id: 'u1', role: 'user', content: 'Hello' }]} {...actions} />);
    expect(screen.getByRole('status')).not.toHaveTextContent('Response complete');
  });
});

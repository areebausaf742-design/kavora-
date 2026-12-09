/**
 * Tool activity in the turn surface.
 *
 * While a connected plugin runs, the turn names it ("Checking GitHub…") instead
 * of showing an unexplained sweep. When it finishes, the line settles, and the
 * completed steps stay inspectable under "Show progress". A turn that has
 * already produced text keeps its prose; the activity line appears above it.
 */
import { createElement } from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MessageList } from '@/components/chat/MessageList';
import { MessageTurn } from '@/components/chat/MessageTurn';
import type { Message, MessageToolActivity } from '@/types/workspace';

const noop = () => {};

const activity = (overrides: Partial<MessageToolActivity> = {}): MessageToolActivity => ({
  name: 'plugin_github_issues_list',
  provider: 'github',
  label: 'GitHub · List issues',
  state: 'running',
  ...overrides,
});

function streamingMessage(overrides: Partial<Message> = {}): Message {
  return { id: 'a1', role: 'assistant', content: '', status: 'streaming', ...overrides };
}

function renderTurn(message: Message, extra: Partial<Parameters<typeof MessageTurn>[0]> = {}) {
  return render(
    createElement(MessageTurn, {
      message,
      busy: true,
      onOpen: noop,
      onRevise: noop,
      onBranch: noop,
      ...extra,
    }),
  );
}

const activityLine = (container: HTMLElement) =>
  container.querySelector('[data-tool-activity]');

describe('tool activity while a plugin runs', () => {
  it('names the running tool instead of showing the generic sweep', () => {
    const { container } = renderTurn(streamingMessage({ tools: [activity()] }));

    const line = activityLine(container);
    expect(line).not.toBeNull();
    expect(line).toHaveAttribute('data-tool-activity', 'running');
    expect(line).toHaveTextContent('Checking GitHub…');
    expect(line).toHaveAttribute('data-streaming-indicator', 'true');
    // One active indicator only: the activity line replaces the sweep.
    expect(container.querySelector('.kv-msg-thinking')).toBeNull();
    expect(container.querySelectorAll('[data-streaming-indicator="true"]')).toHaveLength(1);
    // The label is readable content, not a second live region.
    expect(line).not.toHaveAttribute('role');
    expect(line).not.toHaveAttribute('aria-live');
  });

  it('never competes with web search or deep research progress', () => {
    const search = renderTurn(
      streamingMessage({
        tools: [activity()],
        search: { status: 'searching', sources: [] },
      }),
    );
    expect(activityLine(search.container)).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent(/Searching the web/);

    const research = renderTurn(
      streamingMessage({ tools: [activity()], research: { status: 'planning' } }),
    );
    expect(activityLine(research.container)).toBeNull();
    expect(research.container.querySelectorAll('[data-streaming-indicator="true"]')).toHaveLength(1);
  });

  it('switches back to the optimistic ThinkingBlock when the running tool settles and no text exists yet', () => {
    const { container, rerender } = renderTurn(streamingMessage({ tools: [activity()] }));
    expect(activityLine(container)).toHaveAttribute('data-tool-activity', 'running');

    rerender(
      createElement(MessageTurn, {
        message: streamingMessage({
          tools: [activity({ state: 'succeeded', durationMs: 240 })],
        }),
        busy: true,
        onOpen: noop,
        onRevise: noop,
        onBranch: noop,
      }),
    );
    expect(activityLine(container)).toBeNull();
    expect(container.querySelector('.kv-msg-thought')).not.toBeNull();
    expect(container.querySelector('[data-thinking-skeleton="true"]')?.textContent).toBe(
      'Thinking...',
    );
  });

  it('keeps streaming prose above a running tool line', () => {
    const { container } = renderTurn(
      streamingMessage({ content: 'Here is the summary', tools: [activity()] }),
    );
    const line = activityLine(container);
    expect(line).toHaveTextContent('Checking GitHub…');
    expect(container.querySelector('.kv-msg-prose')).toHaveTextContent('Here is the summary');
    expect(container.querySelector('.kv-msg-thinking')).toBeNull();
  });

  it('lists completed steps under Show progress on a finished turn', () => {
    const { container } = renderTurn(
      streamingMessage({
        content: 'Two issues are open.',
        status: 'complete',
        tools: [
          activity({ state: 'succeeded', durationMs: 240 }),
          activity({
            name: 'plugin_linear_issues_list',
            provider: 'linear',
            label: 'Linear · List issues',
            state: 'failed',
            durationMs: 90,
          }),
        ],
      }),
    );
    expect(activityLine(container)).toBeNull();
    const details = container.querySelector('details.kv-msg-reasoning');
    expect(details).not.toBeNull();
    expect(details).toHaveTextContent('Show progress');
    expect(details).toHaveTextContent('GitHub · List issues');
    expect(details).toHaveTextContent('Linear · List issues');
    expect(details).toHaveTextContent('240 ms');
    // A failed call is reported as a failure, never as a success.
    expect(details!.querySelectorAll('[data-tool-step-state="failed"]')).toHaveLength(1);
    expect(details!.querySelectorAll('[data-tool-step-state="succeeded"]')).toHaveLength(1);
  });
});

describe('optimistic ThinkingBlock on send', () => {
  it('shows the expanded ThinkingBlock with pulsing "Thinking..." immediately after send, before any message exists', () => {
    const { container } = render(
      createElement(MessageList, {
        messages: [{ id: 'u1', role: 'user', content: 'Hi' }] as Message[],
        busy: true,
        onOpen: noop,
        onRevise: noop,
        onBranch: noop,
      }),
    );
    const block = container.querySelector('.kv-msg-thought');
    expect(block).not.toBeNull();
    expect(block).toHaveAttribute('data-open', 'true');
    expect(block).toHaveAttribute('data-active', 'true');
    expect(block).toHaveTextContent('Thinking...');
    expect(block).toHaveAttribute('data-streaming-indicator', 'true');
    // The single sr-only live region still owns the announcement.
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  it('keeps the named tool line while a plugin runs', () => {
    const { container } = render(
      createElement(MessageList, {
        messages: [
          { id: 'u1', role: 'user', content: 'List issues' },
          streamingMessage({ tools: [activity()] }),
        ] as Message[],
        busy: true,
        onOpen: noop,
        onRevise: noop,
        onBranch: noop,
      }),
    );
    expect(container.querySelector('[data-tool-activity="running"]')).toHaveTextContent(
      'Checking GitHub…',
    );
    expect(container.querySelectorAll('[data-streaming-indicator="true"]')).toHaveLength(1);
  });
});

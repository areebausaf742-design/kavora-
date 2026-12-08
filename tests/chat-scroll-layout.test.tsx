// @vitest-environment jsdom
/**
 * Chat scroll & dock clearance contract.
 *
 * Regression: on mobile a long AI answer (web-search results especially)
 * ended up underneath the composer — the tail of the thread and the
 * "Jump to latest" pill were hidden behind the input box, and long threads
 * had no way back to the first message.
 *
 * The fix has four parts, each pinned here:
 *   1. a `pb-40` tail pad on the message list so the last line clears the
 *      dock,
 *   2. a stacking ladder of message list (0) < composer (10) < floating
 *      pills (20), with the jump pill lifted to `bottom-24`,
 *   3. a "Scroll to top" pill that appears once the user scrolls down,
 *   4. a dock that stays anchored to the bottom of the viewport no matter
 *      how much text the thread holds.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MessageList } from '@/components/chat/MessageList';
import type { Message } from '@/types/workspace';

const noop = vi.fn();

const listSource = readFileSync(join(process.cwd(), 'src/components/chat/MessageList.tsx'), 'utf8');
const chatCss = readFileSync(join(process.cwd(), 'src/styles/chat.css'), 'utf8');
const shellCss = readFileSync(join(process.cwd(), 'src/styles/shell.css'), 'utf8');

const conversation: Message[] = [
  { id: 'u1', role: 'user', content: 'Summarize these search results.' },
  { id: 'a1', role: 'assistant', content: 'A very long answer.', status: 'complete' },
];

function renderList(messages: Message[] = conversation) {
  return render(<MessageList messages={messages} busy={false} onRevise={noop} onBranch={noop} />);
}

function scrollRegion(): HTMLElement {
  return screen.getByRole('region', { name: 'Conversation' });
}

/** jsdom has no layout: give the scroll region a deterministic geometry. */
function mockGeometry(el: HTMLElement, scrollHeight: number, clientHeight: number) {
  Object.defineProperty(el, 'scrollHeight', { value: scrollHeight, configurable: true });
  Object.defineProperty(el, 'clientHeight', { value: clientHeight, configurable: true });
}

describe('message list clearance (bottom padding)', () => {
  it('keeps a tall tail pad on the container so the last line never hides behind the dock', () => {
    expect(listSource).toContain('pb-40');
    expect(chatCss).toMatch(/\.message-list\.kv-msg-list\s*\{[^}]*padding:\s*24px 24px 10rem;/);
    // Phones get the same clearance — the composer is tallest relative to
    // the viewport there.
    expect(chatCss).toContain('padding: 16px 16px 10rem;');
  });
});

describe('stacking ladder & composer docking', () => {
  it('lifts the jump pill to bottom-24, clear of the input box', () => {
    expect(listSource).toContain('bottom-24');
    expect(listSource).not.toContain('bottom-3 ');
  });

  it('orders the layers: message list (0) < composer (10) < floating pills (20)', () => {
    // Composer dock: sticky at the bottom of the viewport, above the list.
    expect(shellCss).toMatch(/^\.kv-dock \{[^}]*position: sticky;/m);
    expect(shellCss).toMatch(/^\.kv-dock \{[^}]*z-index: 10;/m);
    expect(shellCss).toMatch(/^\.kv-dock \{[^}]*margin-top: auto;[^}]*flex-shrink: 0;/m);
    // The pills keep their own layer above the composer.
    expect(chatCss).toMatch(
      /\.jump-to-latest-anchor,\s*\.scroll-to-top-anchor\s*\{[^}]*z-index:\s*20;/,
    );
    expect(listSource).toContain('z-20');
  });

  it('never drops the safe-area aware dock padding contract', () => {
    expect(shellCss).toContain('padding: 8px 32px calc(24px + env(safe-area-inset-bottom, 0px));');
  });
});

describe('Scroll to top control', () => {
  it('stays hidden at the head of the thread', () => {
    renderList();
    expect(screen.queryByRole('button', { name: 'Scroll to top' })).not.toBeInTheDocument();
  });

  it('appears once the user scrolls down and returns to the first message when tapped', () => {
    renderList();
    const region = scrollRegion();
    mockGeometry(region, 4000, 400);

    region.scrollTop = 900;
    fireEvent.scroll(region);
    const pill = screen.getByRole('button', { name: 'Scroll to top' });
    expect(pill.className).toContain('scroll-to-top');

    fireEvent.click(pill);
    expect(region.scrollTop).toBe(0);
    expect(screen.queryByRole('button', { name: 'Scroll to top' })).not.toBeInTheDocument();
  });

  it('stays hidden for a thread that does not scroll', () => {
    renderList();
    const region = scrollRegion();
    mockGeometry(region, 400, 400);
    fireEvent.scroll(region);
    expect(screen.queryByRole('button', { name: 'Scroll to top' })).not.toBeInTheDocument();
  });

  it('releases the auto-follow so a live stream cannot drag the view back to the tail', () => {
    const { rerender } = renderList();
    const region = scrollRegion();
    mockGeometry(region, 4000, 400);

    // Park at the bottom of the thread: the follow is still locked in.
    region.scrollTop = 3600;
    fireEvent.scroll(region);
    expect(screen.getByRole('button', { name: 'Scroll to top' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Scroll to top' }));
    expect(region.scrollTop).toBe(0);

    // A streaming delta (same message count) must not re-pin the viewport.
    const grown: Message[] = [
      conversation[0]!,
      { ...conversation[1]!, content: `${conversation[1]!.content} still growing…` },
    ];
    rerender(<MessageList messages={grown} busy onRevise={noop} onBranch={noop} />);
    expect(region.scrollTop).toBe(0);
  });
});

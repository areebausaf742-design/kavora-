// @vitest-environment jsdom
/**
 * Chat scroll & dock clearance contract.
 *
 * The layout and scroll navigation contract pins:
 *   1. a `pb-40` tail pad on the message list so the last line clears the
 *      dock,
 *   2. a stacking ladder of message list (0) < composer (10) < floating
 *      jump button (20), hovering subtly just above the composer input box,
 *   3. no floating "Scroll to top" pill cluttering the reading column,
 *   4. a small, circular icon-only "Jump to latest" button that only appears
 *      after scrolling more than 200px from the bottom, hides immediately at
 *      the bottom, and smoothly scrolls back to the newest message.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MessageList } from '@/components/chat/MessageList';
import { JUMP_TO_LATEST_REVEAL_PX } from '@/components/chat/scroll-follow';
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
  it('anchors the jump button just above the composer dock (not floating in the middle of text)', () => {
    expect(listSource).toContain('bottom-3');
    expect(listSource).not.toContain('bottom-24');
  });

  it('orders the layers: message list (0) < composer (10) < floating jump button (20)', () => {
    // Composer dock: sticky at the bottom of the viewport, above the list.
    expect(shellCss).toMatch(/^\.kv-dock \{[^}]*position: sticky;/m);
    expect(shellCss).toMatch(/^\.kv-dock \{[^}]*z-index: 10;/m);
    expect(shellCss).toMatch(/^\.kv-dock \{[^}]*margin-top: auto;[^}]*flex-shrink: 0;/m);
    // The jump anchor keeps its own layer above the composer.
    expect(chatCss).toMatch(/\.jump-to-latest-anchor\s*\{[^}]*z-index:\s*20;/);
    expect(chatCss).not.toContain('.scroll-to-top');
    expect(listSource).toContain('z-20');
  });

  it('never drops the safe-area aware dock padding contract', () => {
    expect(shellCss).toContain('padding: 8px 32px calc(24px + env(safe-area-inset-bottom, 0px));');
  });
});

describe('Scroll to top removal & circular Jump to latest UX', () => {
  it('completely removes the Scroll to top floating button regardless of scroll position', () => {
    renderList();
    const region = scrollRegion();
    mockGeometry(region, 4000, 400);

    expect(screen.queryByRole('button', { name: /scroll to top/i })).not.toBeInTheDocument();

    region.scrollTop = 900;
    fireEvent.scroll(region);
    expect(screen.queryByRole('button', { name: /scroll to top/i })).not.toBeInTheDocument();
    expect(listSource).not.toContain('Scroll to top');
    expect(listSource).not.toContain('scroll-to-top');
  });

  it('renders Jump to latest as a small, circular icon-only button without text', () => {
    renderList();
    const region = scrollRegion();
    mockGeometry(region, 2000, 500);

    // Scrolled 400px from bottom (> 200px threshold)
    region.scrollTop = 1100;
    fireEvent.scroll(region);

    const button = screen.getByRole('button', { name: 'Jump to latest' });
    expect(button.className).toContain('jump-to-latest');
    expect(button.textContent).toBe('');
    expect(button.querySelector('svg')).not.toBeNull();
    expect(chatCss).toMatch(/\.jump-to-latest\s*\{[^}]*width:\s*32px;[^}]*height:\s*32px;/);
    expect(chatCss).toMatch(/\.jump-to-latest\s*\{[^}]*border-radius:\s*9999?px;/);
  });

  it('only shows Jump to latest when scrolled more than 200px from bottom and hides immediately at bottom', () => {
    renderList();
    const region = scrollRegion();
    mockGeometry(region, 2000, 500); // max scrollTop = 1500

    // At bottom (distance = 0) -> hidden
    region.scrollTop = 1500;
    fireEvent.scroll(region);
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).not.toBeInTheDocument();

    // Scrolled up 150px from bottom (distance = 150 <= 200) -> still hidden
    region.scrollTop = 1350;
    fireEvent.scroll(region);
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).not.toBeInTheDocument();

    // Exact boundary: 200px from bottom (distance = 200, not > 200) -> hidden
    region.scrollTop = 1500 - JUMP_TO_LATEST_REVEAL_PX;
    fireEvent.scroll(region);
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).not.toBeInTheDocument();

    // Scrolled up 201px from bottom (distance = 201 > 200) -> visible
    region.scrollTop = 1500 - JUMP_TO_LATEST_REVEAL_PX - 1;
    fireEvent.scroll(region);
    expect(screen.getByRole('button', { name: 'Jump to latest' })).toBeInTheDocument();

    // Scroll back to the bottom -> instantly disappears
    region.scrollTop = 1500;
    fireEvent.scroll(region);
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).not.toBeInTheDocument();
  });

  it('smoothly scrolls back to the newest message and hides immediately when clicked', () => {
    renderList();
    const region = scrollRegion();
    mockGeometry(region, 2000, 500);
    const scrollToSpy = vi.fn();
    region.scrollTo = scrollToSpy;

    region.scrollTop = 600;
    fireEvent.scroll(region);
    const button = screen.getByRole('button', { name: 'Jump to latest' });

    fireEvent.click(button);
    expect(scrollToSpy).toHaveBeenCalledWith({ top: 1500, behavior: 'smooth' });
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).not.toBeInTheDocument();
  });

  it('reveals Jump to latest if streaming content pushes the bottom more than 200px away after user detached', () => {
    const { rerender } = renderList();
    const region = scrollRegion();
    mockGeometry(region, 1000, 400); // max scrollTop = 600

    // User nudges up slightly (50px from bottom: <= 200px, so button stays hidden)
    region.scrollTop = 550;
    fireEvent.wheel(region, { deltaY: -40 });
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).not.toBeInTheDocument();

    // Streaming grows scrollHeight so user is now 350px from bottom (> 200px)
    mockGeometry(region, 1300, 400);
    const grown: Message[] = [
      conversation[0]!,
      { ...conversation[1]!, content: `${conversation[1]!.content}\nMore streamed lines.` },
    ];
    rerender(<MessageList messages={grown} busy onRevise={noop} onBranch={noop} />);
    expect(screen.getByRole('button', { name: 'Jump to latest' })).toBeInTheDocument();
  });
});

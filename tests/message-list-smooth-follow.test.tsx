import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MessageList } from '@/components/chat/MessageList';
import {
  GLIDE_SNAP_PX,
  RELOCK_THRESHOLD_PX,
  RELEASE_THRESHOLD_PX,
  distanceFromBottom,
  followDecisionForScroll,
  glideStep,
} from '@/components/chat/scroll-follow';
import type { Message } from '@/types/workspace';

const noop = vi.fn();

const conversation: Message[] = [
  { id: 'u1', role: 'user', content: 'Explain scroll anchoring.' },
  {
    id: 'a1',
    role: 'assistant',
    content: 'Anchoring keeps the viewport stable.',
    status: 'complete',
  },
  { id: 'u2', role: 'user', content: 'And during streaming?' },
  { id: 'a2', role: 'assistant', content: 'The view follows the tail.', status: 'streaming' },
];

function renderList(messages: Message[] = conversation) {
  return render(<MessageList messages={messages} busy onRevise={noop} onBranch={noop} />);
}

function scrollRegion(): HTMLElement {
  return screen.getByRole('region', { name: 'Conversation' });
}

/** jsdom has no layout: give the scroll region a deterministic geometry. */
function mockGeometry(el: HTMLElement, scrollHeight: number, clientHeight: number) {
  Object.defineProperty(el, 'scrollHeight', { value: scrollHeight, configurable: true });
  Object.defineProperty(el, 'clientHeight', { value: clientHeight, configurable: true });
}

describe('glideStep — frame-rate independent ease toward the bottom', () => {
  it('moves toward the target without overshooting', () => {
    const next = glideStep(0, 100, 16);
    expect(next).toBeGreaterThan(0);
    expect(next).toBeLessThan(100);
  });

  it('is frame-rate independent: two 8ms steps ≈ one 16ms step', () => {
    const one = glideStep(0, 100, 16);
    const half = glideStep(0, 100, 8);
    const two = glideStep(half, 100, 8);
    expect(Math.abs(two - one)).toBeLessThan(0.001);
  });

  it('snaps to the target inside the snap radius so the loop terminates', () => {
    expect(glideStep(100 - GLIDE_SNAP_PX / 2, 100, 16)).toBe(100);
    expect(glideStep(100, 100, 16)).toBe(100);
  });

  it('does not move on a zero-length frame', () => {
    expect(glideStep(0, 100, 0)).toBe(0);
  });

  it('converges after a long frame gap (background tab resume)', () => {
    expect(glideStep(0, 100, 5000)).toBe(100);
  });

  it('glides upward too (rewinds), still without overshoot', () => {
    const next = glideStep(500, 300, 16);
    expect(next).toBeLessThan(500);
    expect(next).toBeGreaterThan(300);
  });
});

describe('distanceFromBottom', () => {
  it('measures the remaining scrollable distance', () => {
    expect(distanceFromBottom({ scrollTop: 600, scrollHeight: 1000, clientHeight: 400 })).toBe(0);
    expect(distanceFromBottom({ scrollTop: 0, scrollHeight: 1000, clientHeight: 400 })).toBe(600);
  });

  it('never reports a negative distance', () => {
    expect(distanceFromBottom({ scrollTop: 700, scrollHeight: 1000, clientHeight: 400 })).toBe(0);
  });
});

describe('followDecisionForScroll — user intent vs programmatic echoes', () => {
  const base = { scrollHeight: 1000, clientHeight: 400 };

  it('releases when the user scrolls far from the bottom', () => {
    expect(
      followDecisionForScroll({
        ...base,
        scrollTop: 600 - RELEASE_THRESHOLD_PX,
        previousTop: 600,
        lastProgrammaticTop: null,
      }),
    ).toBe('release');
  });

  it('never releases on a programmatic echo, even mid-glide far from the bottom', () => {
    // The glide wrote 480 while catching up to 600: the resulting scroll event
    // is our own write, not the user leaving.
    expect(
      followDecisionForScroll({
        ...base,
        scrollTop: 480,
        previousTop: 470,
        lastProgrammaticTop: 480,
      }),
    ).toBe('keep');
  });

  it('tolerates sub-pixel rounding between the written and reported scrollTop', () => {
    expect(
      followDecisionForScroll({
        ...base,
        scrollTop: 480.8,
        previousTop: 470,
        lastProgrammaticTop: 480,
      }),
    ).toBe('keep');
  });

  it('relocks when a downward user scroll lands at the bottom', () => {
    expect(
      followDecisionForScroll({
        ...base,
        scrollTop: 600 - RELOCK_THRESHOLD_PX / 2,
        previousTop: 300,
        lastProgrammaticTop: null,
      }),
    ).toBe('relock');
  });

  it('does not relock on an upward scroll that is merely near the bottom', () => {
    // A small trackpad tick upward from the bottom must not snap the user back.
    expect(
      followDecisionForScroll({
        ...base,
        scrollTop: 600 - RELOCK_THRESHOLD_PX / 2,
        previousTop: 600,
        lastProgrammaticTop: null,
      }),
    ).toBe('keep');
  });

  it('keeps the current state inside the hysteresis band', () => {
    expect(
      followDecisionForScroll({
        ...base,
        scrollTop: 550,
        previousTop: 540,
        lastProgrammaticTop: null,
      }),
    ).toBe('keep');
  });
});

describe('MessageList smooth auto-follow wiring', () => {
  it('releases auto-follow on an upward wheel tick even near the bottom without prematurely showing Jump to latest', () => {
    const { rerender } = renderList();
    const region = scrollRegion();
    mockGeometry(region, 1000, 400);
    region.scrollTop = 600;
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).not.toBeInTheDocument();
    fireEvent.wheel(region, { deltaY: -120 });
    // Near the bottom (distance = 0 <= 200px): button stays hidden,
    // yet auto-follow is released so streaming will not yank the viewport.
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).not.toBeInTheDocument();

    region.scrollTop = 550; // 50px from bottom: still <= 200px
    const grown: Message[] = [
      ...conversation.slice(0, 3),
      { ...conversation[3]!, content: 'Streaming more text while user reads nearby.' },
    ];
    rerender(<MessageList messages={grown} busy onRevise={noop} onBranch={noop} />);
    expect(region.scrollTop).toBe(550);
  });

  it('releases on touch drag and PageUp, and offers Jump to latest once scrolled > 200px from bottom', () => {
    renderList();
    const region = scrollRegion();
    mockGeometry(region, 1000, 400);
    region.scrollTop = 350; // 250px from bottom (> 200px)
    fireEvent.touchMove(region);
    fireEvent.scroll(region);
    expect(screen.getByRole('button', { name: 'Jump to latest' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Jump to latest' }));
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).not.toBeInTheDocument();
    region.scrollTop = 200; // 400px from bottom (> 200px)
    fireEvent.keyDown(region, { key: 'PageUp' });
    fireEvent.scroll(region);
    expect(screen.getByRole('button', { name: 'Jump to latest' })).toBeInTheDocument();
  });

  it('Jump to latest re-locks the follow and smoothly scrolls the region to the bottom', () => {
    renderList();
    const region = scrollRegion();
    mockGeometry(region, 1000, 400);
    region.scrollTop = 200;
    fireEvent.scroll(region);
    fireEvent.click(screen.getByRole('button', { name: 'Jump to latest' }));
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).not.toBeInTheDocument();
    expect(region.scrollTop).toBe(600);
  });

  it('a user scrollbar drag > 200px away shows Jump to latest, and scrolling back to the bottom hides it', () => {
    renderList();
    const region = scrollRegion();
    mockGeometry(region, 1000, 400);
    region.scrollTop = 200; // distance = 400px (> 200px)
    fireEvent.scroll(region);
    expect(screen.getByRole('button', { name: 'Jump to latest' })).toBeInTheDocument();
    region.scrollTop = 600; // distance = 0px
    fireEvent.scroll(region);
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).not.toBeInTheDocument();
  });

  it('keeps following while the tail streams (no jump button flicker)', () => {
    const { rerender } = renderList();
    const region = scrollRegion();
    mockGeometry(region, 1000, 400);
    const grown: Message[] = [
      ...conversation.slice(0, 3),
      { ...conversation[3]!, content: 'The view follows the tail smoothly as it grows.' },
    ];
    rerender(<MessageList messages={grown} busy onRevise={noop} onBranch={noop} />);
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).not.toBeInTheDocument();
  });
});

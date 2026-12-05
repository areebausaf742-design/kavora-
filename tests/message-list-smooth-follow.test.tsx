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
  { id: 'a1', role: 'assistant', content: 'Anchoring keeps the viewport stable.', status: 'complete' },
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
  it('releases auto-follow on an upward wheel tick and offers Jump to latest', () => {
    renderList();
    const region = scrollRegion();
    mockGeometry(region, 1000, 400);
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).not.toBeInTheDocument();
    fireEvent.wheel(region, { deltaY: -120 });
    expect(screen.getByRole('button', { name: 'Jump to latest' })).toBeInTheDocument();
  });

  it('releases on touch drag and on PageUp inside the conversation region', () => {
    renderList();
    const region = scrollRegion();
    mockGeometry(region, 1000, 400);
    fireEvent.touchMove(region);
    expect(screen.getByRole('button', { name: 'Jump to latest' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Jump to latest' }));
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).not.toBeInTheDocument();
    fireEvent.keyDown(region, { key: 'PageUp' });
    expect(screen.getByRole('button', { name: 'Jump to latest' })).toBeInTheDocument();
  });

  it('Jump to latest re-locks the follow and pins the region to the bottom', () => {
    renderList();
    const region = scrollRegion();
    mockGeometry(region, 1000, 400);
    fireEvent.wheel(region, { deltaY: -240 });
    fireEvent.click(screen.getByRole('button', { name: 'Jump to latest' }));
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).not.toBeInTheDocument();
    // Test runtime has no animation frames: the pin is synchronous.
    expect(region.scrollTop).toBe(600);
  });

  it('a user scrollbar drag away releases, and dragging back to the bottom re-locks', () => {
    renderList();
    const region = scrollRegion();
    mockGeometry(region, 1000, 400);
    region.scrollTop = 200;
    fireEvent.scroll(region);
    expect(screen.getByRole('button', { name: 'Jump to latest' })).toBeInTheDocument();
    region.scrollTop = 595;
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

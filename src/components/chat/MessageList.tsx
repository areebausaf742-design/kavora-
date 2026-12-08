'use client';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import type { ComponentProps, ReactElement, UIEvent } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import type { Message, MessageToolActivity } from '@/types/workspace';
import { MessageTurn } from './MessageTurn';
import { ToolActivityLine } from './ToolActivity';
import { followDecisionForScroll, glideStep, prefersReducedMotion } from './scroll-follow';

/**
 * Conversations up to this size reuse settled turn elements between renders.
 * Beyond it the cache is skipped so a very large thread cannot pin one element
 * per message in memory — correctness is unaffected either way.
 */
const MAX_CACHED_TURNS = 600;

/**
 * Distance from the head of the thread at which the "Scroll to top" pill
 * reveals itself. Web-search answers can run to many screens, so once the
 * user has scrolled a meaningful way down they get a one-tap ride back to
 * the beginning of the chat.
 */
const SCROLL_TOP_REVEAL_PX = 160;

type TurnActions = Omit<ComponentProps<typeof MessageTurn>, 'message'>;

/** A turn element kept from a previous render, with the props it was built from. */
export interface CachedTurn {
  props: Readonly<Record<string, unknown>>;
  element: ReactElement;
}

/**
 * A settled turn whose props are unchanged produces an identical element, so
 * reusing the previous one lets React skip that whole subtree. Streaming only
 * touches the active turn; without this every delta re-created every turn
 * element in the conversation.
 *
 * Every prop is compared (not a hand-picked subset), so a prop added to
 * MessageTurn later still invalidates the cache.
 */
export function shouldReuseTurn(
  cached: CachedTurn,
  props: Readonly<Record<string, unknown>>,
): boolean {
  const previous = cached.props;
  const keys = Object.keys(props);
  if (Object.keys(previous).length !== keys.length) return false;
  for (const key of keys) {
    if (previous[key] !== props[key]) return false;
  }
  return true;
}

function canUseAnimationFrame(): boolean {
  try {
    if (typeof process !== 'undefined' && (process.env.VITEST || process.env.NODE_ENV === 'test')) {
      return false;
    }
    return typeof requestAnimationFrame === 'function';
  } catch {
    return false;
  }
}

export const MessageList = memo(function MessageList({
  messages,
  pendingTool,
  ...actions
}: {
  messages: Message[];
  /** Named plugin activity while the placeholder turn has no message yet. */
  pendingTool?: MessageToolActivity | null;
} & TurnActions) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [isFollowing, setIsFollowing] = useState(true);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const knownCount = useRef(messages.length);
  const mounted = useRef(false);
  const glideRaf = useRef<number | null>(null);
  const glideTime = useRef<number | null>(null);
  const lastWrittenTop = useRef<number | null>(null);
  const previousTop = useRef(0);
  const turnCache = useRef(new Map<string, CachedTurn>());

  const last = messages.at(-1);
  let lastStreamingAssistantIndex = -1;
  let lastAssistantIndex = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'assistant') {
      if (lastAssistantIndex === -1) lastAssistantIndex = i;
      if (lastStreamingAssistantIndex === -1 && messages[i]?.status === 'streaming') {
        lastStreamingAssistantIndex = i;
      }
      if (lastAssistantIndex !== -1 && lastStreamingAssistantIndex !== -1) break;
    }
  }
  const showPendingThinking = actions.busy && lastStreamingAssistantIndex === -1;
  /**
   * Before the assistant placeholder exists there is no message to read a tool
   * from, so the activity comes from the placeholder the list renders itself.
   * It keeps the pending state honest: the line names the provider plugin
   * context is being gathered from, rather than a generic sweep.
   */
  const pendingActivity = showPendingThinking ? (pendingTool ?? undefined) : undefined;

  const setFollowing = useCallback((value: boolean) => {
    if (following.current === value) return;
    following.current = value;
    setIsFollowing(value);
  }, []);

  /**
   * Pin the region to its bottom with one scoped scrollTop write. Unlike
   * scrollIntoView this never scrolls ancestor elements and never runs during
   * paint — the write is the only layout touch of the frame.
   */
  const pinToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const target = Math.max(0, el.scrollHeight - el.clientHeight);
    lastWrittenTop.current = target;
    el.scrollTop = target;
  }, []);

  const stopGlide = useCallback(() => {
    if (glideRaf.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(glideRaf.current);
    }
    glideRaf.current = null;
    glideTime.current = null;
  }, []);

  /**
   * Glide toward the bottom: one scrollTop write per frame on an exponential
   * ease, so a streamed chunk reads as a smooth slide instead of a jump. The
   * loop ends as soon as the bottom is reached and is re-kicked by the content
   * effect on the next delta — no work runs while the stream is idle.
   */
  const startGlide = useCallback(() => {
    if (!canUseAnimationFrame() || prefersReducedMotion()) {
      stopGlide();
      pinToBottom();
      return;
    }
    if (glideRaf.current !== null) return;
    const frame = (now: number) => {
      glideRaf.current = null;
      const el = scrollRef.current;
      if (!el || !following.current) {
        glideTime.current = null;
        return;
      }
      const target = Math.max(0, el.scrollHeight - el.clientHeight);
      const current = el.scrollTop;
      const deltaMs = glideTime.current === null ? 16.7 : now - glideTime.current;
      glideTime.current = now;
      const next = glideStep(current, target, deltaMs);
      if (next !== current) {
        lastWrittenTop.current = next;
        el.scrollTop = next;
      }
      if (next !== target && following.current) {
        glideRaf.current = requestAnimationFrame(frame);
      } else {
        glideTime.current = null;
      }
    };
    glideRaf.current = requestAnimationFrame(frame);
  }, [pinToBottom, stopGlide]);

  useEffect(() => {
    const appended = messages.length > knownCount.current;
    const structural = messages.length !== knownCount.current;
    knownCount.current = messages.length;
    if (appended) {
      // A new message was appended: re-lock auto-scroll so the view follows it.
      setFollowing(true);
    }
    if (!following.current) return;

    // Mounts, thread switches, appends, and rewinds anchor instantly; only a
    // growing tail glides, so opening a long thread never plays a scroll movie.
    if (!mounted.current || structural) {
      mounted.current = true;
      stopGlide();
      pinToBottom();
      return;
    }
    startGlide();
  }, [
    messages.length,
    last?.content,
    last?.thought,
    last?.thoughts?.length,
    last?.tools,
    last?.status,
    pinToBottom,
    setFollowing,
    startGlide,
    stopGlide,
  ]);

  // Explicit user intent always wins over the follow: an upward wheel tick,
  // a touch drag, or a paging key releases it immediately, even near the
  // bottom where the distance heuristic alone would keep snapping back.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const release = () => {
      stopGlide();
      setFollowing(false);
    };
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) release();
    };
    const onTouchMove = () => release();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'PageUp' || event.key === 'ArrowUp' || event.key === 'Home') release();
    };
    el.addEventListener('wheel', onWheel, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: true });
    el.addEventListener('keydown', onKeyDown);

    // Keyboard opening, rotation, or a sidebar resize changes the region's
    // height: stay pinned to the tail while following, without a glide.
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(() => {
        if (following.current) pinToBottom();
      });
      observer.observe(el);
    }

    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('keydown', onKeyDown);
      observer?.disconnect();
    };
  }, [pinToBottom, setFollowing, stopGlide]);

  useEffect(() => stopGlide, [stopGlide]);

  const jumpToLatest = useCallback(() => {
    setFollowing(true);
    startGlide();
  }, [setFollowing, startGlide]);

  /**
   * Ride back to the first message. The follow is released first so a live
   * stream cannot glide the view straight back to the tail, and the
   * programmatic-write bookkeeping is reset so the scroll we are about to
   * make reads as user intent.
   */
  const scrollToTop = useCallback(() => {
    const el = scrollRef.current;
    stopGlide();
    setFollowing(false);
    setShowScrollTop(false);
    if (!el) return;
    lastWrittenTop.current = 0;
    previousTop.current = 0;
    el.scrollTop = 0;
  }, [setFollowing, stopGlide]);

  const handleScroll = useCallback(
    (e: UIEvent<HTMLDivElement>) => {
      const el = e.currentTarget;
      const decision = followDecisionForScroll({
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        previousTop: previousTop.current,
        lastProgrammaticTop: lastWrittenTop.current,
      });
      previousTop.current = el.scrollTop;
      if (decision === 'relock') setFollowing(true);
      else if (decision === 'release') {
        stopGlide();
        setFollowing(false);
      }
      // The pill mirrors the position, not the follow state: it shows whenever
      // the head of the thread is far enough above the viewport to be worth a
      // shortcut back to.
      setShowScrollTop(el.scrollTop > SCROLL_TOP_REVEAL_PX);
    },
    [setFollowing, stopGlide],
  );

  const cache = messages.length <= MAX_CACHED_TURNS ? turnCache.current : null;
  const turns = messages.map((message, index) => {
    // Same prop precedence as the JSX below: `actions` is spread last but one.
    const props = {
      message,
      isActiveStream: index === lastStreamingAssistantIndex,
      ...actions,
      isLatest: index === lastAssistantIndex,
    } as ComponentProps<typeof MessageTurn>;
    const cached = cache?.get(message.id);
    if (cached && shouldReuseTurn(cached, props)) {
      return cached.element;
    }
    const element = <MessageTurn key={message.id} {...props} />;
    cache?.set(message.id, { props, element });
    return element;
  });
  if (cache && cache.size > messages.length) {
    // Thread switches and rewinds drop turns that are no longer rendered.
    const live = new Set(messages.map((message) => message.id));
    for (const id of cache.keys()) {
      if (!live.has(id)) cache.delete(id);
    }
  }

  return (
    <div className="relative flex flex-1 flex-col min-h-0 w-full">
      <div
        ref={scrollRef}
        className="conversation-scroll kv-msg-scroll flex-1 min-h-0 w-full"
        // A scrollable region must be reachable from the keyboard; the label
        // gives screen readers a landmark instead of an anonymous div.
        role="region"
        aria-label="Conversation"
        tabIndex={0}
        onScroll={handleScroll}
      >
        {/* `pb-40` mirrors the message-list padding contract in chat.css:
            the tall tail pad keeps the last line of a long answer — and the
            floating jump/scroll pills — clear of the composer dock instead
            of underneath it. */}
        <div className="message-list kv-msg-list pb-40">
          {messages.length === 0 && !showPendingThinking ? (
            <div className="welcome flex flex-1 flex-col items-center justify-center py-12">
              <h2 className="font-sans text-2xl leading-8 font-medium tracking-tight text-[var(--text)]">
                What can I help with?
              </h2>
            </div>
          ) : (
            <>
              {turns}
              {showPendingThinking && (
                <div
                  className="message-turn assistant-turn w-full bg-transparent border-0 text-left"
                  aria-label="Kavora response"
                >
                  {/* One readable label (the sweep is a clipped CSS
                      pseudo-element), replaced by the named provider line the
                      moment a plugin tool really starts. The sr-only status
                      region below owns the announcement. */}
                  {pendingActivity ? (
                    <ToolActivityLine activity={pendingActivity} />
                  ) : (
                    <div
                      className="kv-msg-thinking"
                      data-active="true"
                      data-thinking-state="pending"
                      data-streaming-indicator="true"
                    >
                      <span className="kv-msg-thinking-label">Kavora is thinking…</span>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
          <div ref={bottom} />
        </div>
      </div>
      {/* Both floating pills hang outside the scroll region so the fade
          mask never touches them, and at z-20 they always paint above the
          composer dock (z-10): the jump pill lifts to `bottom-24` so it
          clears the input box entirely. */}
      {!isFollowing && (
        <div className="jump-to-latest-anchor pointer-events-none absolute inset-x-0 bottom-24 z-20 flex justify-center">
          <button
            type="button"
            className="jump-to-latest pointer-events-auto z-20"
            onClick={jumpToLatest}
            aria-label="Jump to latest"
          >
            <span>Jump to latest</span>
            <ArrowDown aria-hidden="true" />
          </button>
        </div>
      )}
      {showScrollTop && (
        <div className="scroll-to-top-anchor pointer-events-none absolute inset-x-0 top-3 z-20 flex justify-center">
          <button
            type="button"
            className="scroll-to-top pointer-events-auto z-20"
            onClick={scrollToTop}
            aria-label="Scroll to top"
          >
            <span>Scroll to top</span>
            <ArrowUp aria-hidden="true" />
          </button>
        </div>
      )}
      <span role="status" aria-live="polite" className="sr-only">
        {/*
          Screen readers heard "Response complete" for a turn that ended in an
          error or was stopped, because only `busy` was considered. The live
          region now reports the turn's real outcome.
        */}
        {actions.busy
          ? 'Kavora is responding'
          : last?.role !== 'assistant'
            ? 'Ready'
            : last.status === 'error'
              ? 'Response failed'
              : last.status === 'stopped'
                ? 'Response stopped'
                : 'Response complete'}
      </span>
    </div>
  );
});

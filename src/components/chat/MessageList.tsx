'use client';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import type { ComponentProps, ReactElement } from 'react';
import { ArrowDown } from 'lucide-react';
import type { Message } from '@/types/workspace';
import { MessageTurn } from './MessageTurn';

/**
 * Conversations up to this size reuse settled turn elements between renders.
 * Beyond it the cache is skipped so a very large thread cannot pin one element
 * per message in memory — correctness is unaffected either way.
 */
const MAX_CACHED_TURNS = 600;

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
  ...actions
}: { messages: Message[] } & TurnActions) {
  const bottom = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [isFollowing, setIsFollowing] = useState(true);
  const knownCount = useRef(messages.length);
  const scrollRafRef = useRef<number | null>(null);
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

  useEffect(() => {
    const appended = messages.length > knownCount.current;
    if (appended) {
      // A new message was appended: re-lock auto-scroll so the view follows it.
      following.current = true;
      setIsFollowing(true);
    }
    knownCount.current = messages.length;
    if (!following.current) return;

    if (!appended && canUseAnimationFrame()) {
      if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null;
        if (following.current) bottom.current?.scrollIntoView?.({ block: 'end' });
      });
      return;
    }

    bottom.current?.scrollIntoView?.({ block: 'end' });
  }, [messages.length, last?.content, last?.thoughts?.length, last?.status]);

  useEffect(
    () => () => {
      if (scrollRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(scrollRafRef.current);
      }
    },
    [],
  );

  const setFollowing = useCallback((value: boolean) => {
    if (following.current === value) return;
    following.current = value;
    setIsFollowing(value);
  }, []);

  const jumpToLatest = useCallback(() => {
    following.current = true;
    setIsFollowing(true);
    bottom.current?.scrollIntoView?.({ block: 'end', behavior: 'smooth' });
  }, []);

  const handleScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      const el = e.currentTarget;
      setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight < 120);
    },
    [setFollowing],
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
        className="conversation-scroll kv-msg-scroll flex-1 min-h-0 w-full"
        // A scrollable region must be reachable from the keyboard; the label
        // gives screen readers a landmark instead of an anonymous div.
        role="region"
        aria-label="Conversation"
        tabIndex={0}
        onScroll={handleScroll}
      >
        <div className="message-list kv-msg-list">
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
                  {/* Same markup as MessageTurn's thinking state: one readable
                      label whose sweep is a clipped CSS pseudo-element. The
                      sr-only status region below owns the announcement. */}
                  <div
                    className="kv-msg-thinking"
                    data-active="true"
                    data-streaming-indicator="true"
                  >
                    <span className="kv-msg-thinking-label">Thinking</span>
                  </div>
                </div>
              )}
            </>
          )}
          <div ref={bottom} />
        </div>
      </div>
      {!isFollowing && (
        <div
          className="jump-to-latest-anchor pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center"
          style={{ position: 'absolute' }}
        >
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

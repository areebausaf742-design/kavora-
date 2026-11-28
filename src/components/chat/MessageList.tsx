'use client';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import type { ComponentProps } from 'react';
import { ArrowDown } from 'lucide-react';
import type { Message } from '@/types/workspace';
import { MessageTurn } from './MessageTurn';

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
}: { messages: Message[] } & Omit<ComponentProps<typeof MessageTurn>, 'message'>) {
  const bottom = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [isFollowing, setIsFollowing] = useState(true);
  const knownCount = useRef(messages.length);
  const scrollRafRef = useRef<number | null>(null);

  const last = messages.at(-1);
  const showPendingThinking =
    actions.busy && !(last?.role === 'assistant' && last?.status === 'streaming');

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

  return (
    <div className="conversation-scroll" onScroll={handleScroll}>
      <div className="message-list" aria-label="Conversation">
        {messages.map((message) => (
          <MessageTurn key={message.id} message={message} {...actions} />
        ))}
        {showPendingThinking && (
          <div className="message-turn assistant-turn" aria-label="Kavora response">
            <span className="demo-label sr-only">Kavora AI</span>
            <div className="kavora-thinking-wrap" data-active="true" aria-hidden={false}>
              <div className="kavora-thinking-row">
                <span className="kavora-thinking-orb" aria-hidden="true" />
                <span className="kavora-thinking-shimmer font-medium tracking-tight">
                  Kavora is thinking...
                </span>
              </div>
            </div>
          </div>
        )}
        <div ref={bottom} />
      </div>
      {!isFollowing && (
        <div className="jump-to-latest-anchor">
          <button
            type="button"
            className="jump-to-latest"
            onClick={jumpToLatest}
            aria-label="Jump to latest"
          >
            <span>Jump to latest</span>
            <ArrowDown aria-hidden="true" />
          </button>
        </div>
      )}
      <span role="status" aria-live="polite" className="sr-only">
        {actions.busy ? 'Kavora is responding' : 'Response complete'}
      </span>
    </div>
  );
});

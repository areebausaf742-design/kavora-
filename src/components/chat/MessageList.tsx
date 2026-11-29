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

  return (
    <div className="relative flex flex-1 flex-col min-h-0 w-full">
      <div className="conversation-scroll kv-msg-scroll flex-1 min-h-0 w-full" onScroll={handleScroll}>
        <div className="message-list kv-msg-list" aria-label="Conversation">
          {messages.length === 0 && !showPendingThinking ? (
            <div className="welcome flex flex-1 flex-col items-center justify-center py-12">
              <h2 className="font-sans text-2xl leading-8 font-medium tracking-tight text-[var(--text)]">
                What can I help with?
              </h2>
            </div>
          ) : (
            <>
              {messages.map((message, index) => (
                <MessageTurn
                  key={message.id}
                  message={message}
                  isActiveStream={index === lastStreamingAssistantIndex}
                  {...actions}
                  isLatest={index === lastAssistantIndex}
                />
              ))}
              {showPendingThinking && (
                <div
                  className="message-turn assistant-turn w-full bg-transparent border-0 text-left"
                  aria-label="Kavora response"
                >
                  <span className="demo-label sr-only" aria-hidden="true" />
                  <div
                    className="kv-msg-thinking"
                    data-active="true"
                    data-streaming-indicator="true"
                    aria-hidden={false}
                  >
                    <span>Thinking</span>
                    <span className="kv-msg-thinking-dots" aria-hidden="true">
                      <span className="kv-msg-thinking-dot" />
                      <span className="kv-msg-thinking-dot" />
                      <span className="kv-msg-thinking-dot" />
                    </span>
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
        {actions.busy ? 'Kavora is responding' : 'Response complete'}
      </span>
    </div>
  );
});

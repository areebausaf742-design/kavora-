'use client';
import { useEffect, useRef } from 'react';
import type { ComponentProps } from 'react';
import type { Message } from '@/types/workspace';
import { MessageTurn } from './MessageTurn';
export function MessageList({
  messages,
  ...actions
}: { messages: Message[] } & Omit<ComponentProps<typeof MessageTurn>, 'message'>) {
  const bottom = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const last = messages.at(-1);
  const showPendingThinking =
    actions.busy && !(last?.role === 'assistant' && last?.status === 'streaming');
  useEffect(() => {
    if (following.current) bottom.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, last?.content]);
  return (
    <div
      className="conversation-scroll"
      onScroll={(e) => {
        const el = e.currentTarget;
        following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
      }}
    >
      <div className="message-list mx-auto max-w-3xl space-y-8" aria-label="Conversation">
        {messages.map((message) => (
          <MessageTurn key={message.id} message={message} {...actions} />
        ))}
        {showPendingThinking && (
          <div className="message-turn assistant-turn" aria-label="Kavora response">
            <div className="response-byline">
              <span className="demo-label">Kavora AI</span>
            </div>
            <div className="kavora-thinking-row">
              <span className="kavora-thinking-orb" aria-hidden="true" />
              <span className="kavora-thinking-shimmer font-medium tracking-tight">
                Kavora is thinking...
              </span>
            </div>
          </div>
        )}
        <div ref={bottom} />
      </div>
      <span role="status" aria-live="polite" className="sr-only">
        {actions.busy ? 'Kavora is responding' : 'Response complete'}
      </span>
    </div>
  );
}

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
        <div ref={bottom} />
      </div>
      <span role="status" aria-live="polite" className="sr-only">
        {actions.busy ? 'Kavora is responding' : 'Response complete'}
      </span>
    </div>
  );
}

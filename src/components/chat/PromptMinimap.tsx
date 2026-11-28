'use client';
import { memo } from 'react';
import type { Message } from '@/types/workspace';

function areUserPromptsEqual(
  prev: { messages: Message[] },
  next: { messages: Message[] },
): boolean {
  if (prev.messages === next.messages) return true;
  const prevPrompts = prev.messages.filter((m) => m.role === 'user');
  const nextPrompts = next.messages.filter((m) => m.role === 'user');
  if (prevPrompts.length !== nextPrompts.length) return false;
  for (let i = 0; i < prevPrompts.length; i += 1) {
    if (
      prevPrompts[i]!.id !== nextPrompts[i]!.id ||
      prevPrompts[i]!.content !== nextPrompts[i]!.content
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Right-edge minimap of the active thread: one tick per user prompt.
 * Selecting a tick scrolls the conversation straight to that turn.
 */
export const PromptMinimap = memo(function PromptMinimap({
  messages,
}: {
  messages: Message[];
}) {
  const prompts = messages.filter((message) => message.role === 'user');
  if (prompts.length === 0) return null;
  return (
    <nav
      aria-label="Prompt minimap"
      className="absolute top-1/2 right-3 z-[var(--z-sticky)] hidden -translate-y-1/2 flex-col items-end gap-1.5 border-0 bg-transparent p-1 opacity-40 transition-opacity duration-[var(--duration-fast)] hover:opacity-100 focus-within:opacity-100 md:flex"
    >
      {prompts.map((prompt, index) => (
        <button
          key={prompt.id}
          type="button"
          className="h-0.5! w-3! rounded-full! border-0! bg-muted-foreground/50! p-0! transition-all! duration-[var(--duration-fast)]! hover:w-5! hover:bg-muted-foreground! focus-visible:w-5! focus-visible:bg-foreground!"
          aria-label={`Jump to prompt ${index + 1}: ${prompt.content.slice(0, 40)}`}
          title={prompt.content.slice(0, 160)}
          onClick={() => {
            document
              .getElementById(`turn-${prompt.id}`)
              ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
          }}
        />
      ))}
    </nav>
  );
}, areUserPromptsEqual);

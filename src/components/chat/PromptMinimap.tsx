'use client';
import type { Message } from '@/types/workspace';

/**
 * Right-edge minimap of the active thread: one tick per user prompt.
 * Selecting a tick scrolls the conversation straight to that turn.
 */
export function PromptMinimap({ messages }: { messages: Message[] }) {
  const prompts = messages.filter((message) => message.role === 'user');
  if (prompts.length === 0) return null;
  return (
    <nav className="prompt-minimap" aria-label="Prompt minimap">
      {prompts.map((prompt, index) => (
        <button
          key={prompt.id}
          type="button"
          className="minimap-tick"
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
}

'use client';
import { useState } from 'react';
import Markdown from 'react-markdown';
import { ChevronDown, Copy, GitBranch, Pencil, RotateCcw, PanelRightOpen } from 'lucide-react';
import { Button } from '@/components/ui';
import { Textarea } from '@/components/ui/textarea';
import type { Artifact, Message } from '@/types/workspace';
import { CodeBlock, copyText } from './CodeBlock';
export function MessageTurn({
  message,
  busy,
  onOpen,
  onRevise,
  onBranch,
}: {
  message: Message;
  busy: boolean;
  onOpen: (artifact: Artifact) => void;
  onRevise: (id: string, text?: string) => void;
  onBranch: (id: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(message.content);
  if (message.role === 'user')
    return (
      <article
        className="message-turn user-turn"
        id={`turn-${message.id}`}
        aria-label="Your message"
      >
        {editing ? (
          <form
            className="edit-message"
            onSubmit={(e) => {
              e.preventDefault();
              if (draft.trim()) {
                onRevise(message.id, draft.trim());
                setEditing(false);
              }
            }}
          >
            <Textarea
              aria-label="Edit message"
              autoFocus
              maxLength={20000}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <div className="edit-actions">
              <Button className="text-action" onClick={() => setEditing(false)}>
                Cancel
              </Button>
              <Button
                type="submit"
                className="text-action primary"
                disabled={!draft.trim() || busy}
              >
                Resubmit
              </Button>
            </div>
          </form>
        ) : (
          <>
            <p className="user-prompt">{message.content}</p>
            <Button
              className="icon edit-trigger"
              aria-label="Edit and resubmit message"
              disabled={busy}
              onClick={() => {
                setDraft(message.content);
                setEditing(true);
              }}
            >
              <Pencil />
            </Button>
          </>
        )}
      </article>
    );
  return (
    <article
      className="message-turn assistant-turn"
      id={`turn-${message.id}`}
      aria-label="Kavora response"
    >
      <div className="response-byline">
        <span className="demo-label">Kavora AI</span>
      </div>
      {message.status === 'streaming' && (
        <div className="kavora-thinking-row">
          <span className="kavora-thinking-orb" aria-hidden="true" />
          <span className="kavora-thinking-shimmer font-medium tracking-tight">
            Kavora is thinking...
          </span>
        </div>
      )}
      {message.thoughts && (
        <details className="thought-process">
          <summary>
            Thought for 1.2s · {message.thoughts.length} steps <ChevronDown />
          </summary>
          <div className="reasoning-trace">
            <p className="trace-note">Illustrative demo summary, not live model reasoning.</p>
            <ol>
              {message.thoughts.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          </div>
        </details>
      )}
      <div className="editorial-prose">
        <Markdown>{message.content}</Markdown>
        {message.status === 'streaming' && <span className="stream-cursor" aria-hidden="true" />}
      </div>
      {message.artifact && <CodeBlock artifact={message.artifact} onOpen={onOpen} />}
      {message.status === 'stopped' && (
        <p className="response-status">Response stopped. Regenerate to try again.</p>
      )}
      <div className="response-actions">
        <Button
          className="icon"
          aria-label="Copy response"
          onClick={() => void copyText(message.content)}
        >
          <Copy />
        </Button>
        <Button
          className="icon"
          aria-label="Regenerate response"
          disabled={busy}
          onClick={() => onRevise(message.id)}
        >
          <RotateCcw />
        </Button>
        <Button
          className="icon"
          aria-label="Branch conversation"
          disabled={busy}
          onClick={() => onBranch(message.id)}
        >
          <GitBranch />
        </Button>
        {message.artifact && (
          <Button
            className="icon"
            aria-label="Open Artifact"
            onClick={() => onOpen(message.artifact!)}
          >
            <PanelRightOpen />
          </Button>
        )}
      </div>
    </article>
  );
}

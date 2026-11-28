'use client';
import { useEffect, useRef, useState } from 'react';
import Markdown, { type Components } from 'react-markdown';
import {
  Check,
  ChevronDown,
  Copy,
  GitBranch,
  Pencil,
  RotateCcw,
  PanelRightOpen,
  Search,
} from 'lucide-react';
import { Button } from '@/components/ui';
import { Textarea } from '@/components/ui/textarea';
import { isRetryableSearchError, searchErrorMessage } from '@/lib/web-search-client';
import type { Artifact, Message } from '@/types/workspace';
import { CodeBlock, copyText } from './CodeBlock';
import { linkCitations, SearchErrorNotice, SearchStatusLine, SourceList } from './WebSearch';

const COPY_FEEDBACK_MS = 1600;

/**
 * Remove the fenced code block that duplicates the message artifact so the
 * code is rendered exactly once — inside the CodeBlock card, not in the prose.
 */
function stripArtifactFence(content: string, artifact: Artifact): string {
  const target = artifact.code.trim();
  if (!target) return content;
  return content.replace(/```[^\n]*\r?\n([\s\S]*?)```/g, (match, inner: string) =>
    inner.trim() === target ? '' : match,
  );
}

const markdownComponents: Components = {
  table: (props) => {
    const { node, ...rest } = props;
    void node;
    return (
      <div className="kavora-table-wrap">
        <table {...rest} />
      </div>
    );
  },
  a: (props) => {
    const { node, ...rest } = props;
    void node;
    const href = typeof rest.href === 'string' ? rest.href : '';
    if (href.startsWith('#source-')) {
      // In-page citation pointing at a source card; no new tab.
      return <a {...rest} className="citation-ref" />;
    }
    const external = /^https?:\/\//i.test(href);
    return external ? <a {...rest} target="_blank" rel="noopener noreferrer" /> : <a {...rest} />;
  },
};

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
  const [copied, setCopied] = useState(false);
  const copyResetRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (copyResetRef.current) clearTimeout(copyResetRef.current);
    },
    [],
  );

  const handleCopyResponse = async () => {
    if (!(await copyText(message.content))) return;
    setCopied(true);
    if (copyResetRef.current) clearTimeout(copyResetRef.current);
    copyResetRef.current = setTimeout(() => setCopied(false), COPY_FEEDBACK_MS);
  };

  if (message.role === 'user')
    return (
      <article
        className="message-turn user-turn"
        id={`turn-${message.id}`}
        aria-label="Your message"
      >
        {message.webSearch && (
          <p className="user-search-note">
            <Search aria-hidden="true" />
            <span>Web search</span>
          </p>
        )}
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
          <div className="user-row">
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
            <p className="user-prompt">{message.content}</p>
          </div>
        )}
      </article>
    );
  const streaming = message.status === 'streaming';
  const thinking = streaming && message.content.trim().length === 0;
  const search = message.search;
  const sources = search?.sources ?? [];
  const activeSearch =
    search?.status === 'searching' || search?.status === 'synthesizing' ? search.status : null;
  const stripped = message.artifact
    ? stripArtifactFence(message.content, message.artifact)
    : message.content;
  const markdown = linkCitations(stripped, message.id, sources.length);
  return (
    <article
      className="message-turn assistant-turn"
      id={`turn-${message.id}`}
      aria-label="Kavora response"
      data-status={message.status}
    >
      <span className="demo-label sr-only">Kavora AI</span>
      {activeSearch && <SearchStatusLine status={activeSearch} sourceCount={sources.length} />}
      {streaming && !activeSearch && (
        <div
          className="kavora-thinking-wrap"
          data-active={thinking ? 'true' : 'false'}
          aria-hidden={!thinking}
        >
          <div className="kavora-thinking-row">
            <span className="kavora-thinking-orb" aria-hidden="true" />
            <span className="kavora-thinking-shimmer font-medium tracking-tight">
              Kavora is thinking...
            </span>
          </div>
        </div>
      )}
      {message.thoughts && message.thoughts.length > 0 && (
        <details className="thought-process">
          <summary>
            Thought process · {message.thoughts.length}{' '}
            {message.thoughts.length === 1 ? 'step' : 'steps'} <ChevronDown />
          </summary>
          <div className="reasoning-trace">
            <ol>
              {message.thoughts.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          </div>
        </details>
      )}
      <div className={streaming ? 'editorial-prose is-streaming' : 'editorial-prose'}>
        <Markdown components={markdownComponents}>{markdown}</Markdown>
      </div>
      {search?.status === 'error' && search.error && (
        <SearchErrorNotice
          error={{
            code: search.error.code,
            message: searchErrorMessage(search.error.code, search.error.message),
          }}
          busy={busy}
          onRetry={
            isRetryableSearchError(search.error.code) ? () => onRevise(message.id) : undefined
          }
        />
      )}
      {message.artifact && <CodeBlock artifact={message.artifact} onOpen={onOpen} />}
      {sources.length > 0 && <SourceList messageId={message.id} sources={sources} />}
      {message.status === 'stopped' && (
        <p className="response-status">Response stopped. Regenerate to try again.</p>
      )}
      <div className="response-actions">
        <Button
          className="icon"
          aria-label="Copy response"
          onClick={() => void handleCopyResponse()}
        >
          {copied ? <Check /> : <Copy />}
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

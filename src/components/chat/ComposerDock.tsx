'use client';
import { useEffect, useRef, useState } from 'react';
import { ArrowUp, Paperclip, Search, Sparkles, Square, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button, Input, Tooltip } from '@/components/ui';
import { Textarea } from '@/components/ui/textarea';

const DYNAMIC_PROMPTS = [
  'Ask Kavora anything...',
  'Design a zero-downtime database migration...',
  'Audit my TypeScript code for hidden race conditions...',
  'Explain transformer attention math in plain English...',
  'Draft a high-converting product launch strategy...',
] as const;

const WEB_SEARCH_HINT_ID = 'composer-web-search-hint';

export function ComposerDock({
  streaming,
  onSend,
  onStop,
  initialDraft = '',
  extended,
  onExtendedChange,
  webSearch = false,
  onWebSearchChange,
}: {
  streaming: boolean;
  onSend: (text: string, extended: boolean, webSearch: boolean) => boolean;
  onStop: () => void;
  initialDraft?: string;
  extended: boolean;
  onExtendedChange: (extended: boolean) => void;
  webSearch?: boolean;
  onWebSearchChange?: (webSearch: boolean) => void;
}) {
  const [draft, setDraft] = useState(initialDraft);
  const [context, setContext] = useState<{ name: string; text: string } | null>(null);
  const [promptIndex, setPromptIndex] = useState(0);
  const promptRef = useRef(0);
  const [leavingIndex, setLeavingIndex] = useState<number | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const isDraftEmpty = draft.length === 0;

  useEffect(() => {
    if (!isDraftEmpty) return;
    const timer = window.setInterval(() => {
      const previous = promptRef.current;
      const next = (previous + 1) % DYNAMIC_PROMPTS.length;
      promptRef.current = next;
      setLeavingIndex(previous);
      setPromptIndex(next);
    }, 3200);
    return () => window.clearInterval(timer);
  }, [isDraftEmpty]);

  const send = () => {
    const text = [
      draft.trim(),
      context ? `Attached context (${context.name}):\n${context.text}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    if (text.length > 20000) {
      toast.error('Shorten the message or remove some context before sending.');
      return;
    }
    if (text && onSend(text, extended, webSearch)) {
      setDraft('');
      setContext(null);
      textarea.current?.focus();
    }
  };
  return (
    <div
      className="composer-wrap kavora-composer-aura"
      data-aura-phase={promptIndex}
      data-typing={isDraftEmpty ? 'false' : 'true'}
      data-streaming={streaming ? 'true' : 'false'}
    >
      <form
        className="composer-dock kavora-composer-inner"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <label className="sr-only" htmlFor="composer-message">
          Message Kavora
        </label>
        <div className="composer-input-grow">
          <div className="composer-input-mirror" aria-hidden="true">
            {draft + '\n'}
          </div>
          {isDraftEmpty && leavingIndex !== null && leavingIndex !== promptIndex && (
            <span
              key={`out-${leavingIndex}`}
              className="kavora-placeholder-fade is-leaving"
              aria-hidden="true"
              onAnimationEnd={() => setLeavingIndex(null)}
            >
              {DYNAMIC_PROMPTS[leavingIndex]}
            </span>
          )}
          {isDraftEmpty && (
            <span
              key={`in-${promptIndex}`}
              className="kavora-placeholder-fade"
              aria-hidden="true"
            >
              {DYNAMIC_PROMPTS[promptIndex]}
            </span>
          )}
          <Textarea
            ref={textarea}
            id="composer-message"
            className="composer-input"
            placeholder={DYNAMIC_PROMPTS[promptIndex]}
            maxLength={10000}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (!streaming) send();
              }
            }}
          />
        </div>
        {context && (
          <div className="context-chip">
            <Paperclip />
            {context.name}
            <Button className="icon" aria-label="Remove context" onClick={() => setContext(null)}>
              <X />
            </Button>
          </div>
        )}
        <div className="composer-toolbar">
          <div className="composer-options">
            <Button
              className="composer-pill thinking-toggle"
              aria-label="Extended Thinking"
              aria-pressed={extended}
              onClick={() => onExtendedChange(!extended)}
            >
              <Sparkles />
              <span>Extended Thinking</span>
            </Button>
            {onWebSearchChange && (
              <>
                <Tooltip label="Search the web for current information before answering">
                  <Button
                    className="composer-pill web-search-toggle"
                    aria-label="Web Search"
                    aria-pressed={webSearch}
                    aria-describedby={WEB_SEARCH_HINT_ID}
                    disabled={streaming}
                    onClick={() => onWebSearchChange(!webSearch)}
                  >
                    <Search className="web-search-icon" aria-hidden="true" />
                    <span className="web-search-label">Web Search</span>
                    <span className="web-search-state" aria-hidden="true" />
                  </Button>
                </Tooltip>
                <span id={WEB_SEARCH_HINT_ID} className="sr-only">
                  {webSearch
                    ? 'Web search is on. Your next message will retrieve current web sources and cite them.'
                    : 'Web search is off. Turn it on to retrieve current web sources for your next message.'}
                </span>
              </>
            )}
            <Tooltip label="Attach a text file · stays on this device">
              <Button
                className="icon"
                aria-label="Attach context"
                onClick={() => fileInput.current?.click()}
              >
                <Paperclip />
              </Button>
            </Tooltip>
            <Input
              ref={fileInput}
              className="sr-only"
              tabIndex={-1}
              type="file"
              aria-label="Context file"
              accept=".txt,.md,.json,.csv,.ts,.tsx,.js,.py"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;
                if (file.size > 10000) {
                  toast.error('Choose a text file smaller than 10 KB.');
                  return;
                }
                try {
                  setContext({ name: file.name, text: await file.text() });
                } catch {
                  toast.error('Could not read this file. Try a plain text file.');
                }
              }}
            />
          </div>
          <div className="composer-send">
            {streaming ? (
              <Button className="send-button" aria-label="Stop response" onClick={onStop}>
                <Square />
              </Button>
            ) : (
              <Button
                type="submit"
                className="send-button"
                aria-label="Send message"
                disabled={!draft.trim() && !context}
              >
                <ArrowUp />
              </Button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}

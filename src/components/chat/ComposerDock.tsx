'use client';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUp, Paperclip, Search, Sparkles, Square, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button, Input, Tooltip } from '@/components/ui';
import { Textarea } from '@/components/ui/textarea';
import { VoiceButton } from '@/features/voice/VoiceButton';
import type { LiveTranscript } from '@/features/voice/live-protocol';

const DYNAMIC_PROMPTS = [
  'Ask Kavora anything...',
  'Design a zero-downtime database migration...',
  'Audit my TypeScript code for hidden race conditions...',
  'Explain transformer attention math in plain English...',
  'Draft a high-converting product launch strategy...',
] as const;

const PROMPT_CYCLE_INTERVAL = 3200;
const MAX_DRAFT_LENGTH = 10000;
const MAX_MIRROR_LENGTH = 2000;
const MAX_CONTEXT_FILE_BYTES = 10000;
const MAX_TOTAL_SEND_LENGTH = 20000;
const WEB_SEARCH_HINT_ID = 'composer-web-search-hint';

const ComposerPlaceholder = memo(function ComposerPlaceholder({ visible }: { visible: boolean }) {
  const [promptIndex, setPromptIndex] = useState(0);
  const [leavingIndex, setLeavingIndex] = useState<number | null>(null);
  const promptRef = useRef(0);

  useEffect(() => {
    if (!visible) return;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const previous = promptRef.current;
      const next = (previous + 1) % DYNAMIC_PROMPTS.length;
      promptRef.current = next;
      setLeavingIndex(previous);
      setPromptIndex(next);
    }, PROMPT_CYCLE_INTERVAL);
    return () => window.clearInterval(timer);
  }, [visible]);

  if (!visible) return null;

  return (
    <>
      {leavingIndex !== null && leavingIndex !== promptIndex && (
        <span
          key={`out-${leavingIndex}`}
          className="kavora-placeholder-fade is-leaving"
          aria-hidden="true"
          onAnimationEnd={() => setLeavingIndex(null)}
        >
          {DYNAMIC_PROMPTS[leavingIndex]}
        </span>
      )}
      <span key={`in-${promptIndex}`} className="kavora-placeholder-fade" aria-hidden="true">
        {DYNAMIC_PROMPTS[promptIndex]}
      </span>
    </>
  );
});

const ComposerContextChip = memo(function ComposerContextChip({
  name,
  onRemove,
}: {
  name: string;
  onRemove: () => void;
}) {
  return (
    <div className="context-chip">
      <Paperclip aria-hidden="true" />
      <span className="truncate">{name}</span>
      <Button className="icon" aria-label="Remove context" onClick={onRemove}>
        <X />
      </Button>
    </div>
  );
});

const ComposerToolbar = memo(function ComposerToolbar({
  streaming,
  extended,
  webSearch,
  canWebSearch,
  canSend,
  onToggleExtended,
  onToggleWebSearch,
  onAttachClick,
  onStop,
  onVoiceTranscript,
}: {
  streaming: boolean;
  extended: boolean;
  webSearch: boolean;
  canWebSearch: boolean;
  canSend: boolean;
  onToggleExtended: () => void;
  onToggleWebSearch: () => void;
  onAttachClick: () => void;
  onStop: () => void;
  onVoiceTranscript: (transcript: LiveTranscript) => void;
}) {
  return (
    <div className="composer-toolbar">
      <div className="composer-options">
        <Button
          className="composer-pill thinking-toggle"
          aria-label="Extended Thinking"
          aria-pressed={extended}
          onClick={onToggleExtended}
        >
          <Sparkles aria-hidden="true" />
          <span>Extended Thinking</span>
        </Button>
        {canWebSearch && (
          <>
            <Tooltip label="Search the web for current information before answering">
              <Button
                className="composer-pill web-search-toggle"
                aria-label="Web Search"
                aria-pressed={webSearch}
                aria-describedby={WEB_SEARCH_HINT_ID}
                disabled={streaming}
                onClick={onToggleWebSearch}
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
        <VoiceButton onFinalTranscript={onVoiceTranscript} disabled={streaming} />
        <Tooltip label="Attach a text file · stays on this device">
          <Button className="icon" aria-label="Attach context" onClick={onAttachClick}>
            <Paperclip />
          </Button>
        </Tooltip>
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
            disabled={!canSend}
          >
            <ArrowUp />
          </Button>
        )}
      </div>
    </div>
  );
});

export const ComposerDock = memo(function ComposerDock({
  streaming,
  onSend,
  onStop,
  initialDraft = '',
  extended,
  onExtendedChange,
  webSearch = false,
  onWebSearchChange,
  onVoiceTranscript,
}: {
  streaming: boolean;
  onSend: (text: string, extended: boolean, webSearch: boolean) => boolean;
  onStop: () => void;
  initialDraft?: string;
  extended: boolean;
  onExtendedChange: (extended: boolean) => void;
  webSearch?: boolean;
  onWebSearchChange?: (webSearch: boolean) => void;
  /**
   * Receives the final transcript of every finished voice turn. The workspace
   * shell can append it to the active thread; the dock always shows it locally
   * so a voice answer is never lost.
   */
  onVoiceTranscript?: (text: string) => void;
}) {
  const [draft, setDraft] = useState(initialDraft);
  const [context, setContext] = useState<{ name: string; text: string } | null>(null);
  const [voiceTranscript, setVoiceTranscript] = useState<string | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const isComposingRef = useRef(false);

  const draftRef = useRef(draft);
  const contextRef = useRef(context);
  const extendedRef = useRef(extended);
  const webSearchRef = useRef(webSearch);
  const streamingRef = useRef(streaming);
  const onSendRef = useRef(onSend);
  const onExtendedChangeRef = useRef(onExtendedChange);
  const onWebSearchChangeRef = useRef(onWebSearchChange);
  const onVoiceTranscriptRef = useRef(onVoiceTranscript);

  useEffect(() => {
    draftRef.current = draft;
    contextRef.current = context;
    extendedRef.current = extended;
    webSearchRef.current = webSearch;
    streamingRef.current = streaming;
    onSendRef.current = onSend;
    onExtendedChangeRef.current = onExtendedChange;
    onWebSearchChangeRef.current = onWebSearchChange;
    onVoiceTranscriptRef.current = onVoiceTranscript;
  });

  const isDraftEmpty = draft.length === 0;
  const canSend = draft.trim().length > 0 || context !== null;
  const mirrorText =
    draft.length > MAX_MIRROR_LENGTH
      ? `${draft.slice(0, MAX_MIRROR_LENGTH)}\n`
      : `${draft}\n`;

  const send = useCallback(() => {
    const activeContext = contextRef.current;
    const text = [
      draftRef.current.trim(),
      activeContext ? `Attached context (${activeContext.name}):\n${activeContext.text}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    if (text.length > MAX_TOTAL_SEND_LENGTH) {
      toast.error('Shorten the message or remove some context before sending.');
      return;
    }
    if (text && onSendRef.current(text, extendedRef.current, webSearchRef.current)) {
      setDraft('');
      setContext(null);
      textarea.current?.focus();
    }
  }, []);

  const handleToggleExtended = useCallback(() => {
    onExtendedChangeRef.current(!extendedRef.current);
  }, []);

  const handleToggleWebSearch = useCallback(() => {
    onWebSearchChangeRef.current?.(!webSearchRef.current);
  }, []);

  const handleAttachClick = useCallback(() => {
    fileInput.current?.click();
  }, []);

  const handleRemoveContext = useCallback(() => {
    setContext(null);
  }, []);

  // A finished voice turn surfaces its final transcript here, and to the host
  // workspace when it can append to the active thread.
  const handleVoiceTranscript = useCallback((transcript: LiveTranscript) => {
    const text = transcript.text.trim();
    if (!text) return;
    setVoiceTranscript(text);
    onVoiceTranscriptRef.current?.(text);
  }, []);

  return (
    <div
      className="composer-wrap kavora-composer-aura"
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
            {mirrorText}
          </div>
          <ComposerPlaceholder visible={isDraftEmpty} />
          <Textarea
            ref={textarea}
            id="composer-message"
            className="composer-input"
            placeholder={DYNAMIC_PROMPTS[0]}
            maxLength={MAX_DRAFT_LENGTH}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onCompositionStart={() => {
              isComposingRef.current = true;
            }}
            onCompositionEnd={() => {
              isComposingRef.current = false;
            }}
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                !isComposingRef.current &&
                e.keyCode !== 229
              ) {
                e.preventDefault();
                if (!streamingRef.current) send();
              }
            }}
          />
        </div>
        {context && <ComposerContextChip name={context.name} onRemove={handleRemoveContext} />}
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
            if (file.size > MAX_CONTEXT_FILE_BYTES) {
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
        <ComposerToolbar
          streaming={streaming}
          extended={extended}
          webSearch={webSearch}
          canWebSearch={Boolean(onWebSearchChange)}
          canSend={canSend}
          onToggleExtended={handleToggleExtended}
          onToggleWebSearch={handleToggleWebSearch}
          onAttachClick={handleAttachClick}
          onStop={onStop}
          onVoiceTranscript={handleVoiceTranscript}
        />
      </form>
      {voiceTranscript && (
        <p
          className="voice-transcript mx-3 mt-2 text-xs text-[var(--text-muted)]"
          role="log"
          aria-live="polite"
          data-voice="final-transcript"
        >
          {voiceTranscript}
        </p>
      )}
    </div>
  );
});

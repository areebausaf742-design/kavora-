'use client';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUp, Paperclip, Sparkles, Square, X } from 'lucide-react';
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

const PROMPT_CYCLE_INTERVAL = 3200;
const MAX_DRAFT_LENGTH = 10000;
const MAX_MIRROR_LENGTH = 2000;
const MAX_CONTEXT_FILE_BYTES = 10000;
const MAX_TOTAL_SEND_LENGTH = 20000;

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
  canSend,
  onToggleExtended,
  onAttachClick,
  onStop,
}: {
  streaming: boolean;
  extended: boolean;
  canSend: boolean;
  onToggleExtended: () => void;
  onAttachClick: () => void;
  onStop: () => void;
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
}: {
  streaming: boolean;
  onSend: (text: string, extended: boolean) => boolean;
  onStop: () => void;
  initialDraft?: string;
  extended: boolean;
  onExtendedChange: (extended: boolean) => void;
}) {
  const [draft, setDraft] = useState(initialDraft);
  const [context, setContext] = useState<{ name: string; text: string } | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const isComposingRef = useRef(false);

  const draftRef = useRef(draft);
  const contextRef = useRef(context);
  const extendedRef = useRef(extended);
  const streamingRef = useRef(streaming);
  const onSendRef = useRef(onSend);
  const onExtendedChangeRef = useRef(onExtendedChange);

  useEffect(() => {
    draftRef.current = draft;
    contextRef.current = context;
    extendedRef.current = extended;
    streamingRef.current = streaming;
    onSendRef.current = onSend;
    onExtendedChangeRef.current = onExtendedChange;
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
    if (text && onSendRef.current(text, extendedRef.current)) {
      setDraft('');
      setContext(null);
      textarea.current?.focus();
    }
  }, []);

  const handleToggleExtended = useCallback(() => {
    onExtendedChangeRef.current(!extendedRef.current);
  }, []);

  const handleAttachClick = useCallback(() => {
    fileInput.current?.click();
  }, []);

  const handleRemoveContext = useCallback(() => {
    setContext(null);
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
          canSend={canSend}
          onToggleExtended={handleToggleExtended}
          onAttachClick={handleAttachClick}
          onStop={onStop}
        />
      </form>
    </div>
  );
});

'use client';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Check,
  Compass,
  Globe,
  Image,
  Paperclip,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Square,
  X,
  Zap,
} from 'lucide-react';
import { toast } from 'sonner';
import { Input, Tooltip } from '@/components/ui';
import { Textarea } from '@/components/ui/textarea';
import { VoiceButton } from './VoiceButton';
import type { LiveTranscript } from '@/features/voice/live-protocol';
import {
  ComposerColorToolbar,
  enhancePrompt,
  getComposerGlow,
  isEnhanceablePrompt,
  type ComposerColorMode,
  type QuickVisualStarter,
} from './ComposerColorToolbar';

const MAX_DRAFT_LENGTH = 10000;
const MAX_MIRROR_LENGTH = 2000;
const MAX_CONTEXT_FILE_BYTES = 10000;
const MAX_TOTAL_SEND_LENGTH = 20000;
const WEB_SEARCH_HINT_ID = 'composer-web-search-hint';

const ComposerPlaceholder = memo(function ComposerPlaceholder({ visible }: { visible: boolean }) {
  if (!visible) return null;
  return (
    <span className="kavora-placeholder-fade" aria-hidden="true">
      Message Kavora
    </span>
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
      <button
        type="button"
        className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] hover:text-[var(--text)]"
        aria-label="Remove context"
        onClick={onRemove}
      >
        <X className="h-3 w-3" aria-hidden="true" focusable="false" />
      </button>
    </div>
  );
});

const ModeChipStrip = memo(function ModeChipStrip({
  extended,
  visual,
  fast,
  onDismissExtended,
  onDismissVisual,
  onDismissFast,
}: {
  extended: boolean;
  visual: boolean;
  fast: boolean;
  onDismissExtended: () => void;
  onDismissVisual: () => void;
  onDismissFast: () => void;
}) {
  const chips: { id: string; label: string; onDismiss: () => void }[] = [];
  if (extended) chips.push({ id: 'deep', label: 'Deep', onDismiss: onDismissExtended });
  if (visual) chips.push({ id: 'visual', label: 'Visual', onDismiss: onDismissVisual });
  if (fast) chips.push({ id: 'fast', label: 'Fast', onDismiss: onDismissFast });
  if (chips.length === 0) return null;

  return (
    <div
      role="group"
      aria-label="Active modes"
      data-testid="mode-chip-strip"
      className="flex flex-nowrap items-center gap-1 overflow-x-auto"
    >
      {chips.map((chip) => (
        <span
          key={chip.id}
          className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-[var(--hover)] px-2 text-xs text-[var(--text)]"
        >
          <span>{chip.label}</span>
          <button
            type="button"
            aria-label={`Dismiss ${chip.label} mode`}
            onClick={chip.onDismiss}
            className="flex h-4 w-4 items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text)]"
          >
            <X className="h-3 w-3" aria-hidden="true" focusable="false" />
          </button>
        </span>
      ))}
    </div>
  );
});

const CommandPopover = memo(function CommandPopover({
  extended,
  visual,
  fast,
  disabled,
  onAttach,
  onToggleExtended,
  onToggleVisual,
  onToggleFast,
}: {
  extended: boolean;
  visual: boolean;
  fast: boolean;
  disabled: boolean;
  onAttach: () => void;
  onToggleExtended: () => void;
  onToggleVisual: () => void;
  onToggleFast: () => void;
}) {
  const rows = [
    {
      id: 'attach',
      label: 'Attach file',
      icon: Paperclip,
      active: false,
      isToggle: false,
      onClick: onAttach,
      testId: 'popover-attach',
    },
    {
      id: 'deep',
      label: 'Deep Analysis',
      icon: Compass,
      active: extended,
      isToggle: true,
      onClick: onToggleExtended,
      testId: 'popover-deep',
    },
    {
      id: 'visual',
      label: 'Visual Explain',
      icon: Image,
      active: visual,
      isToggle: true,
      onClick: onToggleVisual,
      testId: 'popover-visual',
    },
    {
      id: 'fast',
      label: 'Fast Mode',
      icon: Zap,
      active: fast,
      isToggle: true,
      onClick: onToggleFast,
      testId: 'popover-fast',
    },
  ];

  return (
    <div
      role="menu"
      aria-label="Composer options"
      data-testid="command-popover"
      className="absolute bottom-full left-0 z-50 mb-2 w-72 rounded-xl border border-[var(--hairline)] bg-[var(--elevated)] p-1.5 shadow-lg"
    >
      {rows.map((row) => {
        const RowIcon = row.icon;
        return (
          <button
            key={row.id}
            type="button"
            role={row.isToggle ? 'menuitemcheckbox' : 'menuitem'}
            aria-checked={row.isToggle ? row.active : undefined}
            data-testid={row.testId}
            disabled={disabled}
            onClick={row.onClick}
            className="flex h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-sm text-[var(--text)] hover:bg-[var(--hover)] disabled:opacity-50"
          >
            <RowIcon
              className="h-4 w-4 shrink-0 text-[var(--text-muted)]"
              aria-hidden="true"
              focusable="false"
            />
            <span className="flex-1">{row.label}</span>
            {row.isToggle && row.active && (
              <Check className="h-4 w-4 shrink-0" aria-hidden="true" focusable="false" />
            )}
          </button>
        );
      })}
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
  const [visualMode, setVisualMode] = useState(false);
  const [fastMode, setFastMode] = useState(false);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [enhancedState, setEnhancedState] = useState<{
    original: string;
    enhanced: string;
  } | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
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
  const visualModeRef = useRef(visualMode);
  const fastModeRef = useRef(fastMode);
  const enhancedStateRef = useRef(enhancedState);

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
    visualModeRef.current = visualMode;
    fastModeRef.current = fastMode;
    enhancedStateRef.current = enhancedState;
  });

  useEffect(() => {
    if (!popoverOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setPopoverOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPopoverOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [popoverOpen]);

  const isDraftEmpty = draft.length === 0;
  const canSend = draft.trim().length > 0 || context !== null;
  const canWebSearch = Boolean(onWebSearchChange);
  const mirrorText =
    draft.length > MAX_MIRROR_LENGTH
      ? `${draft.slice(0, MAX_MIRROR_LENGTH)}\n`
      : `${draft}\n`;

  // Single-select mode derived from the independent flags for the glow
  // contract. Priority: visual > web > deep > fast > chat.
  const mode: ComposerColorMode = visualMode
    ? 'visual'
    : webSearch
      ? 'web'
      : extended
        ? 'deep'
        : fastMode
          ? 'fast'
          : 'chat';
  const isEnhanced = enhancedState !== null && draft === enhancedState.enhanced;
  const showEnhance = isEnhanced || (draft.trim().length >= 8 && isEnhanceablePrompt(draft));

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
      setEnhancedState(null);
      textarea.current?.focus();
    }
  }, []);

  const handleToggleExtended = useCallback(() => {
    onExtendedChangeRef.current(!extendedRef.current);
  }, []);

  const handleToggleWebSearch = useCallback(() => {
    onWebSearchChangeRef.current?.(!webSearchRef.current);
  }, []);

  const handleToggleVisual = useCallback(() => {
    const next = !visualModeRef.current;
    setVisualMode(next);
    if (next) setFastMode(false);
  }, []);

  const handleToggleFast = useCallback(() => {
    const next = !fastModeRef.current;
    setFastMode(next);
    if (next) setVisualMode(false);
  }, []);

  const handleDismissExtended = useCallback(() => {
    onExtendedChangeRef.current(false);
  }, []);

  const handleDismissVisual = useCallback(() => {
    setVisualMode(false);
  }, []);

  const handleDismissFast = useCallback(() => {
    setFastMode(false);
  }, []);

  const handleEnhance = useCallback(() => {
    const current = draftRef.current;
    if (!current.trim()) return;
    const enhanced = enhancePrompt(current);
    if (enhanced === current) return;
    setEnhancedState({ original: current, enhanced });
    setDraft(enhanced);
    textarea.current?.focus();
  }, []);

  const handleUndoEnhance = useCallback(() => {
    const previous = enhancedStateRef.current;
    if (previous) {
      setDraft(previous.original);
      setEnhancedState(null);
    }
    textarea.current?.focus();
  }, []);

  const handleSelectStarter = useCallback((starter: QuickVisualStarter) => {
    if (starter.mode === 'visual') {
      setVisualMode(true);
      setFastMode(false);
    } else if (starter.mode === 'fast') {
      setFastMode(true);
      setVisualMode(false);
    } else if (starter.mode === 'deep') {
      onExtendedChangeRef.current(true);
    } else if (starter.mode === 'web') {
      onWebSearchChangeRef.current?.(true);
    }
    setEnhancedState(null);
    setDraft(starter.prompt);
    textarea.current?.focus();
  }, []);

  const handleAttachClick = useCallback(() => {
    setPopoverOpen(false);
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
      ref={wrapRef}
      className="composer-wrap kavora-composer-aura"
      data-typing={isDraftEmpty ? 'false' : 'true'}
      data-streaming={streaming ? 'true' : 'false'}
      data-composer-mode={mode}
    >
      <form
        className="composer-dock kavora-composer-inner flex flex-col gap-2 rounded-3xl p-3"
        data-composer-mode={mode}
        style={getComposerGlow(mode)}
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <label className="sr-only" htmlFor="composer-message">
          Message Kavora
        </label>
        <ModeChipStrip
          extended={extended}
          visual={visualMode}
          fast={fastMode}
          onDismissExtended={handleDismissExtended}
          onDismissVisual={handleDismissVisual}
          onDismissFast={handleDismissFast}
        />
        <div className="composer-input-grow">
          <div className="composer-input-mirror" aria-hidden="true">
            {mirrorText}
          </div>
          <ComposerPlaceholder visible={isDraftEmpty} />
          <Textarea
            ref={textarea}
            id="composer-message"
            className="composer-input text-base leading-6 min-h-7 md:text-base"
            placeholder="Message Kavora"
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
        <div className="flex h-9 items-center justify-between" data-testid="composer-rail">
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="More options"
              title="More options"
              aria-expanded={popoverOpen}
              aria-haspopup="menu"
              data-testid="command-menu-trigger"
              disabled={streaming}
              onClick={() => setPopoverOpen((open) => !open)}
              className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--hover)] hover:text-[var(--text)] disabled:opacity-50"
            >
              <Plus className="h-4 w-4" aria-hidden="true" focusable="false" />
            </button>
            {canWebSearch && (
              <>
                <Tooltip label="Search the web">
                  <button
                    type="button"
                    aria-label="Web Search"
                    title="Search the web"
                    aria-pressed={webSearch}
                    aria-describedby={WEB_SEARCH_HINT_ID}
                    data-testid="web-search-toggle"
                    disabled={streaming}
                    onClick={handleToggleWebSearch}
                    className={
                      webSearch
                        ? 'relative flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--hover)] text-[var(--text)] disabled:opacity-50'
                        : 'relative flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--hover)] hover:text-[var(--text)] disabled:opacity-50'
                    }
                  >
                    <Globe className="h-4 w-4" aria-hidden="true" focusable="false" />
                    {webSearch && (
                      <span
                        aria-hidden="true"
                        className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-[var(--text)]"
                      />
                    )}
                  </button>
                </Tooltip>
                <span id={WEB_SEARCH_HINT_ID} className="sr-only">
                  {webSearch
                    ? 'Web search is on. Your next message will retrieve current web sources and cite them.'
                    : 'Web search is off. Turn it on to retrieve current web sources for your next message.'}
                </span>
              </>
            )}
          </div>
          <div className="flex items-center gap-1">
            {showEnhance &&
              (isEnhanced ? (
                <button
                  type="button"
                  data-testid="undo-enhance-button"
                  disabled={streaming}
                  title="Restore your original draft"
                  onClick={handleUndoEnhance}
                  className="flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-[var(--text-muted)] hover:bg-[var(--hover)] hover:text-[var(--text)] disabled:opacity-50"
                >
                  <RotateCcw className="h-4 w-4" aria-hidden="true" focusable="false" />
                  <span>Undo</span>
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="enhance-prompt-button"
                  disabled={streaming}
                  title="Upgrade your draft into a rich, structured prompt"
                  onClick={handleEnhance}
                  className="flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-[var(--text-muted)] hover:bg-[var(--hover)] hover:text-[var(--text)] disabled:opacity-50"
                >
                  <SlidersHorizontal className="h-4 w-4" aria-hidden="true" focusable="false" />
                  <span>Enhance</span>
                </button>
              ))}
            <VoiceButton onFinalTranscript={handleVoiceTranscript} disabled={streaming} />
            {streaming ? (
              <button
                type="button"
                aria-label="Stop response"
                data-testid="stop-button"
                onClick={onStop}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--text)] text-[var(--bg)]"
              >
                <Square className="h-4 w-4" aria-hidden="true" focusable="false" />
              </button>
            ) : (
              <button
                type="submit"
                aria-label="Send message"
                data-testid="send-button"
                disabled={!canSend}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--text)] text-[var(--bg)] disabled:opacity-50"
              >
                <ArrowUp className="h-4 w-4" aria-hidden="true" focusable="false" />
              </button>
            )}
          </div>
        </div>
      </form>
      {popoverOpen && (
        <CommandPopover
          extended={extended}
          visual={visualMode}
          fast={fastMode}
          disabled={streaming}
          onAttach={handleAttachClick}
          onToggleExtended={handleToggleExtended}
          onToggleVisual={handleToggleVisual}
          onToggleFast={handleToggleFast}
        />
      )}
      <ComposerColorToolbar
        mode={mode}
        draft={draft}
        onSelectStarter={handleSelectStarter}
        disabled={streaming}
      />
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

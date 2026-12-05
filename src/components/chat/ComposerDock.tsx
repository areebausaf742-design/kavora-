'use client';
import '@/styles/composer.css';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Check,
  ChevronDown,
  Globe,
  Lightbulb,
  Microscope,
  Paperclip,
  Plus,
  Square,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { DropdownMenu, Input, MenuItem } from '@/components/ui';
import { Textarea } from '@/components/ui/textarea';
import { models } from '@/lib/mock-threads';
import { VoiceButton } from './VoiceButton';
import { DictationButton } from './DictationButton';
import { DictationBar } from './DictationBar';
import type { LiveTranscript } from '@/features/voice/live-protocol';
import type { ComposerColorMode } from './ComposerColorToolbar';
import { useDictation } from '@/features/voice/dictation/use-dictation';
import {
  DICTATION_LANGUAGE_OPTIONS,
  LOW_CONFIDENCE_THRESHOLD,
  resolveDictationLanguage,
} from '@/features/voice/dictation/dictation-settings';
import { useShortcuts } from '@/hooks/use-shortcuts';

const DICTATION_ERROR_MESSAGES: Record<string, string> = {
  permission:
    'Microphone permission denied. Allow mic access in your browser settings, then try again.',
  microphone: 'No microphone detected. Connect a mic and try again.',
  network: 'Dictation service unreachable. Check your connection and try again.',
  'silent-session': 'Dictation went quiet. Press the mic button to restart the session.',
  'start-failed': 'Could not start dictation. Try again.',
  unsupported: 'Voice dictation is not supported in this browser.',
};

const MAX_DRAFT_LENGTH = 10000;
const MAX_CONTEXT_FILE_BYTES = 10000;
const MAX_TOTAL_SEND_LENGTH = 20000;
const DESKTOP_TEXTAREA_MAX_HEIGHT = 192;
const MOBILE_TEXTAREA_MAX_HEIGHT = 120;
const MOBILE_BREAKPOINT = 768;
const SUPPORTED_EXTENSIONS = new Set(['.txt', '.md', '.json', '.csv', '.ts', '.tsx', '.js', '.py']);
const VOICE_ENABLED = process.env.NEXT_PUBLIC_KAVORA_VOICE === 'on';
const WEB_SEARCH_HINT_ID = 'composer-web-search-hint';
const DEEP_RESEARCH_HINT_ID = 'composer-deep-research-hint';

type AttachmentState =
  | { status: 'reading'; name: string; progress: number }
  | { status: 'ready'; name: string; text: string }
  | { status: 'error'; name?: string; message: string }
  | null;

function isMobileInputContext(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (document.documentElement.dataset.mobileViewport === 'true') return true;
  const coarse =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  return coarse && window.innerWidth < MOBILE_BREAKPOINT;
}

function hasSupportedExtension(fileName: string): boolean {
  const dotIndex = fileName.lastIndexOf('.');
  if (dotIndex === -1) return false;
  return SUPPORTED_EXTENSIONS.has(fileName.slice(dotIndex).toLowerCase());
}

const ComposerContextChip = memo(function ComposerContextChip({
  name,
  onRemove,
}: {
  name: string;
  onRemove: () => void;
}) {
  return (
    <div className="context-chip kv-composer-context-chip">
      <Paperclip aria-hidden="true" focusable="false" />
      <span className="truncate">{name}</span>
      <button
        type="button"
        className="kv-composer-context-remove"
        aria-label="Remove context"
        onClick={onRemove}
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" focusable="false" />
      </button>
    </div>
  );
});

const CommandMenu = memo(function CommandMenu({
  extended,
  webSearch,
  deepResearch,
  disabled,
  onAttach,
  onToggleExtended,
  onToggleWebSearch,
  onToggleDeepResearch,
}: {
  extended: boolean;
  webSearch: boolean;
  deepResearch: boolean;
  disabled: boolean;
  onAttach: () => void;
  onToggleExtended: () => void;
  onToggleWebSearch: () => void;
  onToggleDeepResearch: () => void;
}) {
  return (
    <div
      role="menu"
      aria-label="Composer options"
      data-testid="command-popover"
      className="kv-composer-menu"
    >
      <button
        type="button"
        role="menuitem"
        data-testid="popover-attach"
        disabled={disabled}
        onClick={onAttach}
        className="kv-composer-menu-item"
      >
        <Paperclip
          className="h-4 w-4 shrink-0 text-[var(--text-muted)]"
          aria-hidden="true"
          focusable="false"
        />
        <span>Attach file</span>
      </button>
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={webSearch}
        data-testid="popover-web-search"
        disabled={disabled}
        onClick={onToggleWebSearch}
        className="kv-composer-menu-item kv-composer-overflow-tool"
      >
        <Globe
          className="h-4 w-4 shrink-0 text-[var(--text-muted)]"
          aria-hidden="true"
          focusable="false"
        />
        <span>Web Search</span>
        {webSearch && (
          <Check className="kv-composer-menu-check h-4 w-4" aria-hidden="true" focusable="false" />
        )}
      </button>
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={deepResearch}
        data-testid="popover-deep-research"
        disabled={disabled}
        onClick={onToggleDeepResearch}
        className="kv-composer-menu-item kv-composer-overflow-tool"
      >
        <Microscope
          className="h-4 w-4 shrink-0 text-[var(--text-muted)]"
          aria-hidden="true"
          focusable="false"
        />
        <span>Deep Research</span>
        {deepResearch && (
          <Check className="kv-composer-menu-check h-4 w-4" aria-hidden="true" focusable="false" />
        )}
      </button>
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={extended}
        data-testid="popover-think"
        disabled={disabled}
        onClick={onToggleExtended}
        className="kv-composer-menu-item"
      >
        <Lightbulb
          className="h-4 w-4 shrink-0 text-[var(--text-muted)]"
          aria-hidden="true"
          focusable="false"
        />
        <span>Think longer</span>
        {extended && (
          <Check className="kv-composer-menu-check h-4 w-4" aria-hidden="true" focusable="false" />
        )}
      </button>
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
  deepResearch = false,
  onDeepResearchChange,
  modelId = 'kavora',
  onSelectModel,
  onVoiceTranscript,
  onDraftChange,
}: {
  streaming: boolean;
  onSend: (text: string, extended: boolean, webSearch: boolean, deepResearch: boolean) => boolean;
  onStop: () => void;
  initialDraft?: string;
  extended: boolean;
  onExtendedChange: (extended: boolean) => void;
  webSearch?: boolean;
  onWebSearchChange?: (webSearch: boolean) => void;
  /** Multi-Hop Deep Research mode — mutually exclusive with Web Search. */
  deepResearch?: boolean;
  onDeepResearchChange?: (deepResearch: boolean) => void;
  modelId?: string;
  onSelectModel?: (id: string) => void;
  /**
   * Receives the final transcript of every finished voice turn. The workspace
   * shell can append it to the active thread.
   */
  onVoiceTranscript?: (text: string) => void;
  /**
   * Observes every draft change (keystrokes and the reset after send) so the
   * workspace shell can run speculative pre-execution while the user types.
   * Purely observational: it never alters the draft or the send flow.
   */
  onDraftChange?: (draft: string) => void;
}) {
  const [draft, setDraft] = useState(initialDraft);
  const [attachment, setAttachment] = useState<AttachmentState>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const moreTriggerRef = useRef<HTMLButtonElement>(null);
  const isComposingRef = useRef(false);

  const draftRef = useRef(draft);
  const attachmentRef = useRef(attachment);
  const extendedRef = useRef(extended);
  const webSearchRef = useRef(webSearch);
  const deepResearchRef = useRef(deepResearch);
  const streamingRef = useRef(streaming);
  const onSendRef = useRef(onSend);
  const onExtendedChangeRef = useRef(onExtendedChange);
  const onWebSearchChangeRef = useRef(onWebSearchChange);
  const onDeepResearchChangeRef = useRef(onDeepResearchChange);
  const onSelectModelRef = useRef(onSelectModel);
  const onVoiceTranscriptRef = useRef(onVoiceTranscript);
  const onDraftChangeRef = useRef(onDraftChange);

  useEffect(() => {
    draftRef.current = draft;
    attachmentRef.current = attachment;
    extendedRef.current = extended;
    webSearchRef.current = webSearch;
    deepResearchRef.current = deepResearch;
    streamingRef.current = streaming;
    onSendRef.current = onSend;
    onExtendedChangeRef.current = onExtendedChange;
    onWebSearchChangeRef.current = onWebSearchChange;
    onDeepResearchChangeRef.current = onDeepResearchChange;
    onSelectModelRef.current = onSelectModel;
    onVoiceTranscriptRef.current = onVoiceTranscript;
    onDraftChangeRef.current = onDraftChange;
  });

  // Browsers without field-sizing: content grow the textarea from scrollHeight.
  const syncTextareaHeight = useCallback(() => {
    const el = textarea.current;
    if (!el) return;
    if (typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content')) return;
    const maxHeight =
      typeof window !== 'undefined' && window.innerWidth < MOBILE_BREAKPOINT
        ? MOBILE_TEXTAREA_MAX_HEIGHT
        : DESKTOP_TEXTAREA_MAX_HEIGHT;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
  }, []);

  useEffect(() => {
    syncTextareaHeight();
  }, [draft, syncTextareaHeight]);

  const closeMenu = useCallback((returnFocus = false) => {
    setMenuOpen(false);
    if (returnFocus) {
      requestAnimationFrame(() => moreTriggerRef.current?.focus());
    }
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeMenu(true);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen, closeMenu]);

  /* ---------------------------- dictation session --------------------------- */
  // One session for the whole composer: the button, the live bar, and the
  // draft all read from this single useDictation instance.
  const draftBufferRef = useRef(draft);
  useEffect(() => {
    draftBufferRef.current = draft;
  }, [draft]);

  const mutateDictationDraft = useCallback((updater: (current: string) => string) => {
    const next = updater(draftBufferRef.current).slice(0, MAX_DRAFT_LENGTH);
    draftBufferRef.current = next;
    setDraft(next);
    onDraftChangeRef.current?.(next);
  }, []);

  const dictation = useDictation({
    mutateDraft: mutateDictationDraft,
    readDraft: () => draftBufferRef.current,
    onCommit: () => {
      // Commits already mutated the draft; nothing else to do per segment.
    },
  });

  const dictationLanguageLabel = (() => {
    if (typeof navigator === 'undefined') return 'English';
    const languages =
      Array.isArray(navigator.languages) && navigator.languages.length > 0
        ? navigator.languages
        : navigator.language
          ? [navigator.language]
          : [];
    const resolved = resolveDictationLanguage(dictation.preferences, languages);
    return (
      DICTATION_LANGUAGE_OPTIONS.find((option) => option.value === resolved)?.label ?? resolved
    );
  })();

  const dictationLowConfidence =
    dictation.preferences.confidenceAlerts &&
    dictation.minConfidence !== null &&
    dictation.minConfidence < LOW_CONFIDENCE_THRESHOLD;

  // Surface recognition failures once per occurrence.
  const lastDictationErrorRef = useRef<string | null>(null);
  useEffect(() => {
    const code = dictation.errorCode;
    if (code && code !== lastDictationErrorRef.current) {
      lastDictationErrorRef.current = code;
      toast.error(DICTATION_ERROR_MESSAGES[code] ?? 'Voice dictation failed.');
    }
    if (!code) lastDictationErrorRef.current = null;
  }, [dictation.errorCode]);

  // Mod+Shift+M toggles dictation from anywhere, including inside the field.
  useShortcuts(
    {
      dictation: () => {
        if (streamingRef.current) return;
        dictation.toggle();
      },
    },
    { enabled: dictation.supported },
  );

  const readyAttachment = attachment?.status === 'ready' ? attachment : null;
  const isReadingAttachment = attachment?.status === 'reading';
  const canSend =
    !isReadingAttachment && (draft.trim().length > 0 || readyAttachment !== null);

  // Mode priority: deep research > web > think > chat. The shell enforces
  // mutual exclusivity between web and deep research.
  const mode: ComposerColorMode = deepResearch
    ? 'research'
    : webSearch
      ? 'web'
      : extended
        ? 'deep'
        : 'chat';

  const updateDraft = useCallback((next: string) => {
    setDraft(next);
    onDraftChangeRef.current?.(next);
  }, []);

  const send = useCallback(() => {
    if (attachmentRef.current?.status === 'reading') return;
    const activeContext = attachmentRef.current?.status === 'ready' ? attachmentRef.current : null;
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
    if (
      text &&
      onSendRef.current(text, extendedRef.current, webSearchRef.current, deepResearchRef.current)
    ) {
      updateDraft('');
      setAttachment(null);
      if (!isMobileInputContext()) {
        textarea.current?.focus();
      }
    }
  }, [updateDraft]);

  const handleToggleExtended = useCallback(() => {
    onExtendedChangeRef.current(!extendedRef.current);
  }, []);

  const handleToggleWebSearch = useCallback(() => {
    const next = !webSearchRef.current;
    onWebSearchChangeRef.current?.(next);
    if (next && deepResearchRef.current) onDeepResearchChangeRef.current?.(false);
  }, []);

  const handleToggleDeepResearch = useCallback(() => {
    const next = !deepResearchRef.current;
    onDeepResearchChangeRef.current?.(next);
    if (next && webSearchRef.current) onWebSearchChangeRef.current?.(false);
  }, []);

  const handleAttachClick = useCallback(() => {
    setMenuOpen(false);
    fileInput.current?.click();
  }, []);

  const handleRemoveContext = useCallback(() => {
    setAttachment(null);
    requestAnimationFrame(() => textarea.current?.focus());
  }, []);

  const handleSelectModel = useCallback((id: string) => {
    onSelectModelRef.current?.(id);
  }, []);

  // A finished voice turn surfaces its final transcript to the host workspace.
  const handleVoiceTranscript = useCallback((transcript: LiveTranscript) => {
    const text = transcript.text.trim();
    if (!text) return;
    onVoiceTranscriptRef.current?.(text);
  }, []);

  const activeModelName = models.find((m) => m.id === modelId)?.name ?? 'Kavora';

  return (
    <div ref={wrapRef} className="kv-composer-root">
      {dictation.status === 'listening' && (
        <DictationBar
          interim={dictation.interim}
          level={dictation.level}
          lowConfidence={dictationLowConfidence}
          languageLabel={dictationLanguageLabel}
          onStop={dictation.stop}
        />
      )}
      <form
        className="kv-composer-box"
        data-composer-mode={mode}
        data-streaming={streaming ? 'true' : 'false'}
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <label className="sr-only" htmlFor="composer-message">
          Message Kavora
        </label>
        <Textarea
          ref={textarea}
          id="composer-message"
          className="kv-composer-input border-0 bg-transparent p-0 min-h-12 resize-none rounded-none outline-none text-base leading-6 placeholder:text-[var(--text-faint)] focus-visible:border-transparent md:text-base"
          placeholder="Message Kavora…"
          maxLength={MAX_DRAFT_LENGTH}
          value={draft}
          onChange={(e) => updateDraft(e.target.value)}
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
              if (isMobileInputContext()) {
                return;
              }
              e.preventDefault();
              if (!streamingRef.current) send();
            }
          }}
        />
        {attachment && (
          <div className="kv-composer-attachments">
            {attachment.status === 'reading' && (
              <div
                className="kv-composer-progress-chip"
                role="status"
                aria-live="polite"
                data-testid="attachment-progress"
              >
                <span className="truncate">Reading {attachment.name}…</span>
                <div className="kv-composer-progress-track" aria-hidden="true">
                  <div
                    className="kv-composer-progress-fill"
                    style={{ width: `${attachment.progress}%` }}
                  />
                </div>
                <span className="tabular-nums">{attachment.progress}%</span>
              </div>
            )}
            {attachment.status === 'ready' && (
              <ComposerContextChip name={attachment.name} onRemove={handleRemoveContext} />
            )}
            {attachment.status === 'error' && (
              <div
                className="kv-composer-error-banner"
                role="alert"
                data-testid="attachment-error"
              >
                <span>{attachment.message}</span>
                <span className="kv-composer-error-actions">
                  <button
                    type="button"
                    className="kv-composer-error-btn"
                    onClick={() => fileInput.current?.click()}
                  >
                    Try another file
                  </button>
                  <button
                    type="button"
                    className="kv-composer-error-btn"
                    onClick={handleRemoveContext}
                  >
                    Dismiss
                  </button>
                </span>
              </div>
            )}
          </div>
        )}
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
            if (!hasSupportedExtension(file.name)) {
              setAttachment({
                status: 'error',
                name: file.name,
                message: 'Unsupported file type. Choose .txt, .md, .json, .csv, .ts, .tsx, .js, or .py.',
              });
              return;
            }
            if (file.size > MAX_CONTEXT_FILE_BYTES) {
              setAttachment({
                status: 'error',
                name: file.name,
                message: `${file.name} exceeds 10 KB. Choose a smaller text file.`,
              });
              return;
            }
            setAttachment({ status: 'reading', name: file.name, progress: 40 });
            try {
              const text = await file.text();
              setAttachment({ status: 'ready', name: file.name, text });
            } catch {
              setAttachment({
                status: 'error',
                name: file.name,
                message: `Could not read ${file.name}. Try another plain text file.`,
              });
            }
          }}
        />
        <div className="kv-composer-rail" data-testid="composer-rail">
          <div className="kv-composer-rail-group">
            <button
              type="button"
              aria-label="Attach file"
              title="Attach file"
              data-testid="attach-button"
              disabled={streaming}
              onClick={handleAttachClick}
              className="kv-composer-icon-btn"
            >
              <Paperclip strokeWidth={1.75} aria-hidden="true" focusable="false" />
            </button>
            <span className="kv-composer-more">
              <button
                ref={moreTriggerRef}
                type="button"
                aria-label="More options"
                title="More options"
                aria-expanded={menuOpen}
                aria-haspopup="menu"
                data-testid="command-menu-trigger"
                disabled={streaming}
                onClick={() => {
                  setMenuOpen((open) => !open);
                }}
                className="kv-composer-icon-btn"
              >
                <Plus strokeWidth={1.75} aria-hidden="true" focusable="false" />
              </button>
              {menuOpen && (
                <CommandMenu
                  extended={extended}
                  webSearch={webSearch}
                  deepResearch={deepResearch}
                  disabled={streaming}
                  onAttach={handleAttachClick}
                  onToggleExtended={() => {
                    handleToggleExtended();
                    closeMenu(true);
                  }}
                  onToggleWebSearch={() => {
                    handleToggleWebSearch();
                    closeMenu(true);
                  }}
                  onToggleDeepResearch={() => {
                    handleToggleDeepResearch();
                    closeMenu(true);
                  }}
                />
              )}
            </span>
            <button
              type="button"
              aria-label="Web Search"
              aria-pressed={webSearch}
              aria-describedby={WEB_SEARCH_HINT_ID}
              data-testid="web-search-toggle"
              disabled={streaming}
              onClick={handleToggleWebSearch}
              className="kv-composer-pill kv-composer-pill-web kv-composer-secondary-tool"
            >
              <Globe strokeWidth={1.75} aria-hidden="true" focusable="false" />
              <span className="kv-composer-pill-label">Search</span>
            </button>
            <span id={WEB_SEARCH_HINT_ID} className="sr-only">
              {webSearch
                ? 'Web search is on. Your next message will retrieve current web sources and cite them.'
                : 'Web search is off. Turn it on to retrieve current web sources for your next message.'}
            </span>
            <button
              type="button"
              aria-label="Deep Research"
              aria-pressed={deepResearch}
              aria-describedby={DEEP_RESEARCH_HINT_ID}
              data-testid="deep-research-toggle"
              disabled={streaming}
              onClick={handleToggleDeepResearch}
              className="kv-composer-pill kv-composer-pill-deep kv-composer-secondary-tool"
            >
              <Microscope strokeWidth={1.75} aria-hidden="true" focusable="false" />
              <span className="kv-composer-pill-label">Deep Research</span>
            </button>
            <span id={DEEP_RESEARCH_HINT_ID} className="sr-only">
              {deepResearch
                ? 'Deep Research is on. Your next message will run a multi-hop investigation with full-page reads, adversarial verification and claim-level citations.'
                : 'Deep Research is off. Turn it on for a thorough, source-checked investigation of your next message.'}
            </span>
            <button
              type="button"
              aria-label="Think"
              aria-pressed={extended}
              data-testid="think-toggle"
              disabled={streaming}
              onClick={handleToggleExtended}
              className="kv-composer-pill kv-composer-pill-think kv-composer-secondary-tool"
            >
              <Lightbulb strokeWidth={1.75} aria-hidden="true" focusable="false" />
              <span className="kv-composer-pill-label">Think</span>
            </button>
          </div>
          <div className="kv-composer-rail-group">
            <DictationButton
              disabled={streaming}
              listening={dictation.status === 'listening'}
              supported={dictation.supported}
              errorCode={dictation.errorCode}
              onToggle={dictation.toggle}
            />
            {VOICE_ENABLED && (
              <VoiceButton onFinalTranscript={handleVoiceTranscript} disabled={streaming} />
            )}
            <span className="kv-composer-model-wrap">
              <DropdownMenu
                trigger={
                  <button
                    type="button"
                    aria-label="Select model"
                    data-testid="composer-model-picker"
                    disabled={streaming}
                    className="kv-composer-model-btn"
                  >
                    <span className="kv-composer-model-name">{activeModelName}</span>
                    <ChevronDown
                      className="kv-composer-model-chevron"
                      strokeWidth={1.75}
                      aria-hidden="true"
                      focusable="false"
                    />
                  </button>
                }
              >
                {models.map((m) => (
                  <MenuItem key={m.id} onSelect={() => handleSelectModel(m.id)}>
                    <span className="kv-model-option">
                      <span className="kv-model-name">{m.name}</span>
                      <small>{m.description}</small>
                    </span>
                    {m.id === modelId && (
                      <Check
                        className="kv-model-check h-4 w-4 shrink-0"
                        aria-label="Selected"
                      />
                    )}
                  </MenuItem>
                ))}
              </DropdownMenu>
            </span>
            {streaming ? (
              <button
                type="button"
                aria-label="Stop response"
                data-testid="stop-button"
                onClick={onStop}
                className="kv-composer-send"
              >
                <Square
                  fill="currentColor"
                  aria-hidden="true"
                  focusable="false"
                />
              </button>
            ) : (
              <button
                type="submit"
                aria-label="Send message"
                data-testid="send-button"
                disabled={!canSend}
                className="kv-composer-send"
              >
                <ArrowUp strokeWidth={2.25} aria-hidden="true" focusable="false" />
              </button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
});

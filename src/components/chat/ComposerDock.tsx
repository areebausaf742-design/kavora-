'use client';
import '@/styles/composer.css';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Check,
  Globe,
  Lightbulb,
  Microscope,
  Paperclip,
  Plus,
  Square,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { Input } from '@/components/ui';
import { Textarea } from '@/components/ui/textarea';
import { VoiceButton } from './VoiceButton';
import type { LiveTranscript } from '@/features/voice/live-protocol';
import type { ComposerColorMode } from './ComposerColorToolbar';

import {
  MAX_COMBINED_IMAGE_BYTES,
  MAX_IMAGES_PER_MESSAGE,
  MAX_SINGLE_IMAGE_BYTES,
  normalizeImageMime,
  type WorkspaceAttachment,
} from '@/lib/ai/image-attachments';

const MAX_DRAFT_LENGTH = 10000;
const MAX_CONTEXT_FILE_BYTES = 10000;
const MAX_TOTAL_SEND_LENGTH = 20000;
const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp';
const TEXT_ACCEPT = '.txt,.md,.json,.csv,.ts,.tsx,.js,.py';
const TEXTAREA_MAX_HEIGHT_PX = 192;
const VOICE_ENABLED = process.env.NEXT_PUBLIC_KAVORA_VOICE === 'on';
const WEB_SEARCH_HINT_ID = 'composer-web-search-hint';
const DEEP_RESEARCH_HINT_ID = 'composer-deep-research-hint';

function newAttachmentId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ?? `att-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
}

async function fileToImageAttachment(file: File): Promise<WorkspaceAttachment> {
  const mime =
    normalizeImageMime(file.type) ?? normalizeImageMime(`image/${file.name.split('.').pop()}`);
  if (!mime) throw new Error('unsupported');
  const buffer = await file.arrayBuffer();
  if (buffer.byteLength > MAX_SINGLE_IMAGE_BYTES) throw new Error('too-large');
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  const data = btoa(binary);
  return {
    id: newAttachmentId(),
    name: file.name,
    kind: 'image',
    mime,
    data,
    previewUrl: `data:${mime};base64,${data}`,
  };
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

const CommandMenu = memo(function CommandMenu({
  extended,
  disabled,
  onAttach,
  onToggleExtended,
}: {
  extended: boolean;
  disabled: boolean;
  onAttach: () => void;
  onToggleExtended: () => void;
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
  onVoiceTranscript,
  onDraftChange,
}: {
  streaming: boolean;
  onSend: (
    text: string,
    extended: boolean,
    webSearch: boolean,
    deepResearch: boolean,
    attachments?: WorkspaceAttachment[],
  ) => boolean;
  onStop: () => void;
  initialDraft?: string;
  extended: boolean;
  onExtendedChange: (extended: boolean) => void;
  webSearch?: boolean;
  onWebSearchChange?: (webSearch: boolean) => void;
  /** Multi-Hop Deep Research mode — mutually exclusive with Web Search. */
  deepResearch?: boolean;
  onDeepResearchChange?: (deepResearch: boolean) => void;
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
  const [context, setContext] = useState<{ name: string; text: string } | null>(null);
  const [images, setImages] = useState<WorkspaceAttachment[]>([]);
  const [menuOpen, setMenuOpen] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const isComposingRef = useRef(false);

  const draftRef = useRef(draft);
  const contextRef = useRef(context);
  const imagesRef = useRef(images);
  const extendedRef = useRef(extended);
  const webSearchRef = useRef(webSearch);
  const deepResearchRef = useRef(deepResearch);
  const streamingRef = useRef(streaming);
  const onSendRef = useRef(onSend);
  const onExtendedChangeRef = useRef(onExtendedChange);
  const onWebSearchChangeRef = useRef(onWebSearchChange);
  const onDeepResearchChangeRef = useRef(onDeepResearchChange);
  const onVoiceTranscriptRef = useRef(onVoiceTranscript);
  const onDraftChangeRef = useRef(onDraftChange);

  useEffect(() => {
    draftRef.current = draft;
    contextRef.current = context;
    imagesRef.current = images;
    extendedRef.current = extended;
    webSearchRef.current = webSearch;
    deepResearchRef.current = deepResearch;
    streamingRef.current = streaming;
    onSendRef.current = onSend;
    onExtendedChangeRef.current = onExtendedChange;
    onWebSearchChangeRef.current = onWebSearchChange;
    onDeepResearchChangeRef.current = onDeepResearchChange;
    onVoiceTranscriptRef.current = onVoiceTranscript;
    onDraftChangeRef.current = onDraftChange;
  });

  // Browsers without field-sizing: content grow the textarea from scrollHeight.
  const syncTextareaHeight = useCallback(() => {
    const el = textarea.current;
    if (!el) return;
    if (typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content')) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, TEXTAREA_MAX_HEIGHT_PX)}px`;
  }, []);

  useEffect(() => {
    syncTextareaHeight();
  }, [draft, syncTextareaHeight]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const canSend = draft.trim().length > 0 || context !== null || images.length > 0;

  // Mode priority: deep research > web > think > chat. Only one of web/deep can be
  // active at a time (the shell enforces the pair), so the box takes the matching color.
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
    const activeContext = contextRef.current;
    const activeImages = imagesRef.current.filter((item) => item.kind === 'image' && item.data);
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
    if (!text && activeImages.length === 0) return;
    const payload = text || 'Please analyze the attached image.';
    const sent = activeImages.length
      ? onSendRef.current(
          payload,
          extendedRef.current,
          webSearchRef.current,
          deepResearchRef.current,
          activeImages,
        )
      : onSendRef.current(
          payload,
          extendedRef.current,
          webSearchRef.current,
          deepResearchRef.current,
        );
    if (sent) {
      updateDraft('');
      setContext(null);
      setImages([]);
      textarea.current?.focus();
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
    setContext(null);
  }, []);

  // A finished voice turn surfaces its final transcript to the host workspace.
  const handleVoiceTranscript = useCallback((transcript: LiveTranscript) => {
    const text = transcript.text.trim();
    if (!text) return;
    onVoiceTranscriptRef.current?.(text);
  }, []);

  return (
    <div ref={wrapRef} className="kv-composer-root">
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
          className="kv-composer-input border-0 bg-transparent p-0 min-h-12 max-h-48 resize-none rounded-none outline-none text-base leading-6 placeholder:text-[var(--text-faint)] focus-visible:border-transparent md:text-base"
          placeholder="Message Kavora"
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
              e.preventDefault();
              if (!streamingRef.current) send();
            }
          }}
        />
        {(context || images.length > 0) && (
          <div className="kv-composer-attachments">
            {images.map((image) =>
              image.kind === 'image' && image.previewUrl ? (
                <div key={image.id} className="kv-composer-image-chip">
                  <img src={image.previewUrl} alt={image.name} />
                  <button
                    type="button"
                    aria-label={`Remove ${image.name}`}
                    onClick={() =>
                      setImages((current) => current.filter((item) => item.id !== image.id))
                    }
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </div>
              ) : null,
            )}
            {context && <ComposerContextChip name={context.name} onRemove={handleRemoveContext} />}
          </div>
        )}
        <Input
          ref={fileInput}
          className="sr-only"
          tabIndex={-1}
          type="file"
          multiple
          aria-label="Context file"
          accept={`${TEXT_ACCEPT},${IMAGE_ACCEPT}`}
          onChange={async (e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = '';
            if (files.length === 0) return;
            for (const file of files) {
              const mime =
                normalizeImageMime(file.type) ||
                (/\.(png|jpe?g|webp)$/i.test(file.name)
                  ? normalizeImageMime(
                      `image/${file.name.toLowerCase().endsWith('.jpg') ? 'jpeg' : file.name.split('.').pop()}`,
                    )
                  : undefined);
              if (mime) {
                if (
                  imagesRef.current.filter((item) => item.kind === 'image').length >=
                  MAX_IMAGES_PER_MESSAGE
                ) {
                  toast.error(`Attach at most ${MAX_IMAGES_PER_MESSAGE} images.`);
                  continue;
                }
                if (file.size > MAX_SINGLE_IMAGE_BYTES) {
                  toast.error('Choose an image smaller than 4 MB.');
                  continue;
                }
                try {
                  const attachment = await fileToImageAttachment(file);
                  const nextBytes =
                    imagesRef.current
                      .filter(
                        (item): item is Extract<WorkspaceAttachment, { kind: 'image' }> =>
                          item.kind === 'image',
                      )
                      .reduce(
                        (sum, item) => sum + Math.floor(((item.data?.length ?? 0) * 3) / 4),
                        0,
                      ) +
                    Math.floor(
                      ((attachment.kind === 'image' ? (attachment.data?.length ?? 0) : 0) * 3) / 4,
                    );
                  if (nextBytes > MAX_COMBINED_IMAGE_BYTES) {
                    toast.error('Combined images exceed 4 MB.');
                    continue;
                  }
                  setImages((current) => [...current, attachment]);
                } catch {
                  toast.error('Could not read this image.');
                }
                continue;
              }
              if (file.size > MAX_CONTEXT_FILE_BYTES) {
                toast.error('Choose a text file smaller than 10 KB.');
                continue;
              }
              try {
                setContext({ name: file.name, text: await file.text() });
              } catch {
                toast.error(
                  'Could not read this file. Try a plain text file or PNG/JPEG/WebP image.',
                );
              }
            }
          }}
        />
        <div className="kv-composer-rail" data-testid="composer-rail">
          <div className="kv-composer-rail-group">
            <span className="kv-composer-more">
              <button
                type="button"
                aria-label="More options"
                title="More options"
                aria-expanded={menuOpen}
                aria-haspopup="menu"
                data-testid="command-menu-trigger"
                disabled={streaming}
                onClick={() => setMenuOpen((open) => !open)}
                className="kv-composer-icon-btn"
              >
                <Plus className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" focusable="false" />
              </button>
              {menuOpen && (
                <CommandMenu
                  extended={extended}
                  disabled={streaming}
                  onAttach={handleAttachClick}
                  onToggleExtended={handleToggleExtended}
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
              className="kv-composer-pill kv-composer-pill-web"
            >
              <Globe className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" focusable="false" />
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
              className="kv-composer-pill kv-composer-pill-deep"
            >
              <Microscope
                className="h-4 w-4"
                strokeWidth={1.75}
                aria-hidden="true"
                focusable="false"
              />
              <span className="kv-composer-pill-label">Deep Research</span>
            </button>
            <span id={DEEP_RESEARCH_HINT_ID} className="sr-only">
              {deepResearch
                ? 'Deep Research is on. Your next message will run a multi-hop investigation with full-page reads, adversarial verification and claim-level citations.'
                : 'Deep Research is off. Turn it on for a thorough, source-checked investigation of your next message.'}
            </span>
            <button
              type="button"
              aria-pressed={extended}
              data-testid="think-toggle"
              disabled={streaming}
              onClick={handleToggleExtended}
              className="kv-composer-pill kv-composer-pill-think"
            >
              <Lightbulb
                className="h-4 w-4"
                strokeWidth={1.75}
                aria-hidden="true"
                focusable="false"
              />
              <span className="kv-composer-pill-label">Think</span>
            </button>
          </div>
          <div className="kv-composer-rail-group">
            {VOICE_ENABLED && (
              <VoiceButton onFinalTranscript={handleVoiceTranscript} disabled={streaming} />
            )}
            {streaming ? (
              <button
                type="button"
                aria-label="Stop response"
                data-testid="stop-button"
                onClick={onStop}
                className="kv-composer-send"
              >
                <Square
                  className="h-3 w-3"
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
                <ArrowUp
                  className="h-4 w-4"
                  strokeWidth={2.25}
                  aria-hidden="true"
                  focusable="false"
                />
              </button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
});

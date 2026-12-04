'use client';

import '@/styles/composer.css';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUp, Square } from 'lucide-react';
import { toast } from 'sonner';
import { Textarea } from '@/components/ui/textarea';
import { DictationButton } from './DictationButton';
import { DictationBar } from './DictationBar';
import { useDictation } from '@/features/voice/dictation/use-dictation';
import {
  DICTATION_LANGUAGE_OPTIONS,
  LOW_CONFIDENCE_THRESHOLD,
  resolveDictationLanguage,
} from '@/features/voice/dictation/dictation-settings';

const MAX_DRAFT_LENGTH = 10000;

export const ComposerDock = memo(function ComposerDock({
  streaming,
  onSend,
  onStop,
  initialDraft = '',
  extended,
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
  deepResearch?: boolean;
  onDeepResearchChange?: (deepResearch: boolean) => void;
  onVoiceTranscript?: (text: string) => void;
  onDraftChange?: (draft: string) => void;
}) {
  const [draft, setDraft] = useState(initialDraft);
  const draftRef = useRef(draft);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const onDraftChangeRef = useRef(onDraftChange);
  useEffect(() => {
    onDraftChangeRef.current = onDraftChange;
  }, [onDraftChange]);

  const updateDraft = useCallback((next: string) => {
    const value = next.slice(0, MAX_DRAFT_LENGTH);
    draftRef.current = value;
    setDraft(value);
    onDraftChangeRef.current?.(value);
  }, []);

  const dictation = useDictation({
    mutateDraft: (updater) => updateDraft(updater(draftRef.current)),
    readDraft: () => draftRef.current,
    onCommit: () => {},
  });
  const lastError = useRef<string | null>(null);
  useEffect(() => {
    if (dictation.errorCode && dictation.errorCode !== lastError.current) {
      toast.error('Voice dictation could not start. Check your microphone and try again.');
    }
    lastError.current = dictation.errorCode;
  }, [dictation.errorCode]);

  const language =
    typeof navigator === 'undefined'
      ? 'en-US'
      : resolveDictationLanguage(
          dictation.preferences,
          navigator.languages?.length ? navigator.languages : [navigator.language],
        );
  const languageLabel =
    DICTATION_LANGUAGE_OPTIONS.find((option) => option.value === language)?.label ?? language;
  const send = () => {
    const text = draftRef.current.trim();
    if (!streaming && text && onSend(text, extended, false, false)) {
      updateDraft('');
      textarea.current?.focus();
    }
  };

  return (
    <div className="kv-composer-root">
      {dictation.status === 'listening' && (
        <DictationBar
          interim={dictation.interim}
          level={dictation.level}
          lowConfidence={
            dictation.preferences.confidenceAlerts &&
            dictation.minConfidence !== null &&
            dictation.minConfidence < LOW_CONFIDENCE_THRESHOLD
          }
          languageLabel={languageLabel}
          onStop={dictation.stop}
        />
      )}
      <form
        className="kv-composer-box"
        data-streaming={streaming ? 'true' : 'false'}
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        <label className="sr-only" htmlFor="composer-message">
          Message Kavora
        </label>
        <Textarea
          ref={textarea}
          id="composer-message"
          className="kv-composer-input"
          placeholder="Ask anything"
          rows={1}
          maxLength={MAX_DRAFT_LENGTH}
          value={draft}
          onChange={(event) => updateDraft(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === 'Enter' &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing &&
              event.keyCode !== 229
            ) {
              event.preventDefault();
              send();
            }
          }}
        />
        <div className="kv-composer-actions">
          <DictationButton
            disabled={streaming}
            listening={dictation.status === 'listening'}
            supported={dictation.supported}
            errorCode={dictation.errorCode}
            onToggle={dictation.toggle}
          />
          {streaming ? (
            <button
              type="button"
              aria-label="Stop response"
              data-testid="stop-button"
              onClick={onStop}
              className="kv-composer-send"
            >
              <Square size={16} fill="currentColor" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="submit"
              aria-label="Send message"
              data-testid="send-button"
              disabled={!draft.trim()}
              className="kv-composer-send"
            >
              <ArrowUp size={20} aria-hidden="true" />
            </button>
          )}
        </div>
        <span className="kv-composer-beam" aria-hidden="true" />
      </form>
    </div>
  );
});

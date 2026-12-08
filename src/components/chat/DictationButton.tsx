'use client';

/**
 * The dictation toggle button. Controlled by the workspace's single
 * dictation session (see useDictation in ComposerDock): the button reflects
 * session status and the live bar handles captioning, so one session can
 * never double-start.
 *
 * Precision features surfaced here:
 *   - listening state with a pulsing RED mic (never a crossed-out icon:
 *     a slashed mic reads as "disabled" while the bar says "Listening"),
 *   - distinct error styling for permission/microphone/network failures,
 *   - a disabled, crossed-out mic with a tooltip when the browser lacks
 *     the Web Speech API or the microphone is blocked.
 */

import { memo } from 'react';
import { Mic, MicOff } from 'lucide-react';
import type { DictationErrorCode } from '@/features/voice/dictation/dictation-engine';

export interface DictationButtonProps {
  /** Composer is streaming: dictation is paused. */
  disabled?: boolean;
  /** True while a dictation session is listening. */
  listening: boolean;
  /** Browser support for the Web Speech API. */
  supported: boolean;
  /** Latest session error, if any (cleared on the next start). */
  errorCode?: DictationErrorCode | null;
  onToggle: () => void;
}

const UNSUPPORTED_TITLE = 'Voice input not supported or blocked.';

const ERROR_TITLES: Partial<Record<DictationErrorCode, string>> = {
  permission: 'Microphone permission denied — allow mic access and try again',
  microphone: 'No microphone detected',
  network: 'Dictation service unreachable — check your connection',
  language:
    'Recognition language not supported on this device — pick another language in Voice settings',
  'silent-session': 'Dictation went quiet — press the mic to restart',
  'start-failed': 'Could not start dictation — try again',
  unsupported: UNSUPPORTED_TITLE,
};

/** Codes where retrying from this button cannot help until the user acts. */
const BLOCKING_ERRORS: readonly DictationErrorCode[] = ['permission'];

export const DictationButton = memo(function DictationButton({
  disabled = false,
  listening,
  supported,
  errorCode = null,
  onToggle,
}: DictationButtonProps) {
  const hasError = errorCode !== null && !listening;

  // Fallback: no Web Speech API, or the mic is blocked — show a disabled,
  // crossed-out mic with an explicit tooltip instead of vanishing.
  if (!supported) {
    return (
      <button
        type="button"
        className="kv-composer-icon-btn"
        aria-label={UNSUPPORTED_TITLE}
        title={UNSUPPORTED_TITLE}
        aria-disabled="true"
        data-testid="dictation-button"
        data-supported="false"
        data-listening="false"
        disabled
        onClick={onToggle}
      >
        <MicOff className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" focusable="false" />
      </button>
    );
  }

  const blocked = hasError && errorCode !== null && BLOCKING_ERRORS.includes(errorCode);
  const title = listening
    ? 'Stop dictation'
    : hasError && errorCode
      ? (ERROR_TITLES[errorCode] ?? 'Dictate by voice')
      : 'Dictate by voice';

  return (
    <button
      type="button"
      className={[
        'kv-composer-icon-btn',
        listening ? 'kv-composer-dictation-active text-[var(--danger)]' : '',
        hasError ? 'text-[var(--warning)]' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      aria-label={
        listening
          ? 'Stop voice dictation'
          : blocked
            ? 'Voice input not supported or blocked.'
            : 'Start voice dictation'
      }
      title={title}
      aria-pressed={listening}
      data-testid="dictation-button"
      data-supported="true"
      data-listening={listening ? 'true' : 'false'}
      disabled={disabled || blocked}
      onClick={onToggle}
    >
      {blocked ? (
        // Mic blocked: crossed-out + disabled (see fallback above).
        <MicOff className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" focusable="false" />
      ) : (
        // Listening = pulsing red mic. A crossed-out icon here reads as
        // "disabled" while the bar says "Listening" — that mismatch was the
        // reported bug, so the slash only appears in blocked states.
        <Mic className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" focusable="false" />
      )}
      {listening && <span className="kv-composer-dictation-ring" aria-hidden="true" />}
    </button>
  );
});

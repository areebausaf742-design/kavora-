'use client';

/**
 * The dictation toggle button. Controlled by the workspace's single
 * dictation session (see useDictation in ComposerDock): the button reflects
 * session status and the live bar handles captioning, so one session can
 * never double-start.
 *
 * Precision features surfaced here:
 *   - listening state with a pulsing ring (the waveform lives in DictationBar),
 *   - hotkey hint (Mod+Shift+M) in the tooltip,
 *   - distinct error styling for permission/microphone/network failures.
 */

import { memo, useMemo } from 'react';
import { Mic, MicOff } from 'lucide-react';
import type { DictationErrorCode } from '@/features/voice/dictation/dictation-engine';
import { formatShortcutDisplay, isMacPlatform, SHORTCUT_MAP } from '@/hooks/use-shortcuts';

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

const ERROR_TITLES: Partial<Record<DictationErrorCode, string>> = {
  permission: 'Microphone permission denied — allow mic access and try again',
  microphone: 'No microphone detected',
  network: 'Dictation service unreachable — check your connection',
  'silent-session': 'Dictation went quiet — press the mic to restart',
  'start-failed': 'Could not start dictation — try again',
  unsupported: 'Voice dictation is not supported in this browser',
};

export const DictationButton = memo(function DictationButton({
  disabled = false,
  listening,
  supported,
  errorCode = null,
  onToggle,
}: DictationButtonProps) {
  // Hotkey display stays in sync with the shortcut registry (⌘⇧M / Ctrl+Shift+M).
  const hotkey = useMemo(
    () =>
      typeof window === 'undefined'
        ? SHORTCUT_MAP.dictation.display
        : formatShortcutDisplay(SHORTCUT_MAP.dictation, isMacPlatform()),
    [],
  );

  if (!supported) return null;

  const hasError = errorCode !== null && !listening;
  const title = listening
    ? `Stop dictation (${hotkey})`
    : hasError && errorCode
      ? (ERROR_TITLES[errorCode] ?? `Dictate by voice (${hotkey})`)
      : `Dictate by voice (${hotkey})`;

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
      aria-label={listening ? 'Stop voice dictation' : 'Start voice dictation'}
      title={title}
      aria-pressed={listening}
      data-testid="dictation-button"
      data-listening={listening ? 'true' : 'false'}
      disabled={disabled}
      onClick={onToggle}
    >
      {listening ? (
        <MicOff className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" focusable="false" />
      ) : (
        <Mic className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" focusable="false" />
      )}
      {listening && <span className="kv-composer-dictation-ring" aria-hidden="true" />}
    </button>
  );
});

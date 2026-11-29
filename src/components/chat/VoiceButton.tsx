'use client';
import { memo } from 'react';
import { Mic, Square } from 'lucide-react';
import {
  LIVE_VOICE_FAILURE_MESSAGE,
  LIVE_VOICE_PERMISSION_MESSAGE,
  LIVE_VOICE_UNAVAILABLE_MESSAGE,
  type LiveTranscript,
  type LiveVoiceState,
} from '@/features/voice/live-protocol';
import { useVoiceSession } from '@/features/voice/use-voice-session';
import type { LiveSessionDependencies } from '@/features/voice/live-session';

/**
 * Icon-only voice control for the flagship composer rail.
 *
 * Fixed rail geometry: the button never changes size when the mic state
 * changes, so the bottom rail never reflows. State is exposed through
 * aria-label and title only.
 */

const STATE_LABEL: Record<LiveVoiceState, string> = {
  idle: 'Voice',
  listening: 'Listening…',
  speaking: 'Speaking…',
};

export interface VoiceButtonProps {
  /** Receives the final transcript of every finished turn. */
  onFinalTranscript?: (transcript: LiveTranscript) => void;
  /** Disabled while a text answer is streaming. */
  disabled?: boolean;
  /** Test seam: override token fetch, tool fetch, socket, or audio transport. */
  sessionDeps?: Partial<LiveSessionDependencies>;
}

export const VoiceButton = memo(function VoiceButton({
  onFinalTranscript,
  disabled = false,
  sessionDeps,
}: VoiceButtonProps) {
  const { state, active, failure, toggle } = useVoiceSession({ onFinalTranscript, sessionDeps });

  const message =
    failure === 'permission_denied'
      ? LIVE_VOICE_PERMISSION_MESSAGE
      : failure === 'tool_failed'
        ? LIVE_VOICE_FAILURE_MESSAGE
        : failure === 'unavailable'
          ? LIVE_VOICE_UNAVAILABLE_MESSAGE
          : null;

  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <button
        type="button"
        className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--hover)] hover:text-[var(--text)] disabled:opacity-50"
        aria-label={STATE_LABEL[state]}
        title={STATE_LABEL[state]}
        aria-pressed={active}
        aria-describedby={message ? 'composer-voice-message' : undefined}
        data-voice-state={state}
        data-testid="voice-button"
        disabled={disabled}
        onClick={toggle}
      >
        {active ? (
          <Square className="h-4 w-4" aria-hidden="true" focusable="false" />
        ) : (
          <Mic className="h-4 w-4" aria-hidden="true" focusable="false" />
        )}
      </button>
      {/* The only live status this control announces is the mic state itself. */}
      <span className="sr-only" role="status" aria-live="polite">
        {`Microphone ${state}`}
      </span>
      {message && (
        <span
          id="composer-voice-message"
          className="text-xs text-[var(--danger)]"
          role="alert"
        >
          {message}
        </span>
      )}
    </span>
  );
});

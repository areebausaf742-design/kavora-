'use client';
import { memo } from 'react';
import { Mic, Square } from 'lucide-react';
import { Button, Tooltip } from '@/components/ui';
import {
  LIVE_VOICE_FAILURE_MESSAGE,
  LIVE_VOICE_PERMISSION_MESSAGE,
  LIVE_VOICE_UNAVAILABLE_MESSAGE,
  type LiveTranscript,
  type LiveVoiceState,
} from './live-protocol';
import { useVoiceSession } from './use-voice-session';
import type { LiveSessionDependencies } from './live-session';

/**
 * Mic control for Kavora voice mode.
 *
 * The control shows exactly one thing about the session: its mic state
 * (idle / listening / speaking). Tool calls, retrieval steps, and model
 * reasoning are never surfaced. When a turn ends, the final transcript is
 * handed to the host so it can be placed in the normal chat; a genuine failure
 * shows a short, fixed sentence instead.
 */

const STATE_LABEL: Record<LiveVoiceState, string> = {
  idle: 'Voice',
  listening: 'Listening',
  speaking: 'Speaking',
};

const STATE_HINT: Record<LiveVoiceState, string> = {
  idle: 'Talk to Kavora with your microphone',
  listening: 'Listening — speak now',
  speaking: 'Kavora is speaking — interrupt any time',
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
    <span className="voice-control inline-flex min-w-0 items-center gap-1.5">
      <Tooltip label={STATE_HINT[state]}>
        <Button
          className="composer-pill voice-toggle"
          aria-label="Voice input"
          aria-pressed={active}
          aria-describedby={message ? 'composer-voice-message' : undefined}
          data-voice-state={state}
          disabled={disabled}
          onClick={toggle}
        >
          {active ? (
            <Square className="voice-icon" aria-hidden="true" />
          ) : (
            <Mic className="voice-icon" aria-hidden="true" />
          )}
          <span className="voice-label">{STATE_LABEL[state]}</span>
        </Button>
      </Tooltip>
      {/* The only live status this control announces is the mic state itself. */}
      <span className="sr-only" role="status" aria-live="polite">
        {`Microphone ${state}`}
      </span>
      {message && (
        <span
          id="composer-voice-message"
          className="voice-message text-xs text-[var(--danger)]"
          role="alert"
        >
          {message}
        </span>
      )}
    </span>
  );
});

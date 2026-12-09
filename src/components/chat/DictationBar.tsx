'use client';

/**
 * The live dictation bar: a status surface shown above the composer while
 * voice dictation is listening. Modeled on the patterns the major AI
 * products converged on (ChatGPT Live Dictation's waveform + text caption,
 * Claude Code's inline voice bar):
 *
 *   - a level-reactive waveform so the user can SEE the mic is hearing them,
 *   - the live interim caption (dir="auto" for mixed English/Hindi sessions),
 *   - a low-confidence hint so weak segments get proofread before sending,
 *   - one obvious stop control.
 *
 * Token-only styling lives in src/styles/composer.css (.kv-composer-dictation-*).
 */

import { memo } from 'react';
import { AlertTriangle, Square } from 'lucide-react';

const WAVE_BAR_COUNT = 7;

export interface DictationBarProps {
  /** Live interim caption (already filler-stripped and dictionary-corrected). */
  interim: string;
  /** Microphone level 0..1; 0 when the meter is unavailable. */
  level: number;
  /** True when the latest committed segment scored below the confidence floor. */
  lowConfidence: boolean;
  /** Language tag of the active recognition session, for the screen reader. */
  languageLabel: string;
  /** Optimistic Whisper transcription state right after VAD detects speech end. */
  transcribing?: boolean;
  onStop: () => void;
}

export const DictationBar = memo(function DictationBar({
  interim,
  level,
  lowConfidence,
  languageLabel,
  transcribing = false,
  onStop,
}: DictationBarProps) {
  const clamped = Math.min(1, Math.max(0, transcribing ? 0.35 : level));
  return (
    <div
      className="kv-composer-dictation-bar"
      role="status"
      aria-live="polite"
      data-testid="dictation-bar"
      data-listening={transcribing ? 'false' : 'true'}
      data-transcribing={transcribing ? 'true' : 'false'}
    >
      <span className="kv-composer-dictation-wave" aria-hidden="true">
        {Array.from({ length: WAVE_BAR_COUNT }, (_, index) => {
          // Phase-shift the level per bar so the wave feels alive, not binary.
          const phase = Math.sin((index / (WAVE_BAR_COUNT - 1)) * Math.PI);
          const height = 4 + clamped * phase * 16;
          return (
            <span
              key={index}
              className="kv-composer-dictation-wave-bar"
              style={{ height: `${Math.max(4, height).toFixed(1)}px` }}
            />
          );
        })}
      </span>
      <span className="kv-composer-dictation-caption" dir="auto">
        {transcribing ? (
          <span className="kv-composer-dictation-caption-idle">
            Transcribing with Whisper — sending automatically…
          </span>
        ) : interim.trim() ? (
          interim
        ) : (
          <span className="kv-composer-dictation-caption-idle">
            Listening in {languageLabel} — speak naturally
          </span>
        )}
      </span>
      {lowConfidence && (
        <span
          className="kv-composer-dictation-conf"
          title="Low recognition confidence — check the wording before sending"
        >
          <AlertTriangle className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          <span>Check wording</span>
        </span>
      )}
      <button
        type="button"
        className="kv-composer-dictation-stop"
        aria-label="Stop dictation"
        data-testid="dictation-stop"
        onClick={onStop}
      >
        <Square className="h-3 w-3" fill="currentColor" aria-hidden="true" focusable="false" />
        <span>Stop</span>
      </button>
    </div>
  );
});

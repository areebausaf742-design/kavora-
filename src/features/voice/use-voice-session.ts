'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createLiveVoiceSession,
  type LiveSessionDependencies,
  type LiveVoiceFailureCode,
  type LiveVoiceSession,
} from './live-session';
import type { LiveTranscript, LiveVoiceState } from './live-protocol';

/**
 * React binding for one Gemini Live voice session.
 *
 * The session is created on demand, torn down on unmount (microphone released,
 * socket closed), and reports only a mic state plus final transcripts.
 */

export interface UseVoiceSessionOptions {
  /** Called once per finished spoken turn with the final transcript. */
  onFinalTranscript?: (transcript: LiveTranscript) => void;
  /** Called with a coarse failure cause; the UI owns the user-facing wording. */
  onFailure?: (code: LiveVoiceFailureCode) => void;
  /** Test seam: override the token fetch, tool fetch, socket, or audio transport. */
  sessionDeps?: Partial<LiveSessionDependencies>;
}

export interface UseVoiceSessionResult {
  state: LiveVoiceState;
  active: boolean;
  failure: LiveVoiceFailureCode | null;
  lastTranscript: string | null;
  toggle: () => void;
  stop: () => void;
}

export function useVoiceSession(options: UseVoiceSessionOptions = {}): UseVoiceSessionResult {
  const [state, setState] = useState<LiveVoiceState>('idle');
  const [failure, setFailure] = useState<LiveVoiceFailureCode | null>(null);
  const [lastTranscript, setLastTranscript] = useState<string | null>(null);

  const sessionRef = useRef<LiveVoiceSession | null>(null);
  const mountedRef = useRef(true);
  const optionsRef = useRef(options);

  useEffect(() => {
    optionsRef.current = options;
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      // Release the microphone and close the socket before React forgets us.
      mountedRef.current = false;
      sessionRef.current?.stop();
      sessionRef.current = null;
    };
  }, []);

  const stop = useCallback(() => {
    sessionRef.current?.stop();
    sessionRef.current = null;
  }, []);

  const start = useCallback(() => {
    if (sessionRef.current?.isActive()) return;
    setFailure(null);

    const session = createLiveVoiceSession({
      ...optionsRef.current.sessionDeps,
      onState: (next) => {
        if (!mountedRef.current) return;
        setState(next);
      },
      onTranscript: (transcript) => {
        if (!mountedRef.current) return;
        setLastTranscript(transcript.text);
        optionsRef.current.onFinalTranscript?.(transcript);
      },
      onFailure: (code) => {
        if (!mountedRef.current) return;
        setFailure(code);
        optionsRef.current.onFailure?.(code);
      },
    });

    sessionRef.current = session;
    void session.start();
  }, []);

  const toggle = useCallback(() => {
    if (sessionRef.current?.isActive()) {
      stop();
      return;
    }
    start();
  }, [start, stop]);

  return {
    state,
    // Derived from the rendered state, never from a ref, so the button label and
    // the aria-pressed attribute always match what the user sees.
    active: state !== 'idle',
    failure,
    lastTranscript,
    toggle,
    stop,
  };
}

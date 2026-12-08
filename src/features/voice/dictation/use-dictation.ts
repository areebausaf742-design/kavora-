'use client';

/**
 * useDictation — the React face of Kavora's precision dictation.
 *
 * Composes:
 *   - the recognition engine (restart loop, watchdog, confidence),
 *   - the faithful text pipeline (commands, fillers, dictionary, caps),
 *   - the persisted preferences store,
 *   - a best-effort microphone level meter (getUserMedia + AnalyserNode)
 *     that never blocks dictation when it fails.
 *
 * Committed segments are appended through `applyToDraft`, and deletion
 * commands ("delete that", "delete last word") edit the composed draft via
 * a per-session commit log. Interim text is exposed for the live caption.
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  createDictationEngine,
  getSpeechRecognitionConstructor,
  type DictationEngine,
  type DictationErrorCode,
  type DictationStatus,
} from './dictation-engine';
import {
  DEFAULT_DICTATION_PREFERENCES,
  dictationSettingsStore,
  LOW_CONFIDENCE_THRESHOLD,
  resolveDictationLanguage,
  type DictationPreferences,
} from './dictation-settings';
import { processDictatedSegment, stripFillers, applyCustomDictionary } from './dictation-text';

/** Stable no-op subscription for external-store feature detection. */
const emptySubscribe = () => () => {};

/**
 * True on phones/tablets (coarse pointer or the app's mobile viewport flag).
 *
 * The level meter opens its own getUserMedia stream, and on Android Chrome
 * the page's stream and the system speech service compete for the single
 * microphone input: the loser gets silence, not an error — recognition then
 * never fires onresult while the UI claims to be listening (Chromium issue
 * 40253332; same finding in every major Web Speech write-up). The waveform
 * is decoration; recognition is the answer, so the meter stays off there.
 */
function isHandheldMicrophoneContext(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (document.documentElement.dataset.mobileViewport === 'true') return true;
  try {
    return (
      typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
    );
  } catch {
    return false;
  }
}

export interface DictationCommitMeta {
  confidence: number;
  lowConfidence: boolean;
  /** True when deletion commands consumed part of this commit. */
  hadDeletion: boolean;
}

export interface UseDictationOptions {
  /**
   * Append committed text to the composer draft. The callback receives the
   * processed text; spacing/joining is the caller's job.
   */
  onCommit: (text: string, meta: DictationCommitMeta) => void;
  /** Edit the draft in place for deletion commands. Receives the current draft. */
  mutateDraft: (updater: (current: string) => string) => void;
  /** Read the current draft (used by deletion commands). */
  readDraft: () => string;
  /** Called when dictation stops for any reason. */
  onEnd?: (reason: 'stopped' | 'error') => void;
}

export interface DictationState {
  status: DictationStatus;
  supported: boolean;
  /** Live caption: processed interim text for the current session. */
  interim: string;
  /** Microphone level 0..1 (0 when the meter is unavailable). */
  level: number;
  /** Lowest confidence seen in the current/last session (null: none yet). */
  minConfidence: number | null;
  errorCode: DictationErrorCode | null;
  preferences: DictationPreferences;
}

export interface DictationControls {
  start: () => void;
  stop: () => void;
  toggle: () => void;
  updatePreferences: (patch: Partial<DictationPreferences>) => void;
}

export function useDictation(options: UseDictationOptions): DictationState & DictationControls {
  const onCommitRef = useRef(options.onCommit);
  const mutateDraftRef = useRef(options.mutateDraft);
  const readDraftRef = useRef(options.readDraft);
  const onEndRef = useRef(options.onEnd);
  useEffect(() => {
    onCommitRef.current = options.onCommit;
    mutateDraftRef.current = options.mutateDraft;
    readDraftRef.current = options.readDraft;
    onEndRef.current = options.onEnd;
  });

  const preferences = useSyncExternalStore(
    dictationSettingsStore.subscribe,
    dictationSettingsStore.get,
    () => DEFAULT_DICTATION_PREFERENCES,
  );
  const preferencesRef = useRef(preferences);
  useEffect(() => {
    preferencesRef.current = preferences;
  }, [preferences]);

  const [status, setStatus] = useState<DictationStatus>('idle');
  const [interim, setInterim] = useState('');
  const [level, setLevel] = useState(0);
  const [minConfidence, setMinConfidence] = useState<number | null>(null);
  const [errorCode, setErrorCode] = useState<DictationErrorCode | null>(null);
  const supported = useSyncExternalStore(
    emptySubscribe,
    () => getSpeechRecognitionConstructor() !== null,
    () => false,
  );

  // Per-session log of committed segment texts, for "delete that".
  const commitLogRef = useRef<string[]>([]);
  const engineRef = useRef<DictationEngine | null>(null);
  const lastLevelRef = useRef(0);
  const meterGenerationRef = useRef(0);

  // Level meter handles (best effort; never blocks dictation).
  const meterRef = useRef<{
    stream: MediaStream;
    context: AudioContext;
    raf: number;
  } | null>(null);

  const stopLevelMeter = useCallback(() => {
    const meter = meterRef.current;
    meterRef.current = null;
    meterGenerationRef.current += 1;
    if (!meter) return;
    if (typeof window !== 'undefined') window.cancelAnimationFrame(meter.raf);
    for (const track of meter.stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Track already stopped.
      }
    }
    try {
      void meter.context.close();
    } catch {
      // Context already closed.
    }
  }, []);

  const startLevelMeter = useCallback(() => {
    if (meterRef.current || typeof navigator === 'undefined') return;
    if (!navigator.mediaDevices?.getUserMedia) return;
    // Handheld devices: never open a second mic stream alongside the
    // recognizer — on Android Chrome it starves recognition of audio.
    if (isHandheldMicrophoneContext()) return;
    // Generation counter: a session that was stopped while getUserMedia was
    // pending must not start a meter for the dead session when it resolves.
    const generation = meterGenerationRef.current + 1;
    meterGenerationRef.current = generation;
    void navigator.mediaDevices
      .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
      .then((stream) => {
        if (generation !== meterGenerationRef.current) {
          for (const track of stream.getTracks()) {
            try {
              track.stop();
            } catch {
              // Ignore.
            }
          }
          return;
        }
        const Ctor =
          typeof window !== 'undefined'
            ? (window.AudioContext ??
              (window as unknown as { webkitAudioContext?: typeof AudioContext })
                .webkitAudioContext)
            : undefined;
        if (!Ctor) {
          // No AudioContext: release the stream we just acquired.
          for (const track of stream.getTracks()) {
            try {
              track.stop();
            } catch {
              // Ignore.
            }
          }
          return;
        }
        const context = new Ctor();
        const source = context.createMediaStreamSource(stream);
        const analyser = context.createAnalyser();
        analyser.fftSize = 512;
        analyser.smoothingTimeConstant = 0.6;
        source.connect(analyser);
        const buffer = new Uint8Array(analyser.fftSize);
        let smoothed = 0;
        let lastPublish = 0;
        const tick = () => {
          if (!meterRef.current) return;
          analyser.getByteTimeDomainData(buffer);
          let sum = 0;
          for (let i = 0; i < buffer.length; i += 1) {
            const value = (buffer[i] - 128) / 128;
            sum += value * value;
          }
          const rms = Math.sqrt(sum / buffer.length);
          // Map RMS to a perceptual 0..1 range and smooth both directions.
          const target = Math.min(1, Math.max(0, (rms - 0.01) * 9));
          smoothed = Math.max(target, smoothed * 0.72);
          const at = performance.now();
          if (at - lastPublish > 80 && Math.abs(smoothed - lastLevelRef.current) > 0.015) {
            lastPublish = at;
            lastLevelRef.current = smoothed;
            setLevel(smoothed);
          }
          meterRef.current.raf = window.requestAnimationFrame(tick);
        };
        meterRef.current = { stream, context, raf: window.requestAnimationFrame(tick) };
      })
      .catch(() => {
        // Mic permission or device problem: recognition surfaces its own error.
      });
  }, []);

  const processFinal = useCallback((raw: string, confidence: number) => {
    const prefs = preferencesRef.current;
    const result = processDictatedSegment({
      segment: raw,
      preferences: {
        commands: prefs.commands,
        removeFillers: prefs.removeFillers,
        autoPunctuation: prefs.autoPunctuation,
        dictionary: prefs.dictionary,
      },
    });

    const appendedText: string[] = [];
    let deleted = false;
    for (const step of result.steps) {
      if (step.type === 'append') {
        if (!step.text.trim()) continue;
        appendedText.push(step.text);
        mutateDraftRef.current((current) => joinCommittedSegment(current, step.text));
        commitLogRef.current.push(step.text);
      } else {
        deleted = true;
        if (step.id === 'delete-that') {
          // Remove the most recent committed segment of this session.
          const lastCommit = commitLogRef.current[commitLogRef.current.length - 1];
          if (lastCommit) {
            commitLogRef.current.pop();
            mutateDraftRef.current((current) => {
              const index = current.lastIndexOf(lastCommit);
              if (index < 0) return current;
              return `${current.slice(0, index)}${current.slice(index + lastCommit.length)}`;
            });
          }
        } else {
          // "delete last word": strip the final word from the composed draft.
          mutateDraftRef.current((current) => current.replace(/\s*\S+\s*$/, ''));
          const lastCommit = commitLogRef.current[commitLogRef.current.length - 1];
          if (lastCommit) {
            commitLogRef.current[commitLogRef.current.length - 1] = lastCommit.replace(
              /\s*\S+\s*$/,
              '',
            );
          }
        }
      }
    }

    const lowConfidence =
      prefs.confidenceAlerts && confidence > 0 && confidence < LOW_CONFIDENCE_THRESHOLD;
    onCommitRef.current(appendedText.join(' '), {
      confidence,
      lowConfidence,
      hadDeletion: deleted,
    });
  }, []);

  const processInterim = useCallback((rawSessionText: string) => {
    const prefs = preferencesRef.current;
    let text = rawSessionText;
    if (prefs.removeFillers) text = stripFillers(text);
    text = applyCustomDictionary(text, prefs.dictionary);
    setInterim(text);
  }, []);

  // The engine is created lazily on first use (event time), never during
  // render, so its closures may read refs safely.
  const getEngine = useCallback(() => {
    if (engineRef.current || typeof window === 'undefined') return engineRef.current;
    engineRef.current = createDictationEngine({
      getCtor: getSpeechRecognitionConstructor,
      getLanguage: () => {
        const languages =
          typeof navigator !== 'undefined' && Array.isArray(navigator.languages)
            ? navigator.languages
            : typeof navigator !== 'undefined' && navigator.language
              ? [navigator.language]
              : [];
        return resolveDictationLanguage(preferencesRef.current, languages);
      },
      onInterim: (text) => {
        processInterim(text);
      },
      onFinal: (text, confidence) => {
        setMinConfidence((prev) => (prev === null ? confidence : Math.min(prev, confidence)));
        processFinal(text, confidence);
      },
      onStatus: (next, code) => {
        setStatus(next);
        setErrorCode(code ?? null);
        if (next !== 'listening') {
          setInterim('');
          // Release the meter's microphone the moment the session is not
          // listening (stop, error, teardown) so a failed session never keeps
          // holding the mic that the next attempt needs.
          stopLevelMeter();
          if (next === 'error') onEndRef.current?.('error');
        }
      },
    });
    return engineRef.current;
  }, [processFinal, processInterim, stopLevelMeter]);

  // Teardown when the component owning the hook unmounts.
  useEffect(() => {
    return () => {
      engineRef.current?.destroy();
      stopLevelMeter();
    };
  }, [stopLevelMeter]);

  const start = useCallback(() => {
    const engine = getEngine();
    if (!engine) return;
    if (status === 'listening') return;
    commitLogRef.current = [];
    lastLevelRef.current = 0;
    setLevel(0);
    setMinConfidence(null);
    setErrorCode(null);
    setInterim('');
    engine.start();
    // Only open the meter when the session actually made it to "listening"
    // (spawn can fail synchronously: unsupported, start() throwing).
    if (engine.isListening()) startLevelMeter();
  }, [getEngine, startLevelMeter, status]);

  const stop = useCallback(() => {
    const engine = getEngine();
    if (!engine) return;
    engine.stop();
    stopLevelMeter();
    setInterim('');
    setLevel(0);
    commitLogRef.current = [];
    onEndRef.current?.('stopped');
  }, [getEngine, stopLevelMeter]);

  const toggle = useCallback(() => {
    if (status === 'listening') stop();
    else start();
  }, [status, start, stop]);

  const updatePreferences = useCallback((patch: Partial<DictationPreferences>) => {
    dictationSettingsStore.update(patch);
  }, []);

  return {
    status,
    supported,
    interim,
    level,
    minConfidence,
    errorCode,
    preferences,
    start,
    stop,
    toggle,
    updatePreferences,
  };
}

/**
 * Join a committed dictation segment onto existing draft text: single space
 * unless the draft already ends in whitespace or the segment starts with
 * punctuation/newline that should hug the preceding text.
 */
export function joinCommittedSegment(draft: string, segment: string): string {
  if (!draft) return segment;
  if (segment.startsWith('\n')) return `${draft.replace(/\s+$/, '')}${segment}`;
  if (/^[.,;:!?)\]]/.test(segment)) return `${draft}${segment}`;
  if (/\s$/.test(draft)) return `${draft}${segment}`;
  return `${draft} ${segment}`;
}

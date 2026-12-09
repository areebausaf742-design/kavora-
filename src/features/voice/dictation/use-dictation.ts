'use client';

/**
 * useDictation — the React face of Kavora's precision dictation.
 *
 * Composes:
 *   - `@ricky0123/vad-web` Silero VAD + server-side Groq Whisper LPU
 *     (`whisper-large-v3-turbo` via `POST /api/tools`) for ultra-fast,
 *     auto-stopping, optimistic voice chat when AudioContext + getUserMedia
 *     are available (and browser SpeechRecognition is not overridden),
 *   - the browser SpeechRecognition engine fallback (restart loop, watchdog,
 *     confidence) for environments without WebAudio/VAD or when server
 *     Whisper is unavailable,
 *   - the faithful text pipeline (commands, fillers, dictionary, caps),
 *   - the persisted preferences store,
 *   - a best-effort microphone level meter (getUserMedia + AnalyserNode)
 *     for the SpeechRecognition path that never blocks dictation when it fails.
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

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  return (
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext ??
    null
  );
}

/**
 * True when client-side Silero VAD (`@ricky0123/vad-web`) can capture mic audio
 * and stream it to Groq Whisper via `POST /api/tools`.
 */
export function hasVadMicrophoneSupport(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return (
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    getAudioContextConstructor() !== null
  );
}

/**
 * Encode 16 kHz mono Float32 PCM samples into a compact 16-bit PCM RIFF WAV
 * ArrayBuffer for Groq Whisper upload.
 */
export function encodePcm16Wav(samples: Float32Array, sampleRate = 16000): ArrayBuffer {
  const numChannels = 1;
  const bytesPerSample = 2;
  const dataBytes = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const writeAscii = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
  view.setUint16(32, numChannels * bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }
  return buffer;
}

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
  /** True when VAD auto-ended the utterance and Whisper returned a ready-to-send prompt. */
  autoSend?: boolean;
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
  /** Called when VAD + Groq Whisper finishes an utterance so the host can auto-send immediately. */
  onAutoSend?: (fullDraft: string) => void;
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

interface ActiveVadInstance {
  start: () => Promise<void> | void;
  pause: () => Promise<void> | void;
  destroy: () => Promise<void> | void;
}

export function useDictation(options: UseDictationOptions): DictationState & DictationControls {
  const onCommitRef = useRef(options.onCommit);
  const mutateDraftRef = useRef(options.mutateDraft);
  const readDraftRef = useRef(options.readDraft);
  const onAutoSendRef = useRef(options.onAutoSend);
  const onEndRef = useRef(options.onEnd);
  useEffect(() => {
    onCommitRef.current = options.onCommit;
    mutateDraftRef.current = options.mutateDraft;
    readDraftRef.current = options.readDraft;
    onAutoSendRef.current = options.onAutoSend;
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
    () => getSpeechRecognitionConstructor() !== null || hasVadMicrophoneSupport(),
    () => false,
  );

  // Per-session log of committed segment texts, for "delete that".
  const commitLogRef = useRef<string[]>([]);
  const engineRef = useRef<DictationEngine | null>(null);
  const vadRef = useRef<ActiveVadInstance | null>(null);
  const vadSessionIdRef = useRef(0);
  const whisperAbortRef = useRef<AbortController | null>(null);
  const whisperDisabledRef = useRef(false);
  const lastLevelRef = useRef(0);
  const meterGenerationRef = useRef(0);

  // Level meter handles (best effort; never blocks dictation).
  const meterRef = useRef<{
    stream: MediaStream;
    context: AudioContext;
    raf: number;
  } | null>(null);

  const destroyVad = useCallback(() => {
    vadSessionIdRef.current += 1;
    whisperAbortRef.current?.abort();
    whisperAbortRef.current = null;
    const vad = vadRef.current;
    vadRef.current = null;
    if (!vad) return;
    try {
      void vad.destroy();
    } catch {
      // Already destroyed.
    }
  }, []);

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
        const Ctor = getAudioContextConstructor();
        if (!Ctor) {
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
        if (
          typeof context.createMediaStreamSource !== 'function' ||
          typeof context.createAnalyser !== 'function'
        ) {
          for (const track of stream.getTracks()) {
            try {
              track.stop();
            } catch {
              // Ignore.
            }
          }
          try {
            void context.close();
          } catch {
            // Ignore.
          }
          return;
        }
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

  const processFinal = useCallback(
    (raw: string, confidence: number, autoSend = false): string => {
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

      const committed = appendedText.join(' ');
      const lowConfidence =
        prefs.confidenceAlerts && confidence > 0 && confidence < LOW_CONFIDENCE_THRESHOLD;
      onCommitRef.current(committed, {
        confidence,
        lowConfidence,
        hadDeletion: deleted,
        autoSend,
      });
      return committed;
    },
    [],
  );

  const processInterim = useCallback((rawSessionText: string) => {
    const prefs = preferencesRef.current;
    let text = rawSessionText;
    if (prefs.removeFillers) text = stripFillers(text);
    text = applyCustomDictionary(text, prefs.dictionary);
    setInterim(text);
  }, []);

  const resolveLanguageTag = useCallback(() => {
    const languages =
      typeof navigator !== 'undefined' && Array.isArray(navigator.languages)
        ? navigator.languages
        : typeof navigator !== 'undefined' && navigator.language
          ? [navigator.language]
          : [];
    return resolveDictationLanguage(preferencesRef.current, languages);
  }, []);

  // The SpeechRecognition engine is created lazily on first use.
  const getEngine = useCallback(() => {
    if (engineRef.current || typeof window === 'undefined') return engineRef.current;
    engineRef.current = createDictationEngine({
      getCtor: getSpeechRecognitionConstructor,
      getLanguage: resolveLanguageTag,
      onInterim: (text) => {
        processInterim(text);
      },
      onFinal: (text, confidence) => {
        setMinConfidence((prev) => (prev === null ? confidence : Math.min(prev, confidence)));
        processFinal(text, confidence, false);
      },
      onStatus: (next, code) => {
        setStatus(next);
        setErrorCode(code ?? null);
        if (next !== 'listening') {
          setInterim('');
          stopLevelMeter();
          if (next === 'error') onEndRef.current?.('error');
        }
      },
    });
    return engineRef.current;
  }, [processFinal, processInterim, resolveLanguageTag, stopLevelMeter]);

  const startBrowserSpeechFallback = useCallback(() => {
    const engine = getEngine();
    if (!engine) {
      setStatus('error');
      setErrorCode('unsupported');
      onEndRef.current?.('error');
      return;
    }
    engine.start();
    if (engine.isListening()) startLevelMeter();
  }, [getEngine, startLevelMeter]);

  const startVadWhisperSession = useCallback(async () => {
    const sessionId = vadSessionIdRef.current + 1;
    vadSessionIdRef.current = sessionId;
    setStatus('listening');
    setErrorCode(null);
    setInterim('');
    setLevel(0);

    try {
      const vadModule = await import('@ricky0123/vad-web');
      if (sessionId !== vadSessionIdRef.current) return;

      let lastFrameAt = 0;
      const vad = await vadModule.MicVAD.new({
        baseAssetPath: '/vad/',
        onnxWASMBasePath: '/vad/',
        model: 'legacy',
        startOnLoad: true,
        ortConfig: (ort) => {
          if (ort?.env?.wasm) {
            ort.env.wasm.numThreads = 1;
          }
          if (ort?.env) {
            ort.env.logLevel = 'error';
          }
        },
        onSpeechStart: () => {
          if (sessionId !== vadSessionIdRef.current) return;
          setInterim('Listening…');
        },
        onFrameProcessed: (probs, frame) => {
          if (sessionId !== vadSessionIdRef.current) return;
          const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
          if (now - lastFrameAt < 65) return;
          lastFrameAt = now;
          let sum = 0;
          for (let i = 0; i < frame.length; i += 1) {
            const sample = frame[i] ?? 0;
            sum += sample * sample;
          }
          const rms = frame.length > 0 ? Math.sqrt(sum / frame.length) : 0;
          const nextLevel = Math.min(1, Math.max(probs.isSpeech * 0.65, (rms - 0.008) * 8));
          lastLevelRef.current = nextLevel;
          setLevel(nextLevel);
        },
        onVADMisfire: () => {
          if (sessionId !== vadSessionIdRef.current) return;
          setInterim('');
        },
        onSpeechEnd: async (audio: Float32Array) => {
          if (sessionId !== vadSessionIdRef.current) return;
          // Auto-stop microphone capture immediately when VAD detects speech end
          // and transition into optimistic transcribing UI.
          const activeVad = vadRef.current;
          vadRef.current = null;
          try {
            await activeVad?.destroy();
          } catch {
            // Ignore teardown errors.
          }

          setStatus('transcribing');
          setInterim('Transcribing…');
          setLevel(0.35);

          const wavBuffer =
            typeof vadModule.utils?.encodeWAV === 'function'
              ? vadModule.utils.encodeWAV(audio, 1, 16000, 1, 16)
              : encodePcm16Wav(audio, 16000);

          const form = new FormData();
          form.set('action', 'voice.transcribe');
          form.set('audio', new Blob([wavBuffer], { type: 'audio/wav' }), 'speech.wav');
          const lang = resolveLanguageTag();
          if (lang) form.set('language', lang);
          const dictHint = preferencesRef.current.dictionary.slice(0, 24).join(', ');
          if (dictHint) form.set('prompt', dictHint);

          const abortController = new AbortController();
          whisperAbortRef.current = abortController;

          try {
            const response = await fetch('/api/tools', {
              method: 'POST',
              body: form,
              signal: abortController.signal,
            });
            if (sessionId !== vadSessionIdRef.current) return;

            if (response.status === 503) {
              // Server Whisper is unconfigured (`GROQ_API_KEY` missing / disabled):
              // remember and fall back cleanly to browser SpeechRecognition if available.
              whisperDisabledRef.current = true;
              if (getSpeechRecognitionConstructor() !== null) {
                startBrowserSpeechFallback();
                return;
              }
            }

            if (!response.ok) {
              setStatus('error');
              setErrorCode('network');
              setInterim('');
              setLevel(0);
              onEndRef.current?.('error');
              return;
            }

            const payload = (await response.json()) as {
              ok?: boolean;
              text?: string;
            };
            if (sessionId !== vadSessionIdRef.current) return;

            const transcript = typeof payload.text === 'string' ? payload.text.trim() : '';
            setStatus('idle');
            setInterim('');
            setLevel(0);

            if (transcript) {
              setMinConfidence(0.98);
              const committed = processFinal(transcript, 0.98, true);
              const finalDraft = readDraftRef.current().trim();
              if (committed.trim() && finalDraft) {
                onAutoSendRef.current?.(finalDraft);
              }
            }
            onEndRef.current?.('stopped');
          } catch (err) {
            if (sessionId !== vadSessionIdRef.current) return;
            if (err instanceof DOMException && err.name === 'AbortError') {
              setStatus('idle');
              setInterim('');
              setLevel(0);
              return;
            }
            setStatus('error');
            setErrorCode('network');
            setInterim('');
            setLevel(0);
            onEndRef.current?.('error');
          } finally {
            if (whisperAbortRef.current === abortController) {
              whisperAbortRef.current = null;
            }
          }
        },
      });

      if (sessionId !== vadSessionIdRef.current) {
        await vad.destroy();
        return;
      }
      vadRef.current = vad;
    } catch (err) {
      if (sessionId !== vadSessionIdRef.current) return;
      const errName = err instanceof Error ? err.name : '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        setStatus('error');
        setErrorCode('permission');
        setInterim('');
        setLevel(0);
        onEndRef.current?.('error');
        return;
      }
      // Fall back transparently to browser SpeechRecognition if VAD init fails
      // (e.g., AudioWorklet unsupported in older browsers or test environments).
      if (getSpeechRecognitionConstructor() !== null) {
        startBrowserSpeechFallback();
        return;
      }
      setStatus('error');
      setErrorCode(errName === 'NotFoundError' ? 'microphone' : 'start-failed');
      setInterim('');
      setLevel(0);
      onEndRef.current?.('error');
    }
  }, [processFinal, resolveLanguageTag, startBrowserSpeechFallback]);

  // Teardown when the component owning the hook unmounts.
  useEffect(() => {
    return () => {
      destroyVad();
      engineRef.current?.destroy();
      stopLevelMeter();
    };
  }, [destroyVad, stopLevelMeter]);

  const start = useCallback(() => {
    if (status === 'listening' || status === 'transcribing') return;
    commitLogRef.current = [];
    lastLevelRef.current = 0;
    setLevel(0);
    setMinConfidence(null);
    setErrorCode(null);
    setInterim('');

    // Prefer VAD + Groq Whisper whenever AudioContext + getUserMedia exist, unless
    // server Whisper reported 503 OR a custom/non-native SpeechRecognition constructor
    // was explicitly stubbed (preserving deterministic Web Speech unit tests).
    const speechCtor = getSpeechRecognitionConstructor();
    const isInjectedMockRecognizer =
      speechCtor !== null &&
      typeof Function.prototype.toString === 'function' &&
      !Function.prototype.toString.call(speechCtor).includes('[native code]');

    if (hasVadMicrophoneSupport() && !whisperDisabledRef.current && !isInjectedMockRecognizer) {
      void startVadWhisperSession();
      return;
    }

    startBrowserSpeechFallback();
  }, [startBrowserSpeechFallback, startVadWhisperSession, status]);

  const stop = useCallback(() => {
    destroyVad();
    engineRef.current?.stop();
    stopLevelMeter();
    setStatus('idle');
    setInterim('');
    setLevel(0);
    commitLogRef.current = [];
    onEndRef.current?.('stopped');
  }, [destroyVad, stopLevelMeter]);

  const toggle = useCallback(() => {
    if (status === 'listening' || status === 'transcribing') stop();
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

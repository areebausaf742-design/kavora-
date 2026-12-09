/**
 * Speech-recognition mechanics for Kavora dictation.
 *
 * This module owns everything the browser's Web Speech API gets wrong or
 * leaves undefined (per MDN, the AssemblyAI field guide, and ChatGPT/Claude
 * dictation behaviour research):
 *
 *   - Chrome ends recognition sessions on its own after silence and
 *     periodically even in continuous mode. The onend restart loop is NOT
 *     optional; every long-running implementation has one.
 *   - `event.results` is cumulative: results must be iterated from
 *     `event.resultIndex`, never 0, or finalized text duplicates.
 *   - interimResults must be on for live captions; interim text revises
 *     itself as the recognizer settles.
 *   - Silent failure modes (events just stop) need a watchdog.
 *   - Confidence arrives per alternative; sessions track it for review flags.
 *
 * Text shaping (commands, fillers, dictionary, capitalization) is NOT here —
 * the hook applies src/features/voice/dictation/dictation-text.ts to each
 * final segment. The recognizer constructor is injectable for tests.
 */

export type DictationStatus = 'idle' | 'listening' | 'transcribing' | 'error';

export type DictationErrorCode =
  | 'unsupported'
  | 'permission'
  | 'microphone'
  | 'network'
  | 'language'
  | 'silent-session'
  | 'start-failed';

export interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

export interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

export interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

export interface SpeechRecognitionErrorEventLike {
  error: string;
}

export interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
}

export type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

export function getSpeechRecognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export interface DictationEngineEvents {
  /** Live caption: finalized session text + the current interim hypothesis. */
  onInterim: (text: string) => void;
  /** One finalized segment, raw (text shaping happens in the hook). */
  onFinal: (text: string, confidence: number) => void;
  onStatus: (status: DictationStatus, code?: DictationErrorCode) => void;
}

export interface DictationEngineOptions extends DictationEngineEvents {
  getCtor: () => SpeechRecognitionConstructor | null;
  getLanguage: () => string;
  /** Injectable clock/timers for tests. Defaults to real ones. */
  now?: () => number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  restartDelayMs?: number;
  /** If no audio event for this long while listening, force a restart. */
  watchdogMs?: number;
  /** Consecutive quiet restarts before the session is declared dead. */
  maxQuietRestarts?: number;
  maxWatchdogRestarts?: number;
  /**
   * A session that ends within this window without producing any speech is
   * counted as "rapid-empty". Chrome for Android ends broken sessions almost
   * immediately (documented: onend fires right after start), so the quiet
   * budget alone would leave the UI faking "Listening" for minutes.
   */
  rapidEmptyMs?: number;
  /** Consecutive rapid-empty sessions before the engine gives up. */
  maxRapidEmptyRestarts?: number;
}

const DEFAULT_RESTART_DELAY_MS = 120;
const DEFAULT_WATCHDOG_MS = 15_000;
const DEFAULT_MAX_QUIET_RESTARTS = 40;
const DEFAULT_MAX_WATCHDOG_RESTARTS = 3;
const DEFAULT_RAPID_EMPTY_MS = 3_000;
const DEFAULT_MAX_RAPID_EMPTY_RESTARTS = 4;

/** Map recognizer error strings to stable Kavora error codes. */
export function mapRecognitionError(error: string): DictationErrorCode | null {
  switch (error) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'permission';
    case 'audio-capture':
      return 'microphone';
    case 'network':
      return 'network';
    case 'language-not-supported':
      // Fatal: restarting with the same language can never succeed. Surface
      // it instead of looping in a fake "listening" state (Android Chrome
      // fires this for languages the device's speech service lacks).
      return 'language';
    case 'no-speech':
    case 'aborted':
    case 'bad-grammar':
      // Recoverable: the restart loop resumes the session.
      return null;
    default:
      return 'start-failed';
  }
}

export interface DictationEngine {
  start(): void;
  /** User-intended stop: no restart, status idle. */
  stop(): void;
  /** Full teardown (unmount): stop + discard. */
  destroy(): void;
  isListening(): boolean;
  /** Session confidence stats (min/mean over finalized segments). */
  confidenceStats(): { min: number | null; mean: number | null; count: number };
}

export function createDictationEngine(options: DictationEngineOptions): DictationEngine {
  const now = options.now ?? (() => Date.now());
  const setTimer = options.setTimer ?? ((cb, ms) => setTimeout(cb, ms) as unknown);
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as never));
  const restartDelayMs = options.restartDelayMs ?? DEFAULT_RESTART_DELAY_MS;
  const watchdogMs = options.watchdogMs ?? DEFAULT_WATCHDOG_MS;
  const maxQuietRestarts = options.maxQuietRestarts ?? DEFAULT_MAX_QUIET_RESTARTS;
  const maxWatchdogRestarts = options.maxWatchdogRestarts ?? DEFAULT_MAX_WATCHDOG_RESTARTS;
  const rapidEmptyMs = options.rapidEmptyMs ?? DEFAULT_RAPID_EMPTY_MS;
  const maxRapidEmptyRestarts = options.maxRapidEmptyRestarts ?? DEFAULT_MAX_RAPID_EMPTY_RESTARTS;

  let recognition: SpeechRecognitionLike | null = null;
  let stoppedByUser = false;
  let status: DictationStatus = 'idle';
  let sessionFinals: string[] = [];
  let interims: string[] = [];
  let confidences: number[] = [];
  let lastEventAt = 0;
  let sessionStartedAt = 0;
  let quietRestarts = 0;
  let rapidEmptyRestarts = 0;
  let finalsSinceLastRestart = 0;
  let watchdogRestarts = 0;
  let restartHandle: unknown = null;
  let watchdogHandle: unknown = null;
  let watchdogActive = false;

  const setStatus = (next: DictationStatus, code?: DictationErrorCode) => {
    status = next;
    options.onStatus(next, code);
  };

  const emitInterim = () => {
    const live = [...sessionFinals, ...interims].join(' ').trim();
    options.onInterim(live);
  };

  const clearWatchdog = () => {
    watchdogActive = false;
    if (watchdogHandle !== null) {
      clearTimer(watchdogHandle);
      watchdogHandle = null;
    }
  };

  const armWatchdog = () => {
    if (watchdogActive) return;
    watchdogActive = true;
    const tick = () => {
      watchdogHandle = null;
      if (status !== 'listening' || stoppedByUser) {
        watchdogActive = false;
        return;
      }
      const silentFor = now() - lastEventAt;
      if (silentFor >= watchdogMs) {
        // The recognizer went quiet without firing onend (a documented silent
        // failure mode). Force a fresh session, bounded so a dead mic cannot
        // loop forever.
        watchdogRestarts += 1;
        if (watchdogRestarts > maxWatchdogRestarts) {
          teardownRecognition();
          stoppedByUser = true;
          clearWatchdog();
          setStatus('error', 'silent-session');
          return;
        }
        try {
          recognition?.abort();
        } catch {
          // abort on a dead recognizer throws in some browsers; ignore.
        }
        recognition = null;
        // Release the watchdog before respawning: spawn() re-arms it, and
        // leaving watchdogActive true here would silently disarm the watchdog
        // for every subsequent session (the UI then sits in a fake
        // "Listening" state forever after the first silent death).
        watchdogActive = false;
        setStatus('listening');
        spawn();
        return;
      }
      armWatchdogInternal();
    };
    const armWatchdogInternal = () => {
      watchdogHandle = setTimer(tick, Math.max(500, watchdogMs - (now() - lastEventAt)));
    };
    armWatchdogInternal();
  };

  const teardownRecognition = () => {
    const current = recognition;
    recognition = null;
    if (!current) return;
    current.onresult = null;
    current.onerror = null;
    current.onend = null;
    try {
      current.abort();
    } catch {
      // Already dead; nothing to clean up.
    }
  };

  const spawn = () => {
    const Ctor = options.getCtor();
    if (!Ctor) {
      stoppedByUser = true;
      setStatus('error', 'unsupported');
      return;
    }
    let instance: SpeechRecognitionLike;
    try {
      instance = new Ctor();
    } catch {
      stoppedByUser = true;
      setStatus('error', 'start-failed');
      return;
    }
    instance.continuous = true;
    instance.interimResults = true;
    instance.maxAlternatives = 1;
    try {
      instance.lang = options.getLanguage();
    } catch {
      instance.lang = 'en-US';
    }

    instance.onresult = (event: SpeechRecognitionEventLike) => {
      lastEventAt = now();
      let sawFinal = false;
      // results is cumulative: iterate from resultIndex, never 0.
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const alternative = result?.[0];
        if (!alternative) continue;
        const transcript = alternative.transcript.trim();
        if (result.isFinal) {
          if (transcript) {
            sessionFinals.push(transcript);
            sawFinal = true;
            finalsSinceLastRestart += 1;
            const confidence = Number.isFinite(alternative.confidence) ? alternative.confidence : 0;
            confidences.push(confidence);
            quietRestarts = 0;
            options.onFinal(transcript, confidence);
          }
        } else {
          interims[i] = transcript;
        }
      }
      // Drop interim entries for indices that just finalized.
      interims = interims.slice(0, event.results.length);
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        if (event.results[i]?.isFinal) interims[i] = '';
      }
      emitInterim();
      if (sawFinal) interims = [];
    };

    instance.onerror = (event: SpeechRecognitionErrorEventLike) => {
      lastEventAt = now();
      const code = mapRecognitionError(event.error);
      if (code === null) return; // no-speech/aborted: the restart loop resumes.
      if (stoppedByUser && status !== 'listening') return; // User already stopped.
      stoppedByUser = true;
      clearWatchdog();
      if (restartHandle !== null) {
        clearTimer(restartHandle);
        restartHandle = null;
      }
      teardownRecognition();
      setStatus('error', code);
    };

    instance.onend = () => {
      lastEventAt = now();
      clearWatchdog();
      if (stoppedByUser) {
        recognition = null;
        return;
      }
      // Chrome ends sessions on its own — silence, timeouts, and even
      // periodically during continuous speech. Restart unless asked to stop.
      // A restart that produced no speech at all counts toward the quiet
      // budget; a dead mic cannot loop forever.
      const producedSpeech = finalsSinceLastRestart > 0 || interims.some(Boolean);
      if (!producedSpeech) {
        // Chrome for Android ends broken sessions almost immediately (onend
        // right after start, no results). Four of those in a row means the
        // recognizer cannot hear anything: give up now instead of looping
        // through the much larger quiet budget while the UI says "Listening".
        if (now() - sessionStartedAt < rapidEmptyMs) {
          rapidEmptyRestarts += 1;
          if (rapidEmptyRestarts >= maxRapidEmptyRestarts) {
            stoppedByUser = true;
            teardownRecognition();
            setStatus('error', 'silent-session');
            return;
          }
        } else {
          rapidEmptyRestarts = 0;
        }
        quietRestarts += 1;
        if (quietRestarts >= maxQuietRestarts) {
          stoppedByUser = true;
          teardownRecognition();
          setStatus('error', 'silent-session');
          return;
        }
      } else {
        quietRestarts = 0;
        rapidEmptyRestarts = 0;
      }
      restartHandle = setTimer(() => {
        restartHandle = null;
        finalsSinceLastRestart = 0;
        if (stoppedByUser || status !== 'listening') return;
        teardownRecognition();
        spawn();
      }, restartDelayMs);
    };

    recognition = instance;
    try {
      instance.start();
    } catch {
      // start() throws when called twice or without a user gesture.
      stoppedByUser = true;
      setStatus('error', 'start-failed');
      return;
    }
    lastEventAt = now();
    sessionStartedAt = lastEventAt;
    armWatchdog();
  };

  return {
    start() {
      if (status === 'listening') return;
      stoppedByUser = false;
      sessionFinals = [];
      interims = [];
      confidences = [];
      quietRestarts = 0;
      rapidEmptyRestarts = 0;
      finalsSinceLastRestart = 0;
      watchdogRestarts = 0;
      setStatus('listening');
      spawn();
    },
    stop() {
      stoppedByUser = true;
      clearWatchdog();
      if (restartHandle !== null) {
        clearTimer(restartHandle);
        restartHandle = null;
      }
      const current = recognition;
      recognition = null;
      if (current) {
        current.onend = null;
        try {
          // stop() (not abort) so the trailing utterance still finalizes;
          // the onend handler is detached so no restart fires.
          current.stop();
        } catch {
          try {
            current.abort();
          } catch {
            // Nothing left to clean up.
          }
        }
      }
      setStatus('idle');
    },
    destroy() {
      stoppedByUser = true;
      clearWatchdog();
      if (restartHandle !== null) {
        clearTimer(restartHandle);
        restartHandle = null;
      }
      teardownRecognition();
      setStatus('idle');
    },
    isListening() {
      return status === 'listening';
    },
    confidenceStats() {
      if (confidences.length === 0) return { min: null, mean: null, count: 0 };
      const min = Math.min(...confidences);
      const mean = confidences.reduce((sum, c) => sum + c, 0) / confidences.length;
      return { min, mean, count: confidences.length };
    },
  };
}

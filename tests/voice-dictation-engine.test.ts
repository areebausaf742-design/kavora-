/**
 * Dictation engine mechanics evaluation.
 *
 * The recognizer is a scripted fake, so these tests pin the behaviours the
 * browser research says are mandatory and easy to get wrong:
 *   - results iterated from event.resultIndex (cumulative results never
 *     duplicate finalized text),
 *   - the onend restart loop (Chrome ends sessions on its own),
 *   - the quiet-restart budget (a dead mic cannot loop forever),
 *   - error mapping and user-stop semantics,
 *   - interim captions and confidence tracking.
 */
import { describe, expect, it } from 'vitest';
import {
  createDictationEngine,
  mapRecognitionError,
  type SpeechRecognitionErrorEventLike,
  type SpeechRecognitionEventLike,
  type SpeechRecognitionLike,
} from '@/features/voice/dictation/dictation-engine';

/** A controllable fake of the browser's SpeechRecognition. */
class FakeRecognition implements SpeechRecognitionLike {
  continuous = false;
  interimResults = false;
  lang = '';
  maxAlternatives = 1;
  started = false;
  stopped = 0;
  aborted = 0;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null = null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null = null;
  onend: (() => void) | null = null;

  start(): void {
    this.started = true;
  }
  stop(): void {
    this.stopped += 1;
  }
  abort(): void {
    this.aborted += 1;
  }

  /** Deliver a cumulative-results event from `resultIndex`. */
  emitResults(
    resultIndex: number,
    results: Array<{ transcript: string; confidence: number; isFinal: boolean }>,
  ): void {
    this.onresult?.({
      resultIndex,
      results: results.map((result, offset) => ({
        isFinal: result.isFinal,
        length: 1,
        0: { transcript: result.transcript, confidence: result.confidence },
        [offset]: { transcript: result.transcript, confidence: result.confidence },
      })) as unknown as SpeechRecognitionEventLike['results'],
    });
  }
  emitError(error: string): void {
    this.onerror?.({ error });
  }
  emitEnd(): void {
    this.onend?.();
  }
}

interface Harness {
  engine: ReturnType<typeof createDictationEngine>;
  instances: FakeRecognition[];
  interims: string[];
  finals: Array<{ text: string; confidence: number }>;
  statuses: Array<{ status: string; code?: string }>;
  runTimers: () => void;
  /** Move the fake clock forward without running timers. */
  advance: (ms: number) => void;
}

function createHarness(
  overrides: Partial<Parameters<typeof createDictationEngine>[0]> = {},
): Harness {
  const instances: FakeRecognition[] = [];
  const interims: string[] = [];
  const finals: Array<{ text: string; confidence: number }> = [];
  const statuses: Array<{ status: string; code?: string }> = [];
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  let clock = 0;

  class TrackedRecognition extends FakeRecognition {
    constructor() {
      super();
      instances.push(this);
    }
  }

  const engine = createDictationEngine({
    getCtor: () => TrackedRecognition as unknown as new () => SpeechRecognitionLike,
    getLanguage: () => 'en-IN',
    now: () => clock,
    setTimer: (callback) => {
      const id = nextTimer++;
      timers.set(id, callback as () => void);
      return id;
    },
    clearTimer: (handle) => {
      timers.delete(handle as number);
    },
    restartDelayMs: 100,
    watchdogMs: 15_000,
    maxQuietRestarts: 3,
    onInterim: (text) => interims.push(text),
    onFinal: (text, confidence) => finals.push({ text, confidence }),
    onStatus: (status, code) => statuses.push({ status, code }),
    ...overrides,
  });

  const runTimers = () => {
    const pending = [...timers.entries()];
    timers.clear();
    clock += 100;
    for (const [, callback] of pending) callback();
  };

  const advance = (ms: number) => {
    clock += ms;
  };

  return { engine, instances, interims, finals, statuses, runTimers, advance };
}

const listeningStatuses = (statuses: Harness['statuses']) =>
  statuses.filter((entry) => entry.status === 'listening').length;

describe('recognition mechanics', () => {
  it('starts a continuous session with interim results in the resolved language', () => {
    const h = createHarness();
    h.engine.start();
    const instance = h.instances[0];
    expect(instance).toBeDefined();
    expect(instance.continuous).toBe(true);
    expect(instance.interimResults).toBe(true);
    expect(instance.lang).toBe('en-IN');
    expect(instance.started).toBe(true);
    expect(h.engine.isListening()).toBe(true);
  });

  it('iterates results from resultIndex so cumulative results never duplicate', () => {
    const h = createHarness();
    h.engine.start();
    const instance = h.instances[0];
    // Chrome's results array is cumulative: index 0 finalizes first, then a
    // later event re-lists it at index 0 alongside the new final at index 1.
    instance.emitResults(0, [{ transcript: 'first segment', confidence: 0.9, isFinal: true }]);
    instance.emitResults(1, [
      { transcript: 'first segment', confidence: 0.9, isFinal: true },
      { transcript: 'second segment', confidence: 0.85, isFinal: true },
    ]);
    expect(h.finals.map((f) => f.text)).toEqual(['first segment', 'second segment']);
    expect(h.interims.at(-1)).toBe('first segment second segment');
  });

  it('exposes interim captions while the recognizer is still settling', () => {
    const h = createHarness();
    h.engine.start();
    h.instances[0].emitResults(0, [{ transcript: 'hello wor', confidence: 0.5, isFinal: false }]);
    expect(h.interims.at(-1)).toBe('hello wor');
  });

  it('tracks session confidence', () => {
    const h = createHarness();
    h.engine.start();
    const instance = h.instances[0];
    instance.emitResults(0, [{ transcript: 'one', confidence: 0.9, isFinal: true }]);
    instance.emitResults(1, [
      { transcript: 'one', confidence: 0.9, isFinal: true },
      { transcript: 'two', confidence: 0.4, isFinal: true },
    ]);
    expect(h.engine.confidenceStats()).toEqual({ min: 0.4, mean: 0.65, count: 2 });
  });

  it('auto-restarts when Chrome ends the session on its own', () => {
    const h = createHarness();
    h.engine.start();
    h.instances[0].emitResults(0, [{ transcript: 'talking', confidence: 0.9, isFinal: true }]);
    h.instances[0].emitEnd();
    expect(h.instances).toHaveLength(1);
    h.runTimers();
    expect(h.instances).toHaveLength(2);
    expect(h.instances[1].started).toBe(true);
    expect(h.engine.isListening()).toBe(true);
    expect(listeningStatuses(h.statuses)).toBe(1); // no false status churn
  });

  it('declares a silent session after the quiet-restart budget', () => {
    const h = createHarness();
    h.engine.start();
    for (let i = 0; i < 4; i += 1) {
      h.instances.at(-1)?.emitEnd();
      h.runTimers();
    }
    const last = h.statuses.at(-1);
    expect(last?.status).toBe('error');
    expect(last?.code).toBe('silent-session');
    expect(h.engine.isListening()).toBe(false);
  });

  it('user stop does not restart and does not fire error statuses', () => {
    const h = createHarness();
    h.engine.start();
    h.engine.stop();
    expect(h.instances[0].stopped).toBe(1);
    h.runTimers();
    expect(h.instances).toHaveLength(1);
    expect(h.engine.isListening()).toBe(false);
    expect(h.statuses.at(-1)).toEqual({ status: 'idle' });
  });

  it('maps recognizer errors and stops on unrecoverable ones', () => {
    expect(mapRecognitionError('not-allowed')).toBe('permission');
    expect(mapRecognitionError('audio-capture')).toBe('microphone');
    expect(mapRecognitionError('network')).toBe('network');
    expect(mapRecognitionError('language-not-supported')).toBe('language');
    expect(mapRecognitionError('no-speech')).toBeNull();
    expect(mapRecognitionError('aborted')).toBeNull();

    const h = createHarness();
    h.engine.start();
    h.instances[0].emitError('not-allowed');
    expect(h.statuses.at(-1)).toEqual({ status: 'error', code: 'permission' });
    // No restart is scheduled after a permission failure.
    h.runTimers();
    expect(h.instances).toHaveLength(1);
  });

  it('no-speech errors are recoverable and do not end the session', () => {
    const h = createHarness();
    h.engine.start();
    h.instances[0].emitError('no-speech');
    expect(h.engine.isListening()).toBe(true);
    h.instances[0].emitEnd();
    h.runTimers();
    expect(h.instances).toHaveLength(2);
  });

  it('destroy tears everything down', () => {
    const h = createHarness();
    h.engine.start();
    h.engine.destroy();
    expect(h.engine.isListening()).toBe(false);
    h.runTimers();
    expect(h.instances).toHaveLength(1);
  });

  it('restarts continue working after real speech resets the quiet budget', () => {
    const h = createHarness();
    h.engine.start();
    // Two quiet restarts, then speech, then more quiet restarts: the budget
    // resets on speech, so the session survives.
    h.instances[0].emitEnd();
    h.runTimers();
    h.instances[1].emitEnd();
    h.runTimers();
    h.instances[2].emitResults(0, [{ transcript: 'hello', confidence: 0.9, isFinal: true }]);
    h.instances[2].emitEnd();
    h.runTimers();
    expect(h.instances).toHaveLength(4);
    expect(h.engine.isListening()).toBe(true);
  });

  it('keeps the watchdog armed across watchdog restarts so silent death still errors', () => {
    // Regression: the first watchdog restart used to leave watchdogActive
    // stuck true, silently disarming the watchdog for every later session —
    // the UI then sat in a fake "Listening" state forever after one silent
    // death (the reported mobile bug). With the watchdog re-armed, repeated
    // silent windows walk the restart budget and end in a typed error.
    const h = createHarness();
    h.engine.start();
    for (let i = 0; i < 700 && h.statuses.at(-1)?.status !== 'error'; i += 1) {
      h.runTimers(); // each tick advances the clock 100ms; a window is 15s
    }
    expect(h.instances).toHaveLength(4); // initial session + 3 watchdog restarts
    expect(h.statuses.at(-1)).toEqual({ status: 'error', code: 'silent-session' });
    expect(h.engine.isListening()).toBe(false);
  });

  it('gives up quickly when the recognizer ends immediately without hearing anything', () => {
    // Chrome for Android's broken-session signature: onend fires right after
    // start, no results, forever. Four of those must surface an error instead
    // of looping through the much larger quiet budget while claiming to listen.
    const h = createHarness({ maxQuietRestarts: 40 });
    h.engine.start();
    for (let i = 0; i < 4; i += 1) {
      h.instances.at(-1)?.emitEnd();
      h.runTimers();
    }
    expect(h.statuses.at(-1)).toEqual({ status: 'error', code: 'silent-session' });
    expect(h.instances).toHaveLength(4);
    expect(h.engine.isListening()).toBe(false);
  });

  it('does not give up on slow quiet endings (healthy silence is not a broken mic)', () => {
    const h = createHarness({ maxQuietRestarts: 40 });
    h.engine.start();
    // Each cycle outlives the rapid-empty window, as Chrome does when it
    // ends a session after a long stretch of silence.
    for (let i = 0; i < 6; i += 1) {
      h.advance(5_000);
      h.instances.at(-1)?.emitEnd();
      h.runTimers();
    }
    expect(h.engine.isListening()).toBe(true);
    expect(h.statuses.at(-1)?.status).toBe('listening');
  });

  it('surfaces language-not-supported as a fatal error instead of looping', () => {
    const h = createHarness();
    h.engine.start();
    h.instances[0].emitError('language-not-supported');
    expect(h.statuses.at(-1)).toEqual({ status: 'error', code: 'language' });
    h.runTimers();
    expect(h.instances).toHaveLength(1);
    expect(h.engine.isListening()).toBe(false);
  });
});

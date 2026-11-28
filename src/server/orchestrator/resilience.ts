export class CircuitOpenError extends Error {}
export class TokenBudgetError extends Error {}
export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

/** One probe per provider; generation checks prevent stale concurrent calls closing a new circuit. */
export class CircuitBreaker {
  private entries = new Map<
    string,
    { state: CircuitState; failures: number; openedAt: number; probe: boolean; generation: number }
  >();
  constructor(
    readonly threshold = 3,
    readonly cooldownMs = 30_000,
    private now = Date.now,
  ) {
    if (
      !Number.isInteger(threshold) ||
      threshold < 1 ||
      !Number.isFinite(cooldownMs) ||
      cooldownMs < 0
    )
      throw new RangeError('Invalid circuit configuration');
  }
  private entry(provider: string) {
    let entry = this.entries.get(provider);
    if (!entry) {
      entry = { state: 'CLOSED', failures: 0, openedAt: 0, probe: false, generation: 0 };
      this.entries.set(provider, entry);
    }
    if (entry.state === 'OPEN' && this.now() - entry.openedAt >= this.cooldownMs)
      entry.state = 'HALF_OPEN';
    return entry;
  }
  health() {
    return Object.fromEntries(
      [...this.entries.keys()].map((key) => {
        const e = this.entry(key);
        return [
          key,
          {
            state: e.state,
            failures: e.failures,
            retryAt: e.state === 'CLOSED' ? null : e.openedAt + this.cooldownMs,
          },
        ];
      }),
    );
  }
  async execute<T>(
    provider: string,
    operation: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    signal?.throwIfAborted();
    const e = this.entry(provider);
    if (e.state === 'OPEN' || e.probe) throw new CircuitOpenError('Provider circuit unavailable');
    const generation = e.generation;
    const probe = e.state === 'HALF_OPEN';
    if (probe) e.probe = true;
    try {
      const result = await operation();
      if (generation === e.generation) {
        e.state = 'CLOSED';
        e.failures = 0;
      }
      return result;
    } catch (error) {
      if (!signal?.aborted && generation === e.generation) {
        e.failures++;
        if (probe || e.failures >= this.threshold) {
          e.state = 'OPEN';
          e.openedAt = this.now();
          e.generation++;
        }
      }
      throw error;
    } finally {
      if (probe) e.probe = false;
    }
  }
}

export function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
}

export async function retry<T>(
  operation: (attempt: number) => Promise<T>,
  options: {
    retries?: number;
    baseMs?: number;
    maxMs?: number;
    signal?: AbortSignal;
    random?: () => number;
    sleep?: typeof abortableDelay;
    shouldRetry?: (error: unknown) => boolean;
  } = {},
): Promise<T> {
  const {
    retries = 2,
    baseMs = 100,
    maxMs = 2000,
    signal,
    random = Math.random,
    sleep = abortableDelay,
  } = options;
  if (
    !Number.isInteger(retries) ||
    retries < 0 ||
    retries > 10 ||
    !Number.isFinite(baseMs) ||
    baseMs < 0 ||
    !Number.isFinite(maxMs) ||
    maxMs < 0
  )
    throw new RangeError('Invalid retry configuration');
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try {
      return await operation(attempt);
    } catch (error) {
      signal?.throwIfAborted();
      if (
        attempt >= retries ||
        error instanceof CircuitOpenError ||
        error instanceof TokenBudgetError ||
        options.shouldRetry?.(error) === false
      )
        throw error;
      await sleep(
        Math.floor(Math.min(maxMs, baseMs * 2 ** attempt) * (0.5 + random() * 0.5)),
        signal,
      );
    }
  }
}

/** Reserve before dispatch, including retries. Failed attempts retain their reservation conservatively. */
export class TokenBudgetGuard {
  private reserved = 0;
  constructor(
    readonly perRequest: number,
    readonly perPipeline: number,
  ) {
    if (![perRequest, perPipeline].every((n) => Number.isSafeInteger(n) && n > 0))
      throw new RangeError('Invalid token ceilings');
  }
  reserve(tokens: number) {
    if (
      !Number.isSafeInteger(tokens) ||
      tokens < 0 ||
      tokens > this.perRequest ||
      this.reserved + tokens > this.perPipeline
    )
      throw new TokenBudgetError('Token ceiling exceeded');
    this.reserved += tokens;
    let settled = false;
    return (actual: number) => {
      if (settled || !Number.isSafeInteger(actual) || actual < 0 || actual > tokens)
        throw new TokenBudgetError('Invalid provider token accounting');
      settled = true;
      this.reserved -= tokens - actual;
    };
  }
  get consumedOrReserved() {
    return this.reserved;
  }
}

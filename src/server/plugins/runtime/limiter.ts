/**
 * Bounded concurrency primitives.
 *
 * Two independent admission gates apply to every tool call:
 *  - per owner (a single account cannot monopolise the process),
 *  - per provider (a slow provider cannot starve the others).
 *
 * A step must hold both. Acquisition always resolves in a consistent order
 * (owner → provider) so a large plan cannot deadlock against itself. Waiters are
 * FIFO and abort-aware: a cancelled request never leaves a lease behind.
 */
export interface SemaphoreOptions {
  limit: number;
  now?: () => number;
}

interface Waiter {
  resolve: (release: () => void) => void;
  reject: (error: unknown) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
  enqueuedAt: number;
}

export class Semaphore {
  readonly limit: number;
  private active = 0;
  private queue: Waiter[] = [];
  private now: () => number;
  /** Peak observed concurrency — used by performance tests, not for policy. */
  peak = 0;

  constructor(options: SemaphoreOptions) {
    if (!Number.isInteger(options.limit) || options.limit < 1) {
      throw new RangeError('Semaphore limit must be a positive integer');
    }
    this.limit = options.limit;
    this.now = options.now ?? (() => Date.now());
  }

  get activeCount(): number {
    return this.active;
  }

  get queuedCount(): number {
    return this.queue.length;
  }

  acquire(signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted();
    if (this.active < this.limit) {
      this.active++;
      this.peak = Math.max(this.peak, this.active);
      return Promise.resolve(this.makeRelease());
    }
    return new Promise<() => void>((resolve, reject) => {
      const waiter: Waiter = { resolve, reject, signal, enqueuedAt: this.now() };
      if (signal) {
        waiter.onAbort = () => {
          const index = this.queue.indexOf(waiter);
          if (index >= 0) this.queue.splice(index, 1);
          reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        };
        signal.addEventListener('abort', waiter.onAbort, { once: true });
      }
      this.queue.push(waiter);
    });
  }

  private makeRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
      this.drain();
    };
  }

  private drain(): void {
    while (this.active < this.limit && this.queue.length > 0) {
      const waiter = this.queue.shift()!;
      if (waiter.signal?.aborted) {
        if (waiter.onAbort) waiter.signal.removeEventListener('abort', waiter.onAbort);
        waiter.reject(waiter.signal.reason ?? new DOMException('Aborted', 'AbortError'));
        continue;
      }
      if (waiter.signal && waiter.onAbort) {
        waiter.signal.removeEventListener('abort', waiter.onAbort);
      }
      this.active++;
      this.peak = Math.max(this.peak, this.active);
      waiter.resolve(this.makeRelease());
    }
  }

  /** Reject every waiter (used on shutdown). */
  abortAll(reason: unknown): void {
    const waiters = this.queue.splice(0);
    for (const waiter of waiters) {
      if (waiter.signal && waiter.onAbort) waiter.signal.removeEventListener('abort', waiter.onAbort);
      waiter.reject(reason);
    }
  }
}

export interface ConcurrencyGateOptions {
  perOwner: number;
  perProvider: number;
  now?: () => number;
}

/**
 * Combined owner + provider gate. Provider semaphores are created lazily and
 * bounded in number so a request stream cannot grow the map without limit.
 */
export class ConcurrencyGate {
  private owners = new Map<string, Semaphore>();
  private providers = new Map<string, Semaphore>();
  private readonly maxProviderKeys = 64;

  constructor(private options: ConcurrencyGateOptions) {
    if (options.perOwner < 1 || options.perProvider < 1) {
      throw new RangeError('Concurrency limits must be positive');
    }
  }

  private ownerSemaphore(ownerId: string): Semaphore {
    let semaphore = this.owners.get(ownerId);
    if (!semaphore) {
      semaphore = new Semaphore({ limit: this.options.perOwner, now: this.options.now });
      this.owners.set(ownerId, semaphore);
    }
    return semaphore;
  }

  private providerSemaphore(providerId: string): Semaphore {
    let semaphore = this.providers.get(providerId);
    if (!semaphore) {
      if (this.providers.size >= this.maxProviderKeys) {
        // Evict only idle semaphores; never drop one with active leases.
        for (const [key, candidate] of this.providers) {
          if (candidate.activeCount === 0 && candidate.queuedCount === 0) {
            this.providers.delete(key);
            break;
          }
        }
      }
      semaphore = new Semaphore({ limit: this.options.perProvider, now: this.options.now });
      this.providers.set(providerId, semaphore);
    }
    return semaphore;
  }

  /** Acquire both gates, in a fixed order, and return a single release. */
  async acquire(
    ownerId: string,
    providerId: string,
    signal?: AbortSignal,
  ): Promise<() => void> {
    const ownerRelease = await this.ownerSemaphore(ownerId).acquire(signal);
    let providerRelease: () => void;
    try {
      providerRelease = await this.providerSemaphore(providerId).acquire(signal);
    } catch (error) {
      ownerRelease();
      throw error;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      providerRelease();
      ownerRelease();
    };
  }

  /** Diagnostics for tests: observed peak concurrency per provider. */
  peaks(): { owners: Record<string, number>; providers: Record<string, number> } {
    return {
      owners: Object.fromEntries([...this.owners].map(([key, s]) => [key, s.peak])),
      providers: Object.fromEntries([...this.providers].map(([key, s]) => [key, s.peak])),
    };
  }

  reset(): void {
    this.owners.clear();
    this.providers.clear();
  }
}

/**
 * Run `items` with at most `limit` in flight, preserving input order in the
 * result. Rejections are returned as values so one failure never cancels the
 * batch (partial results are a product requirement, not an accident).
 */
export async function parallelMap<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T, index: number) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let cursor = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length || 1));
  const workers = Array.from({ length: workerCount }, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      try {
        results[index] = { status: 'fulfilled', value: await run(items[index], index) };
      } catch (reason) {
        results[index] = { status: 'rejected', reason };
      }
    }
  });
  await Promise.all(workers);
  return results;
}

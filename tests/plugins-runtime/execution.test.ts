/**
 * Execution semantics: parallel reads, dependency ordering, retries, timeouts,
 * cancellation, partial failure preservation and per-owner/provider limits.
 *
 * Timings here are real (small) waits, not fabricated: the parallelism assertion
 * compares measured wall-clock time and the peak observed adapter concurrency.
 */
import { describe, expect, it, vi } from 'vitest';
import { executePlan, bindDependencyArgs } from '@/server/plugins/runtime/executor';
import { ConcurrencyGate, Semaphore, parallelMap } from '@/server/plugins/runtime/limiter';
import { ExecutionTracer } from '@/server/plugins/runtime/tracing';
import { DEFAULT_EXECUTION_LIMITS } from '@/server/plugins/runtime/orchestrator';
import type {
  ExecutionPlan,
  ExecutionPlanStep,
  PluginProviderAdapter,
} from '@/server/plugins/contracts';
import { FakeAdapter, OWNER_A, connection } from './fixtures';

function step(overrides: Partial<ExecutionPlanStep> & { id: string }): ExecutionPlanStep {
  return {
    providerId: 'github',
    connectionId: 'c1',
    toolName: `tool.${overrides.id}`,
    label: overrides.id,
    args: {},
    riskClass: 'read',
    requiresApproval: false,
    capabilities: ['repo.read'],
    dependsOn: [],
    ...overrides,
  };
}

function plan(steps: ExecutionPlanStep[], stages: string[][]): ExecutionPlan {
  return {
    planId: 'p',
    traceId: 't',
    intent: 'test',
    steps,
    stages,
    needsClarification: false,
    rejected: [],
    createdAt: new Date(0).toISOString(),
  };
}

function deps(
  adapter: PluginProviderAdapter,
  overrides: Partial<Parameters<typeof executePlan>[1]> = {},
) {
  return {
    owner: { ownerId: OWNER_A, requestId: 'req' },
    adapters: new Map([[adapter.providerId, adapter]]),
    connections: new Map([['c1', connection({ connectionId: 'c1' })]]),
    gate: new ConcurrencyGate({ perOwner: 6, perProvider: 4 }),
    limits: { ...DEFAULT_EXECUTION_LIMITS },
    tracer: new ExecutionTracer('trace'),
    getCredential: async () => ({ ok: true as const, credential: { credentialHandle: 'h' } }),
    ...overrides,
  };
}

describe('executePlan', () => {
  it('runs independent read-only steps concurrently', async () => {
    const adapter = new FakeAdapter({ latencyMs: 60 });
    const run = plan([step({ id: 'a' }), step({ id: 'b' }), step({ id: 'c' })], [['a', 'b', 'c']]);
    const started = Date.now();
    const outcome = await executePlan(run, deps(adapter));
    const elapsed = Date.now() - started;

    expect(outcome.succeeded).toBe(3);
    expect(adapter.peakConcurrency).toBe(3);
    // Three 60 ms calls in parallel must be far below the 180 ms serial cost.
    expect(elapsed).toBeLessThan(150);
  });

  it('serializes dependent steps and binds the dependency value', async () => {
    const adapter = new FakeAdapter({
      onInvoke: async (input) => {
        if (input.toolName === 'tool.a') return { ok: true, output: { data: { number: 42 } } };
        return { ok: true, output: { data: { received: input.args.issue } } };
      },
    });
    const run = plan(
      [step({ id: 'a' }), step({ id: 'b', dependsOn: ['a'], args: { issue: '${tool.a}' } })],
      [['a'], ['b']],
    );
    const outcome = await executePlan(run, deps(adapter));
    expect(outcome.succeeded).toBe(2);
    const second = adapter.invocations.find((record) => record.toolName === 'tool.b')!;
    expect(second.args.issue).toBe(42);
    expect(second.startedAt).toBeGreaterThanOrEqual(
      adapter.invocations.find((record) => record.toolName === 'tool.a')!.endedAt!,
    );
  });

  it('skips a dependent step when its dependency fails', async () => {
    const adapter = new FakeAdapter({
      onInvoke: async (input) =>
        input.toolName === 'tool.a'
          ? {
              ok: false,
              error: { code: 'PROVIDER_UNAVAILABLE', message: 'down', retryable: false },
            }
          : { ok: true, output: { data: {} } },
    });
    const run = plan([step({ id: 'a' }), step({ id: 'b', dependsOn: ['a'] })], [['a'], ['b']]);
    const outcome = await executePlan(run, deps(adapter));
    expect(outcome.failed).toBe(1);
    expect(outcome.skipped).toBe(1);
    expect(adapter.invocations.some((record) => record.toolName === 'tool.b')).toBe(false);
    expect(outcome.errors.map((error) => error.code)).toContain('DEPENDENCY_FAILED');
  });

  it('retries a retryable failure and reports the attempt count', async () => {
    let calls = 0;
    const adapter = new FakeAdapter({
      onInvoke: async () => {
        calls++;
        if (calls === 1) {
          return {
            ok: false,
            error: { code: 'RATE_LIMITED', message: 'slow down', retryable: true },
          };
        }
        return { ok: true, output: { data: { ok: true } } };
      },
    });
    const run = plan([step({ id: 'a' })], [['a']]);
    const outcome = await executePlan(run, deps(adapter));
    const result = outcome.results.get('a')!;
    expect(result.ok).toBe(true);
    expect(result.attempts).toBe(2);
  });

  it('does not retry a non-retryable error', async () => {
    const adapter = new FakeAdapter({
      onInvoke: async () => ({
        ok: false,
        error: { code: 'INSUFFICIENT_SCOPE', message: 'no scope', retryable: true },
      }),
    });
    const run = plan([step({ id: 'a' })], [['a']]);
    const outcome = await executePlan(run, deps(adapter));
    expect(adapter.invocations).toHaveLength(1);
    expect(outcome.results.get('a')!.attempts).toBe(1);
  });

  it('times out a slow provider call and reports TIMEOUT', async () => {
    const adapter = new FakeAdapter({ latencyMs: 400 });
    const run = plan([step({ id: 'a' })], [['a']]);
    const outcome = await executePlan(
      run,
      deps(adapter, {
        limits: { ...DEFAULT_EXECUTION_LIMITS, stepTimeoutMs: 80, maxRetries: 0 },
      }),
    );
    expect(outcome.failed).toBe(1);
    expect(outcome.errors.map((error) => error.code)).toContain('TIMEOUT');
  });

  it('cancels promptly and preserves completed results', async () => {
    const controller = new AbortController();
    const adapter = new FakeAdapter({
      onInvoke: async (input) => {
        if (input.toolName === 'tool.a') return { ok: true, output: { data: { ok: 1 } } };
        await new Promise((resolve) => setTimeout(resolve, 5_000));
        return { ok: true, output: { data: { late: true } } };
      },
    });
    const run = plan([step({ id: 'a' }), step({ id: 'b' })], [['a'], ['b']]);
    setTimeout(() => controller.abort(), 80);
    const started = Date.now();
    const outcome = await executePlan(run, deps(adapter, { signal: controller.signal }));
    expect(Date.now() - started).toBeLessThan(1_500);
    expect(outcome.results.get('a')?.ok).toBe(true);
    expect(outcome.cancelled).toBe(true);
    expect(outcome.skipped + outcome.failed).toBeGreaterThanOrEqual(1);
  });

  it('keeps partial results when one of two parallel steps fails', async () => {
    const adapter = new FakeAdapter({
      onInvoke: async (input) =>
        input.toolName === 'tool.b'
          ? { ok: false, error: { code: 'TOOL_EXECUTION_FAILED', message: 'x', retryable: false } }
          : { ok: true, output: { data: { ok: 1 } } },
    });
    const run = plan([step({ id: 'a' }), step({ id: 'b' })], [['a', 'b']]);
    const outcome = await executePlan(run, deps(adapter));
    expect(outcome.succeeded).toBe(1);
    expect(outcome.failed).toBe(1);
    expect(outcome.results.get('a')?.ok).toBe(true);
  });

  it('enforces the output size cap', async () => {
    const adapter = new FakeAdapter({
      onInvoke: async () => ({ ok: true, output: { data: { big: 'x'.repeat(5_000) } } }),
    });
    const outcome = await executePlan(
      plan([step({ id: 'a' })], [['a']]),
      deps(adapter, { limits: { ...DEFAULT_EXECUTION_LIMITS, maxToolOutputBytes: 1_000 } }),
    );
    expect(outcome.errors.map((error) => error.code)).toContain('OUTPUT_TOO_LARGE');
  });

  it('does not leak an adapter exception into the result', async () => {
    const adapter = new FakeAdapter({ throwOnInvoke: true });
    const outcome = await executePlan(
      plan([step({ id: 'a' })], [['a']]),
      deps(adapter, { limits: { ...DEFAULT_EXECUTION_LIMITS, maxRetries: 0 } }),
    );
    const error = outcome.results.get('a')!.error!;
    expect(error.code).toBe('TOOL_EXECUTION_FAILED');
    expect(JSON.stringify(error)).not.toContain('boom');
  });

  it('fails closed when no adapter or connection exists', async () => {
    const adapter = new FakeAdapter({ providerId: 'linear' });
    const outcome = await executePlan(plan([step({ id: 'a' })], [['a']]), deps(adapter));
    expect(outcome.results.get('a')!.error?.code).toBe('ADAPTER_UNAVAILABLE');
  });
});

describe('concurrency limits', () => {
  it('Semaphore never exceeds its limit', async () => {
    const semaphore = new Semaphore({ limit: 2 });
    let active = 0;
    let peak = 0;
    await Promise.all(
      Array.from({ length: 10 }, async () => {
        const release = await semaphore.acquire();
        active++;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active--;
        release();
      }),
    );
    expect(peak).toBe(2);
    expect(semaphore.activeCount).toBe(0);
    expect(semaphore.queuedCount).toBe(0);
  });

  it('Semaphore releases a lease when the waiter aborts', async () => {
    const semaphore = new Semaphore({ limit: 1 });
    const release = await semaphore.acquire();
    const controller = new AbortController();
    const waiting = semaphore.acquire(controller.signal);
    controller.abort();
    await expect(waiting).rejects.toBeTruthy();
    expect(semaphore.queuedCount).toBe(0);
    release();
    // The freed slot is immediately available.
    const again = await semaphore.acquire();
    again();
  });

  it('respects a per-provider ceiling across parallel stages', async () => {
    const adapter = new FakeAdapter({ latencyMs: 30 });
    const gate = new ConcurrencyGate({ perOwner: 8, perProvider: 2 });
    const run = plan(
      [step({ id: 'a' }), step({ id: 'b' }), step({ id: 'c' }), step({ id: 'd' })],
      [['a', 'b', 'c', 'd']],
    );
    await executePlan(run, deps(adapter, { gate }));
    expect(adapter.peakConcurrency).toBe(2);
  });

  it('respects a per-owner ceiling across concurrent runs of the same owner', async () => {
    const adapter = new FakeAdapter({ latencyMs: 30 });
    const gate = new ConcurrencyGate({ perOwner: 2, perProvider: 8 });
    const makeRun = (prefix: string) =>
      plan(
        [step({ id: `${prefix}1` }), step({ id: `${prefix}2` }), step({ id: `${prefix}3` })],
        [[`${prefix}1`, `${prefix}2`, `${prefix}3`]],
      );
    await Promise.all([
      executePlan(makeRun('x'), deps(adapter, { gate })),
      executePlan(makeRun('y'), deps(adapter, { gate })),
    ]);
    expect(adapter.peakConcurrency).toBeLessThanOrEqual(2);
  });

  it('parallelMap preserves order and isolates rejections', async () => {
    const results = await parallelMap([1, 2, 3, 4], 2, async (value) => {
      if (value === 3) throw new Error('nope');
      return value * 2;
    });
    expect(results.map((entry) => entry.status)).toEqual([
      'fulfilled',
      'fulfilled',
      'rejected',
      'fulfilled',
    ]);
  });
});

describe('bindDependencyArgs', () => {
  it('binds only scalar placeholders and leaves the rest untouched', () => {
    const bound = bindDependencyArgs(
      { issue: '${tool.a}', note: 'literal', nested: '${missing}' },
      new Map([['tool.a', 7]]),
    );
    expect(bound).toEqual({ issue: 7, note: 'literal', nested: '${missing}' });
  });

  it('refuses to bind an object into a scalar argument', () => {
    const bound = bindDependencyArgs({ issue: '${tool.a}' }, new Map([['tool.a', { evil: true }]]));
    expect(bound.issue).toBe('${tool.a}');
  });
});

describe('trace events', () => {
  it('emits typed step events without reasoning text', async () => {
    const events: unknown[] = [];
    const adapter = new FakeAdapter();
    const tracer = new ExecutionTracer('trace-xyz', (event) => events.push(event));
    await executePlan(plan([step({ id: 'a' })], [['a']]), deps(adapter, { tracer }));
    const stepEvents = (events as { type: string; phase?: string }[]).filter(
      (event) => event.type === 'step',
    );
    expect(stepEvents.map((event) => event.phase)).toEqual(['started', 'succeeded']);
    expect(JSON.stringify(events)).not.toMatch(/reasoning|thought|chain-of-thought/i);
  });

  it('isolates a throwing sink', async () => {
    const tracer = new ExecutionTracer('trace-throw', () => {
      throw new Error('sink exploded');
    });
    const adapter = new FakeAdapter();
    const outcome = await executePlan(
      plan([step({ id: 'a' })], [['a']]),
      deps(adapter, { tracer }),
    );
    expect(outcome.succeeded).toBe(1);
  });
});

describe('performance measurement', () => {
  it('records measured parallel vs serial wall-clock time', async () => {
    const latency = 40;
    const serial = new FakeAdapter({ latencyMs: latency });
    const serialStart = Date.now();
    await executePlan(plan([step({ id: 'a' }), step({ id: 'b' })], [['a'], ['b']]), deps(serial));
    const serialMs = Date.now() - serialStart;

    const parallel = new FakeAdapter({ latencyMs: latency });
    const parallelStart = Date.now();
    await executePlan(plan([step({ id: 'a' }), step({ id: 'b' })], [['a', 'b']]), deps(parallel));
    const parallelMs = Date.now() - parallelStart;

    // Reported in docs/plugins/ORCHESTRATION.md. Assert the direction, not a
    // precise ratio, so the assertion is not flaky on a loaded CI machine.
    expect(parallelMs).toBeLessThan(serialMs);
    expect(parallel.peakConcurrency).toBe(2);
    expect(serial.peakConcurrency).toBe(1);
  });
});

vi.setConfig({ testTimeout: 20_000 });

describe('executor contention and lease stress', () => {
  it('handles simultaneous plans, queued cancellation and fresh work without leaking shared leases', async () => {
    const gate = new ConcurrencyGate({ perOwner: 2, perProvider: 3 });
    const controllers = Array.from({ length: 24 }, () => new AbortController());
    const adapter = new FakeAdapter({ latencyMs: 3 });
    const runs = controllers.map((controller, index) =>
      executePlan(
        plan(
          Array.from({ length: 4 }, (_, n) => step({ id: `${index}-${n}` })),
          [Array.from({ length: 4 }, (_, n) => `${index}-${n}`)],
        ),
        deps(adapter, {
          owner: { ownerId: `owner-${index % 4}`, requestId: `stress-${index}` },
          connections: new Map([
            ['c1', connection({ connectionId: 'c1', ownerId: `owner-${index % 4}` })],
          ]),
          gate,
          signal: controller.signal,
          limits: { ...DEFAULT_EXECUTION_LIMITS, maxRetries: 0 },
        }),
      ),
    );
    for (let index = 0; index < 12; index++) controllers[index].abort();
    const settled = await Promise.allSettled(runs);
    for (const result of settled.slice(12)) {
      expect(result.status).toBe('fulfilled');
      if (result.status === 'fulfilled') expect(result.value.succeeded).toBe(4);
    }
    expect(adapter.peakConcurrency).toBeLessThanOrEqual(3);
    expect(Object.values(gate.peaks().owners).every((peak) => peak <= 2)).toBe(true);
    const probe = await executePlan(
      plan([step({ id: 'probe' })], [['probe']]),
      deps(adapter, { gate }),
    );
    expect(probe.succeeded).toBe(1);
    // Reacquiring all three provider slots proves cancelled waiters released
    // both the already-held owner lease and any provider lease they received.
    const releases = await Promise.all(
      [0, 1, 2].map((i) => gate.acquire(`probe-${i}`, 'github', AbortSignal.timeout(500))),
    );
    releases.forEach((release) => {
      release();
      release();
    });
  });

  it('exhausts retries under contention with exact attempt counts and reusable capacity', async () => {
    const adapter = new FakeAdapter({
      onInvoke: async () => ({
        ok: false,
        error: {
          code: 'PROVIDER_UNAVAILABLE',
          message: 'controlled outage',
          retryable: true,
        },
      }),
    });
    const gate = new ConcurrencyGate({ perOwner: 4, perProvider: 3 });
    const steps = Array.from({ length: 12 }, (_, n) => step({ id: `exhaust-${n}` }));
    const outcome = await executePlan(
      plan(steps, [steps.map((s) => s.id)]),
      deps(adapter, { gate, limits: { ...DEFAULT_EXECUTION_LIMITS, maxRetries: 1 } }),
    );
    expect(outcome.failed).toBe(12);
    expect(
      [...outcome.results.values()].every(
        (result) => result.attempts === 2 && result.error?.code === 'PROVIDER_UNAVAILABLE',
      ),
    ).toBe(true);
    expect(adapter.invocations).toHaveLength(24);
    const release = await gate.acquire(OWNER_A, 'github', AbortSignal.timeout(500));
    release();
  });

  it('releases leases after many non-cooperative adapters time out', async () => {
    const adapter = new FakeAdapter({ onInvoke: () => new Promise(() => {}) });
    const gate = new ConcurrencyGate({ perOwner: 3, perProvider: 2 });
    const steps = Array.from({ length: 16 }, (_, n) => step({ id: `hang-${n}` }));
    const outcome = await executePlan(
      plan(steps, [steps.map((s) => s.id)]),
      deps(adapter, {
        gate,
        limits: { ...DEFAULT_EXECUTION_LIMITS, maxRetries: 0, stepTimeoutMs: 15 },
      }),
    );
    expect(outcome.failed).toBe(16);
    expect([...outcome.results.values()].every((result) => result.error?.code === 'TIMEOUT')).toBe(
      true,
    );
    const releases = await Promise.all(
      [0, 1].map((i) => gate.acquire(`probe-${i}`, 'github', AbortSignal.timeout(500))),
    );
    releases.forEach((release) => release());
  });
});

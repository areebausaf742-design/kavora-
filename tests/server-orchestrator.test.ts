// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  CircuitBreaker,
  CircuitOpenError,
  retry,
  TokenBudgetError,
  TokenBudgetGuard,
  abortableDelay,
} from '../src/server/orchestrator/resilience';
import {
  runWorkflow,
  TelemetryRecorder,
  validateWorkflow,
  type Workflow,
} from '../src/server/orchestrator/dag-runner';
import { POST } from '../src/app/api/workflows/execute/route';
import { GET } from '../src/app/api/telemetry/route';

const workflow = (): Workflow => ({
  perRequestTokens: 1000,
  perPipelineTokens: 4000,
  steps: [
    { id: 'root', dependsOn: [], provider: 'local', prompt: 'root', maxTokens: 10 },
    { id: 'left', dependsOn: ['root'], provider: 'local', prompt: 'left', maxTokens: 10 },
    { id: 'right', dependsOn: ['root'], provider: 'local', prompt: 'right', maxTokens: 10 },
    { id: 'join', dependsOn: ['left', 'right'], provider: 'local', prompt: 'join', maxTokens: 10 },
  ],
});
const post = (body: unknown) =>
  POST(
    new Request('http://example.test/api/workflows/execute', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  );

describe('server resilience', () => {
  it('transitions CLOSED → OPEN → HALF_OPEN → CLOSED, isolates providers and admits one probe', async () => {
    let now = 0;
    const breaker = new CircuitBreaker(2, 100, () => now);
    const fail = () => Promise.reject(new Error('down'));
    await expect(breaker.execute('a', fail)).rejects.toThrow('down');
    expect(breaker.health().a.state).toBe('CLOSED');
    await expect(breaker.execute('a', fail)).rejects.toThrow();
    expect(breaker.health().a.state).toBe('OPEN');
    await expect(breaker.execute('a', async () => 1)).rejects.toBeInstanceOf(CircuitOpenError);
    expect(await breaker.execute('b', async () => 2)).toBe(2);
    now = 100;
    expect(breaker.health().a.state).toBe('HALF_OPEN');
    let release!: () => void;
    const probe = breaker.execute(
      'a',
      () =>
        new Promise<void>((r) => {
          release = r;
        }),
    );
    await expect(breaker.execute('a', async () => 1)).rejects.toBeInstanceOf(CircuitOpenError);
    release();
    await probe;
    expect(breaker.health().a.state).toBe('CLOSED');
  });
  it('reopens failed probes and ignores stale successes', async () => {
    let now = 0;
    const b = new CircuitBreaker(1, 10, () => now);
    let release!: () => void;
    const stale = b.execute(
      'x',
      () =>
        new Promise<void>((r) => {
          release = r;
        }),
    );
    await expect(
      b.execute('x', async () => {
        throw Error('down');
      }),
    ).rejects.toThrow();
    release();
    await stale;
    expect(b.health().x.state).toBe('OPEN');
    now = 10;
    await expect(
      b.execute('x', async () => {
        throw Error('down');
      }),
    ).rejects.toThrow();
    expect(b.health().x.state).toBe('OPEN');
  });
  it('backs off exponentially with bounded jitter and cancels', async () => {
    const sleep = vi.fn(async (_ms: number, _signal?: AbortSignal) => {
      void _ms;
      void _signal;
    });
    const op = vi
      .fn()
      .mockRejectedValueOnce(Error())
      .mockRejectedValueOnce(Error())
      .mockResolvedValue(42);
    expect(await retry(op, { sleep, random: () => 1, baseMs: 20 })).toBe(42);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([20, 40]);
    const controller = new AbortController();
    const delay = abortableDelay(10000, controller.signal);
    controller.abort();
    await expect(delay).rejects.toThrow();
    const unused = vi.fn();
    await expect(retry(unused, { signal: controller.signal })).rejects.toThrow();
    expect(unused).not.toHaveBeenCalled();
  });
  it('reserves atomically, settles usage and retains failed attempt reservations', () => {
    const b = new TokenBudgetGuard(10, 15);
    const settle = b.reserve(10);
    expect(() => b.reserve(6)).toThrow(TokenBudgetError);
    settle(4);
    b.reserve(10);
    expect(b.consumedOrReserved).toBe(14);
    expect(() => b.reserve(11)).toThrow(TokenBudgetError);
    expect(() => settle(0)).toThrow(TokenBudgetError);
  });
});

describe('DAG and telemetry', () => {
  it('runs fan-out concurrently and waits for fan-in; records real spans', async () => {
    const events: string[] = [];
    const recorder = new TelemetryRecorder(1);
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const result = await runWorkflow(workflow(), {
      recorder,
      executor: async (s, prompt) => {
        events.push(s.id);
        if (s.id === 'left') await gate;
        if (s.id === 'right') release();
        return { output: prompt, promptTokens: 0, completionTokens: 0 };
      },
    });
    expect(events).toEqual(['root', 'left', 'right', 'join']);
    expect(result.results.join.output).toContain('right');
    const snapshot = recorder.snapshot();
    expect(snapshot.sampleCount).toBe(4);
    expect(snapshot.traces[0].status).toBe('ok');
    expect(snapshot.traces[0].spans[3].parentSpanIds).toHaveLength(2);
    expect(snapshot.latencyMs.p99).toBeGreaterThanOrEqual(snapshot.latencyMs.p50);
    await runWorkflow(workflow(), { recorder });
    expect(recorder.snapshot().traces).toHaveLength(1);
  });
  it('rejects cycles, unknown/duplicate dependencies and malformed input', () => {
    for (const mutate of [
      (w: Workflow) => {
        w.steps[0].dependsOn = ['join'];
      },
      (w: Workflow) => {
        w.steps[0].dependsOn = ['missing'];
      },
      (w: Workflow) => {
        w.steps[1].dependsOn = ['root', 'root'];
      },
      (w: Workflow) => {
        w.steps[1].id = 'root';
      },
    ]) {
      const w = workflow();
      mutate(w);
      expect(() => validateWorkflow(w)).toThrow();
    }
    expect(() => validateWorkflow(null)).toThrow();
  });
  it('enforces budget before provider dispatch and records errors', async () => {
    const w = workflow();
    w.steps[0].provider = 'openai';
    w.perRequestTokens = 1;
    const executor = vi.fn();
    const recorder = new TelemetryRecorder();
    await expect(runWorkflow(w, { executor, recorder })).rejects.toBeInstanceOf(TokenBudgetError);
    expect(executor).not.toHaveBeenCalled();
    expect(recorder.snapshot().traces[0].status).toBe('error');
  });
  it('does not schedule dependents of a failed wave and accounts retry tokens', async () => {
    const w = workflow();
    w.steps[0].provider = 'openai';
    const recorder = new TelemetryRecorder();
    const executor = vi.fn(async () => {
      throw Error('private upstream detail');
    });
    await expect(
      runWorkflow(w, { executor, recorder, breaker: new CircuitBreaker(1) }),
    ).rejects.toThrow();
    expect(executor).toHaveBeenCalledTimes(1);
    expect(recorder.snapshot().traces[0].reservedTokens).toBeGreaterThan(0);
    expect(recorder.snapshot().traces[0].spans).toHaveLength(1);
    expect(JSON.stringify(recorder.snapshot())).not.toContain('private upstream detail');
  });
});

describe('backend routes', () => {
  it('returns 400 for invalid JSON and invalid DAGs', async () => {
    expect(
      (await POST(new Request('http://example.test', { method: 'POST', body: '{' }))).status,
    ).toBe(400);
    const w = workflow();
    w.steps[0].dependsOn = ['join'];
    expect((await post(w)).status).toBe(400);
    expect((await post({})).status).toBe(400);
  });
  it('executes server workflows and exposes real metadata, not prompt contents', async () => {
    const response = await post(workflow());
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.results.join.output).toContain('root');
    const response2 = await GET();
    expect(response2.headers.get('Cache-Control')).toBe('no-store');
    const data = await response2.json();
    expect(data.traces.some((t: { traceId: string }) => t.traceId === result.traceId)).toBe(true);
    expect(data.circuits.local.state).toBe('CLOSED');
    expect(data.latencyMs.p95).toBeGreaterThanOrEqual(0);
    expect(data.tokens.prompt).toBe(0);
    expect(data.traces[0].spans[0]).not.toHaveProperty('output');
  });
  it('returns 422 for ceilings exceeded', async () => {
    const w = workflow();
    w.steps[0].provider = 'openai';
    w.perRequestTokens = 1;
    expect((await post(w)).status).toBe(422);
  });
});

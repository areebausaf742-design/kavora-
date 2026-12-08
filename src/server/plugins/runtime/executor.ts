/**
 * Dependency-aware execution.
 *
 * Executes a stage list produced by `computeDagStages`:
 *  - steps inside a stage run concurrently, stages run in order,
 *  - every step holds an owner lease AND a provider lease while it runs,
 *  - each step has its own timeout, bounded retries and abort propagation,
 *  - a failed step fails only its dependants (partial results are preserved),
 *  - cancellation is cooperative and immediate at stage boundaries.
 *
 * No step can observe another step's data except through an explicit dependency,
 * and dependency binding is restricted to validated tool arguments.
 */
import type {
  AdapterInvokeOutput,
  EvidenceReference,
  ExecutionPlan,
  ExecutionPlanStep,
  PluginErrorCode,
  PluginExecutionLimits,
  PluginOwnerContext,
  PluginProviderAdapter,
  ServerConnectionIdentity,
  StructuredPluginError,
  ToolInvocationResult,
} from '@/server/plugins/contracts';
import { toPlainJson, jsonByteLength } from '@/server/plugins/registry/schema';
import { retry } from '@/server/orchestrator/resilience';
import type { ConcurrencyGate } from './limiter';
import type { ExecutionTracer } from './tracing';
import { traceError } from './tracing';
import { scrubStructuredError } from './redact';
import type { ToolExecutionAuditSink } from './audit';

export interface StepExecutorDeps {
  owner: PluginOwnerContext;
  adapters: ReadonlyMap<string, PluginProviderAdapter>;
  connections: ReadonlyMap<string, ServerConnectionIdentity>;
  gate: ConcurrencyGate;
  limits: PluginExecutionLimits;
  tracer: ExecutionTracer;
  signal?: AbortSignal;
  now?: () => number;
  /**
   * Records one audit row per executed step (success and failure) into
   * `kavora_plugin_connection_events`. Best-effort: never affects results.
   */
  audit?: ToolExecutionAuditSink;
  /** Retrieves an adapter credential for a connection. Never logged. */
  getCredential: (
    connection: ServerConnectionIdentity,
    signal?: AbortSignal,
  ) => Promise<{ ok: true; credential: import('@/server/plugins/contracts').AdapterCredential } | { ok: false; error: StructuredPluginError }>;
}

/**
 * Upper bound on how long executed steps may wait for their audit rows to be
 * persisted before the run returns. The default auditor bounds each insert at
 * 2 s; this is the defence-in-depth ceiling for any injected sink.
 */
const AUDIT_FLUSH_BUDGET_MS = 2_500;

/**
 * Await `promise`, but never longer than `budgetMs`. Used so a hanging audit
 * sink can delay — not prevent — the run's return. The timer is always cleared
 * and unref'd where the runtime supports it.
 */
function withBudget(promise: Promise<unknown>, budgetMs: number): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    // `done` only ever runs asynchronously (timer or microtask), so `timer`
    // is initialized by the time it is read.
    const done = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, budgetMs);
    if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
      (timer as { unref: () => void }).unref();
    }
    promise.then(done, done);
  });
}

export interface RunOutcome {
  results: Map<string, ToolInvocationResult>;
  evidence: EvidenceReference[];
  errors: StructuredPluginError[];
  succeeded: number;
  failed: number;
  skipped: number;
  cancelled: boolean;
}

const RETRYABLE_CODES: ReadonlySet<PluginErrorCode> = new Set([
  'TIMEOUT',
  'RATE_LIMITED',
  'PROVIDER_UNAVAILABLE',
  'MCP_TRANSPORT_ERROR',
]);

function isRetryable(error: StructuredPluginError): boolean {
  return error.retryable || RETRYABLE_CODES.has(error.code);
}

/** Errors that must never be retried, because retrying changes semantics. */
const NON_RETRYABLE_CODES: ReadonlySet<PluginErrorCode> = new Set([
  'INVALID_TOOL_ARGUMENTS',
  'UNKNOWN_TOOL',
  'OWNER_MISMATCH',
  'APPROVAL_REQUIRED',
  'APPROVAL_DENIED',
  'APPROVAL_INVALID',
  'INSUFFICIENT_SCOPE',
  'CONNECTION_NOT_FOUND',
  'CONNECTION_NOT_USABLE',
]);

/**
 * Bind a dependency placeholders (`${toolName}`) in a dependent step's args to a
 * scalar taken from the upstream result. Only scalar string/number bindings are
 * allowed; an object or array never flows into a tool argument.
 */
export function bindDependencyArgs(
  args: Readonly<Record<string, unknown>>,
  upstreamByToolName: ReadonlyMap<string, unknown>,
): Record<string, unknown> {
  const bound: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (typeof value === 'string') {
      const match = /^\$\{([^}]+)\}$/.exec(value);
      if (match) {
        const upstream = upstreamByToolName.get(match[1]);
        if (typeof upstream === 'string' || typeof upstream === 'number') {
          bound[key] = upstream;
          continue;
        }
      }
    }
    bound[key] = value;
  }
  return bound;
}

/** Pull a stable scalar identifier out of upstream output for dependent steps. */
function scalarIdentifier(value: unknown): string | number | undefined {
  if (typeof value === 'string' || typeof value === 'number') return value;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const key of ['number', 'id', 'name', 'identifier', 'ref', 'key', 'sha']) {
      const candidate = record[key];
      if (typeof candidate === 'string' || typeof candidate === 'number') return candidate;
    }
  }
  return undefined;
}

/**
 * Sentinel used to route a retryable provider *result* through the retry loop,
 * which otherwise only reacts to thrown errors.
 */
class RetryableStepFailure extends Error {
  constructor(readonly error: StructuredPluginError) {
    super(error.message);
    this.name = 'RetryableStepFailure';
  }
}

/** Raised when a step is aborted while waiting on a non-cooperative adapter. */
class RoundTripAborted extends Error {
  constructor() {
    super('Aborted');
    this.name = 'RoundTripAborted';
  }
}

/**
 * Resolve with `promise`, or reject as soon as `signal` aborts. This bounds the
 * time a step can occupy a concurrency slot even if the adapter ignores its
 * abort signal. The abandoned promise is observed so it cannot surface as an
 * unhandled rejection.
 */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(new RoundTripAborted());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      promise.catch(() => undefined);
      reject(new RoundTripAborted());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

async function runSingleStep(
  step: ExecutionPlanStep,
  deps: StepExecutorDeps,
  upstreamByToolName: ReadonlyMap<string, unknown>,
): Promise<{ result: ToolInvocationResult; data?: unknown }> {
  const startedAt = deps.now?.() ?? Date.now();
  const adapter = deps.adapters.get(step.providerId);
  const connection = deps.connections.get(step.connectionId);
  const finish = (patch: Partial<ToolInvocationResult> & { ok: boolean; error?: StructuredPluginError }) => {
    // Single choke point: adapter- or resolver-supplied error text is scrubbed
    // before it can reach a result, a trace event, a log, or the prompt block.
    const error = patch.error ? scrubStructuredError(patch.error) : undefined;
    const result: ToolInvocationResult = {
      ok: patch.ok,
      stepId: step.id,
      providerId: step.providerId,
      toolName: step.toolName,
      durationMs: (deps.now?.() ?? Date.now()) - startedAt,
      attempts: patch.attempts ?? 1,
      evidence: patch.evidence ?? [],
      ...(patch.data === undefined ? {} : { data: patch.data }),
      ...(error ? { error } : {}),
    };
    return result;
  };

  if (!adapter) {
    return {
      result: finish({
        ok: false,
        error: traceError('ADAPTER_UNAVAILABLE', 'No adapter is registered for this provider.', {
          providerId: step.providerId,
          toolName: step.toolName,
          stepId: step.id,
        }),
      }),
    };
  }
  if (!connection) {
    return {
      result: finish({
        ok: false,
        error: traceError('CONNECTION_NOT_FOUND', 'Connection is no longer available.', {
          providerId: step.providerId,
          toolName: step.toolName,
          stepId: step.id,
        }),
      }),
    };
  }

  const args = bindDependencyArgs(step.args, upstreamByToolName);
  let attempts = 0;

  const attempt = async (): Promise<
    { ok: true; output: AdapterInvokeOutput } | { ok: false; error: StructuredPluginError }
  > => {
    attempts++;
    const credential = await deps.getCredential(connection, deps.signal);
    if (!credential.ok) return credential;

    const stepTimeout = AbortSignal.timeout(deps.limits.stepTimeoutMs);
    const signals = [stepTimeout, ...(deps.signal ? [deps.signal] : [])];
    const stepSignal = AbortSignal.any(signals);

    try {
      const invocation = adapter.invoke({
        connection,
        credential: credential.credential,
        toolName: step.toolName,
        args,
        signal: stepSignal,
        traceId: deps.tracer.traceId,
      });
      // A non-cooperative adapter must not hang the run: race the invocation
      // against cancellation and the step timeout.
      const result = await raceAbort(invocation, stepSignal);
      // Retryable provider errors are rethrown as sentinels so the retry loop
      // can apply bounded backoff; non-retryable ones are returned as values.
      if (!result.ok && !NON_RETRYABLE_CODES.has(result.error.code) && isRetryable(result.error)) {
        throw new RetryableStepFailure(result.error);
      }
      return result;
    } catch (error) {
      if (error instanceof RetryableStepFailure) throw error;
      if (stepTimeout.aborted && !deps.signal?.aborted) {
        return {
          ok: false,
          error: traceError('TIMEOUT', 'The provider call timed out.', {
            providerId: step.providerId,
            toolName: step.toolName,
            stepId: step.id,
            retryable: true,
          }),
        };
      }
      if (deps.signal?.aborted) throw error;
      return {
        ok: false,
        error: traceError('TOOL_EXECUTION_FAILED', 'The provider call failed.', {
          providerId: step.providerId,
          toolName: step.toolName,
          stepId: step.id,
          retryable: true,
        }),
      };
    }
  };

  const release = await deps.gate.acquire(deps.owner.ownerId, step.providerId, deps.signal);
  try {
    let outcome: { ok: true; output: AdapterInvokeOutput } | { ok: false; error: StructuredPluginError };
    try {
      outcome = await retry(attempt, {
        retries: deps.limits.maxRetries,
        baseMs: 60,
        maxMs: 800,
        signal: deps.signal,
        shouldRetry: (error) => {
          if (error instanceof RoundTripAborted) return false;
          if (error instanceof RetryableStepFailure) return true;
          if (typeof error === 'object' && error !== null && 'code' in error) {
            const code = (error as { code: PluginErrorCode }).code;
            return !NON_RETRYABLE_CODES.has(code);
          }
          return true;
        },
      });
    } catch (error) {
      if (error instanceof RetryableStepFailure) {
        // Exhausted the retry budget: report the last provider error verbatim.
        return { result: finish({ ok: false, attempts, error: error.error }) };
      }
      const aborted = deps.signal?.aborted === true;
      return {
        result: finish({
          ok: false,
          attempts,
          error: traceError(
            aborted ? 'CANCELLED' : 'TOOL_EXECUTION_FAILED',
            aborted ? 'The run was cancelled.' : 'The provider call failed.',
            { providerId: step.providerId, toolName: step.toolName, stepId: step.id },
          ),
        }),
      };
    }

    if (!outcome.ok) {
      const error = outcome.error;
      // Retry at the runtime level only for retryable codes; non-retryable codes
      // are terminal even if the adapter marked them retryable.
      return {
        result: finish({
          ok: false,
          attempts,
          error: NON_RETRYABLE_CODES.has(error.code) ? error : { ...error, retryable: isRetryable(error) },
        }),
      };
    }

    const data = toPlainJson(outcome.output.data);
    const byteLength = outcome.output.byteLength ?? jsonByteLength(data);
    if (byteLength > deps.limits.maxToolOutputBytes) {
      return {
        result: finish({
          ok: false,
          attempts,
          error: traceError('OUTPUT_TOO_LARGE', 'The provider result exceeded the output budget.', {
            providerId: step.providerId,
            toolName: step.toolName,
            stepId: step.id,
            details: { byteLength, limit: deps.limits.maxToolOutputBytes },
          }),
        }),
      };
    }

    const evidence: EvidenceReference[] = (outcome.output.evidence ?? []).map((item, index) => ({
      ...item,
      id: `E-${step.id}-${index + 1}`,
      stepId: step.id,
      retrievedAt: new Date(deps.now?.() ?? Date.now()).toISOString(),
    }));

    return { result: finish({ ok: true, data, evidence, attempts }), data };
  } finally {
    release();
  }
}

/**
 * Execute a plan. Stages are sequential; steps inside a stage are concurrent.
 * A step whose dependency failed is skipped (`DEPENDENCY_FAILED`) rather than run
 * with missing inputs.
 */
export async function executePlan(
  plan: ExecutionPlan,
  deps: StepExecutorDeps,
): Promise<RunOutcome> {
  const byId = new Map(plan.steps.map((step) => [step.id, step]));
  const results = new Map<string, ToolInvocationResult>();
  const dataByStep = new Map<string, unknown>();
  const evidence: EvidenceReference[] = [];
  const errors: StructuredPluginError[] = [];
  const auditPromises: Promise<void>[] = [];
  let succeeded = 0;
  let failed = 0;
  let skipped = 0;
  let cancelled = false;

  const runTimeout = AbortSignal.timeout(deps.limits.runTimeoutMs);
  const combined = AbortSignal.any([
    runTimeout,
    ...(deps.signal ? [deps.signal] : []),
  ]);

  const flushAudit = async (): Promise<void> => {
    if (auditPromises.length === 0) return;
    // Bounded: a hanging audit backend delays the return at most
    // AUDIT_FLUSH_BUDGET_MS and can never hang the chat turn.
    await withBudget(Promise.allSettled(auditPromises), AUDIT_FLUSH_BUDGET_MS);
  };

  /** Queue the audit row for one executed step (success or failure). */
  const queueAudit = (result: ToolInvocationResult, step: ExecutionPlanStep | undefined): void => {
    auditPromises.push(
      (async () => {
        try {
          await deps.audit?.({
            ownerId: deps.owner.ownerId,
            providerId: result.providerId,
            connectionId: step?.connectionId,
            stepId: result.stepId,
            toolName: result.toolName,
            traceId: deps.tracer.traceId,
            ok: result.ok,
            durationMs: result.durationMs,
            attempts: result.attempts,
            ...(result.ok ? {} : { errorCode: result.error?.code ?? 'TOOL_EXECUTION_FAILED' }),
          });
        } catch {
          // Audit persistence is best-effort: it can never fail the run.
        }
      })(),
    );
  };

  for (const stage of plan.stages) {
    if (combined.aborted) {
      cancelled = true;
      for (const stepId of plan.stages.slice(plan.stages.indexOf(stage)).flat()) {
        const step = byId.get(stepId);
        if (!step) continue;
        skipped++;
        deps.tracer.step({
          phase: 'skipped',
          stepId,
          providerId: step.providerId,
          toolName: step.toolName,
          label: step.label,
          error: traceError(
            deps.signal?.aborted ? 'CANCELLED' : 'TIMEOUT',
            'The run ended before this step started.',
          ),
        });
        errors.push(
          traceError(deps.signal?.aborted ? 'CANCELLED' : 'TIMEOUT', 'Step was not started.', {
            stepId,
            providerId: step.providerId,
            toolName: step.toolName,
          }),
        );
      }
      break;
    }

    const runnable: ExecutionPlanStep[] = [];
    for (const stepId of stage) {
      const step = byId.get(stepId);
      if (!step) continue;
      const dependencyFailure = step.dependsOn.find((dep) => !results.get(dep)?.ok);
      if (dependencyFailure) {
        skipped++;
        deps.tracer.step({
          phase: 'skipped',
          stepId: step.id,
          providerId: step.providerId,
          toolName: step.toolName,
          label: step.label,
          error: traceError('DEPENDENCY_FAILED', 'A step this operation depends on did not succeed.'),
        });
        errors.push(
          traceError('DEPENDENCY_FAILED', 'A dependency did not succeed.', {
            stepId: step.id,
            providerId: step.providerId,
            toolName: step.toolName,
          }),
        );
        continue;
      }
      runnable.push(step);
    }

    let settled: { result: ToolInvocationResult; data?: unknown }[];
    try {
      settled = await Promise.all(
        runnable.map(async (step) => {
          deps.tracer.step({
            phase: 'started',
            stepId: step.id,
            providerId: step.providerId,
            toolName: step.toolName,
            label: step.label,
          });
          const upstreamByToolName = new Map<string, unknown>();
          for (const dependency of step.dependsOn) {
            const upstreamStep = byId.get(dependency);
            if (!upstreamStep) continue;
            const identifier = scalarIdentifier(dataByStep.get(dependency));
            if (identifier !== undefined) upstreamByToolName.set(upstreamStep.toolName, identifier);
          }
          try {
            const outcome = await runSingleStep(step, { ...deps, signal: combined }, upstreamByToolName);
            queueAudit(outcome.result, step);
            return outcome;
          } catch (error) {
            if (combined.aborted) throw error;
            const result: ToolInvocationResult = {
              ok: false,
              stepId: step.id,
              providerId: step.providerId,
              toolName: step.toolName,
              durationMs: 0,
              attempts: 1,
              evidence: [],
              error: traceError('INTERNAL_ERROR', 'The step failed unexpectedly.', {
                providerId: step.providerId,
                toolName: step.toolName,
                stepId: step.id,
              }),
            };
            queueAudit(result, step);
            return { result };
          }
        }),
      );
    } catch (error) {
      // Even when the run aborts mid-stage, audit rows queued by earlier
      // stages are flushed before the failure propagates.
      await flushAudit();
      throw error;
    }

    for (const { result, data } of settled) {
      const step = byId.get(result.stepId);
      results.set(result.stepId, result);
      evidence.push(...result.evidence);
      if (result.ok) {
        succeeded++;
        dataByStep.set(result.stepId, data);
        deps.tracer.step({
          phase: 'succeeded',
          stepId: result.stepId,
          providerId: result.providerId,
          toolName: result.toolName,
          label: step?.label ?? result.toolName,
          durationMs: result.durationMs,
          attempts: result.attempts,
        });
      } else {
        failed++;
        if (result.error) errors.push(result.error);
        deps.tracer.step({
          phase: 'failed',
          stepId: result.stepId,
          providerId: result.providerId,
          toolName: result.toolName,
          label: step?.label ?? result.toolName,
          durationMs: result.durationMs,
          attempts: result.attempts,
          ...(result.error ? { error: result.error } : {}),
        });
      }
    }

    if (combined.aborted) cancelled = true;
  }

  // Persist audit rows before returning so a completed run guarantees its
  // entries exist — bounded, so a hanging audit backend cannot hang the chat.
  await flushAudit();

  return { results, evidence, errors, succeeded, failed, skipped, cancelled };
}

/** Expose per-step data for verification/aggregation. */
export function collectStepData(
  outcome: RunOutcome,
  plan: ExecutionPlan,
): { step: ExecutionPlanStep; data: unknown; result: ToolInvocationResult }[] {
  const out: { step: ExecutionPlanStep; data: unknown; result: ToolInvocationResult }[] = [];
  for (const step of plan.steps) {
    const result = outcome.results.get(step.id);
    if (!result?.ok) continue;
    out.push({ step, data: result.data, result });
  }
  return out;
}

import { providers, isProvider, isModel, isApiKey, type Provider } from '@/lib/ai/provider-client';
import { isServerProvidersEnabled } from '@/lib/ai/rate-limit';
import { CircuitBreaker, retry, TokenBudgetGuard } from './resilience';

/** Absolute ceiling for steps in one workflow (BYOK callers). */
export const MAX_WORKFLOW_STEPS = 32;
/** Lower ceiling for callers without their own key (they may spend server keys). */
export const MAX_WORKFLOW_STEPS_ANONYMOUS = 8;
/** Maximum non-local (provider-backed) steps per workflow request. */
export const MAX_LIVE_WORKFLOW_STEPS = 8;

export interface ValidateWorkflowOptions {
  /** Total step ceiling; defaults to {@link MAX_WORKFLOW_STEPS}. */
  maxSteps?: number;
  /** Non-local step ceiling; defaults to {@link MAX_LIVE_WORKFLOW_STEPS}. */
  maxLiveSteps?: number;
}

export interface WorkflowStep {
  id: string;
  dependsOn: string[];
  provider: 'local' | Provider;
  model?: string;
  apiKey?: string;
  prompt: string;
  maxTokens: number;
}
export interface Workflow {
  steps: WorkflowStep[];
  perRequestTokens: number;
  perPipelineTokens: number;
}
export class WorkflowValidationError extends Error {}
export function validateWorkflow(value: unknown, options: ValidateWorkflowOptions = {}): Workflow {
  const maxSteps = options.maxSteps ?? MAX_WORKFLOW_STEPS;
  const maxLiveSteps = options.maxLiveSteps ?? MAX_LIVE_WORKFLOW_STEPS;
  const fail = (): never => {
    throw new WorkflowValidationError(
      `Expected 1–${maxSteps} uniquely named DAG steps with valid dependencies, provider, prompt and token limits`,
    );
  };
  if (!value || typeof value !== 'object') return fail();
  const v = value as Record<string, unknown>;
  const ceiling = (n: unknown, max: number): n is number =>
    typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= max;
  if (
    !ceiling(v.perRequestTokens, 32768) ||
    !ceiling(v.perPipelineTokens, 262144) ||
    !Array.isArray(v.steps) ||
    !v.steps.length ||
    v.steps.length > maxSteps
  )
    return fail();
  if (
    v.options !== undefined &&
    (!v.options || typeof v.options !== 'object' || Array.isArray(v.options))
  )
    return fail();
  const defaults = (v.options ?? {}) as Record<string, unknown>;
  const steps: WorkflowStep[] = v.steps.map((s: unknown) => {
    if (!s || typeof s !== 'object') return fail();
    const x = { ...defaults, ...(s as Record<string, unknown>) };
    if (
      typeof x.id !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(x.id) ||
      !Array.isArray(x.dependsOn) ||
      !x.dependsOn.every((d) => typeof d === 'string') ||
      new Set(x.dependsOn).size !== x.dependsOn.length ||
      (x.provider !== undefined && x.provider !== 'local' && !isProvider(x.provider)) ||
      (x.model !== undefined && !isModel(x.model)) ||
      (x.apiKey !== undefined && !isApiKey(x.apiKey)) ||
      typeof x.prompt !== 'string' ||
      !x.prompt.trim() ||
      x.prompt.length > 16000 ||
      !ceiling(x.maxTokens, 8192)
    )
      return fail();
    return {
      id: x.id,
      dependsOn: [...x.dependsOn],
      provider: (x.provider ??
        // Kill switch: never default to a server-key provider when disabled.
        (!isServerProvidersEnabled()
          ? 'local'
          : isProvider(process.env.KAVORA_WORKFLOW_PROVIDER)
            ? process.env.KAVORA_WORKFLOW_PROVIDER
            : (Object.keys(providers).find((p) => process.env[providers[p as Provider].env]) ??
              'local'))) as WorkflowStep['provider'],
      ...(x.model ? { model: x.model as string } : {}),
      ...(x.apiKey ? { apiKey: x.apiKey as string } : {}),
      prompt: x.prompt,
      maxTokens: x.maxTokens,
    };
  });
  if (steps.filter((s) => s.provider !== 'local').length > maxLiveSteps) return fail();
  const ids = new Set(steps.map((s) => s.id));
  if (
    ids.size !== steps.length ||
    steps.some((s) => s.dependsOn.some((d) => !ids.has(d) || d === s.id))
  )
    return fail();
  const visited = new Set<string>();
  while (visited.size < steps.length) {
    const ready = steps.filter(
      (s) => !visited.has(s.id) && s.dependsOn.every((d) => visited.has(d)),
    );
    if (!ready.length) return fail();
    ready.forEach((s) => visited.add(s.id));
  }
  return { steps, perRequestTokens: v.perRequestTokens, perPipelineTokens: v.perPipelineTokens };
}
export interface StepResult {
  output: string;
  promptTokens: number;
  completionTokens: number;
}
export interface Span {
  spanId: string;
  stepId: string;
  parentSpanIds: string[];
  provider: string;
  startedAt: number;
  durationMs: number;
  status: 'ok' | 'error';
  attempts: number;
  promptTokens: number;
  completionTokens: number;
}
export interface Trace {
  traceId: string;
  startedAt: number;
  durationMs: number;
  status: 'ok' | 'error';
  spans: Span[];
  reservedTokens: number;
}
export class TelemetryRecorder {
  private traces: Trace[] = [];
  constructor(private capacity = 200) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new RangeError('Invalid capacity');
  }
  record(trace: Trace) {
    this.traces.push(structuredClone(trace));
    if (this.traces.length > this.capacity) this.traces.shift();
  }
  snapshot() {
    const traces = structuredClone(this.traces);
    const spans = traces.flatMap((t) => t.spans);
    const durations = spans.map((s) => s.durationMs).sort((a, b) => a - b);
    const percentile = (p: number) =>
      durations.length ? durations[Math.ceil(p * durations.length) - 1] : 0;
    return {
      scope: 'process-local bounded history',
      traces,
      sampleCount: durations.length,
      latencyMs: { p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99) },
      tokens: {
        prompt: spans.reduce((n, s) => n + s.promptTokens, 0),
        completion: spans.reduce((n, s) => n + s.completionTokens, 0),
        consumedOrReserved: traces.reduce((n, t) => n + t.reservedTokens, 0),
      },
    };
  }
}
export const circuitBreaker = new CircuitBreaker();
export const telemetry = new TelemetryRecorder();
export type StepExecutor = (
  step: WorkflowStep,
  prompt: string,
  signal: AbortSignal,
) => Promise<StepResult>;
class UpstreamError extends Error {
  constructor(readonly retryable: boolean) {
    super('Upstream request failed');
  }
}
/** Local is an explicit text pass-through operation, not a simulated model. Remote usage comes from the provider. */
export const executeStep: StepExecutor = async (step, prompt, signal) => {
  if (step.provider === 'local') return { output: prompt, promptTokens: 0, completionTokens: 0 };
  return generateLiveProviderCompletion(step, prompt, signal);
};

/** Non-streaming adapter: provider-client exposes streaming only; retain actual usage and output caps. */
async function generateLiveProviderCompletion(
  step: WorkflowStep,
  prompt: string,
  signal: AbortSignal,
): Promise<StepResult> {
  if (!isProvider(step.provider)) throw new UpstreamError(false);
  const provider = step.provider;
  const config = providers[provider];
  // Kill switch: server env keys are only used when KAVORA_SERVER_PROVIDERS != off.
  // A step-level apiKey is BYOK and always works.
  const apiKey = step.apiKey ?? (isServerProvidersEnabled() ? process.env[config.env] : undefined);
  if (!isApiKey(apiKey)) throw new UpstreamError(false);
  const model =
    step.model ??
    process.env.KAVORA_WORKFLOW_MODEL ??
    (provider === 'openai' ? 'gpt-4o-mini' : config.models[0]);
  if (!isModel(model)) throw new UpstreamError(false);
  let path = '/chat/completions';
  let body: object = {
    model,
    messages: [{ role: 'user', content: prompt }],
    max_tokens: step.maxTokens,
  };
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
  };
  if (provider === 'anthropic') {
    path = '/messages';
    delete headers.Authorization;
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
  } else if (provider === 'gemini') {
    path = `/models/${encodeURIComponent(model)}:generateContent`;
    delete headers.Authorization;
    headers['x-goog-api-key'] = apiKey;
    body = {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: step.maxTokens },
    };
  }
  const response = await fetch(`${config.base}${path}`, {
    method: 'POST',
    signal,
    headers,
    body: JSON.stringify(body),
    redirect: 'error',
    cache: 'no-store',
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new UpstreamError(response.status === 429 || response.status >= 500);
  }
  const data = await response.json();
  const output =
    provider === 'anthropic'
      ? data.content
          ?.filter((p: { type: string }) => p.type === 'text')
          .map((p: { text: string }) => p.text)
          .join('')
      : provider === 'gemini'
        ? data.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? '').join('')
        : data.choices?.[0]?.message?.content;
  const promptTokens =
    provider === 'gemini'
      ? data.usageMetadata?.promptTokenCount
      : provider === 'anthropic'
        ? data.usage?.input_tokens
        : data.usage?.prompt_tokens;
  const completionTokens =
    provider === 'gemini'
      ? data.usageMetadata?.candidatesTokenCount
      : provider === 'anthropic'
        ? data.usage?.output_tokens
        : data.usage?.completion_tokens;
  if (
    typeof output !== 'string' ||
    ![promptTokens, completionTokens].every((n) => Number.isSafeInteger(n) && n >= 0)
  )
    throw new UpstreamError(false);
  return { output, promptTokens, completionTokens };
}

export async function runWorkflow(
  input: Workflow,
  options: {
    signal?: AbortSignal;
    executor?: StepExecutor;
    breaker?: CircuitBreaker;
    recorder?: TelemetryRecorder;
    provider?: Provider;
    model?: string;
    apiKey?: string;
  } = {},
) {
  const workflow = validateWorkflow({
    ...input,
    steps: input.steps?.map((step) => ({
      ...step,
      provider: options.provider ?? step.provider,
      model: step.model ?? options.model,
      apiKey: step.apiKey ?? options.apiKey,
    })),
  });
  const signal = AbortSignal.any([
    ...(options.signal ? [options.signal] : []),
    AbortSignal.timeout(120000),
  ]);
  const breaker = options.breaker ?? circuitBreaker;
  const recorder = options.recorder ?? telemetry;
  const budget = new TokenBudgetGuard(workflow.perRequestTokens, workflow.perPipelineTokens);
  const trace: Trace = {
    traceId: crypto.randomUUID(),
    startedAt: Date.now(),
    durationMs: 0,
    status: 'error',
    spans: [],
    reservedTokens: 0,
  };
  const start = performance.now();
  const results = new Map<string, StepResult>();
  const spanIds = new Map(workflow.steps.map((s) => [s.id, crypto.randomUUID()]));
  try {
    while (results.size < workflow.steps.length) {
      signal.throwIfAborted();
      const ready = workflow.steps.filter(
        (s) => !results.has(s.id) && s.dependsOn.every((d) => results.has(d)),
      );
      const settled = await Promise.allSettled(
        ready.map(async (step) => {
          const span: Span = {
            spanId: spanIds.get(step.id)!,
            stepId: step.id,
            parentSpanIds: step.dependsOn.map((d) => spanIds.get(d)!),
            provider: step.provider,
            startedAt: Date.now(),
            durationMs: 0,
            status: 'error',
            attempts: 0,
            promptTokens: 0,
            completionTokens: 0,
          };
          const stepStart = performance.now();
          trace.spans.push(span);
          try {
            const parts = [step.prompt, ...step.dependsOn.map((d) => results.get(d)!.output)];
            if (parts.reduce((n, part) => n + part.length + 1, 0) > 65536)
              throw new RangeError('Step context exceeds server limit');
            const prompt = parts.join('\n');
            // UTF-8 bytes conservatively upper-bound input tokens, including framing overhead.
            const reservation =
              step.provider === 'local'
                ? 0
                : new TextEncoder().encode(prompt).length + 256 + step.maxTokens;
            const result = await retry(
              () => {
                const settle = budget.reserve(reservation);
                return breaker.execute(
                  step.provider,
                  async () => {
                    span.attempts++;
                    const result = await (options.executor ?? executeStep)(step, prompt, signal);
                    span.promptTokens += result.promptTokens;
                    span.completionTokens += result.completionTokens;
                    settle(result.promptTokens + result.completionTokens);
                    signal.throwIfAborted();
                    return result;
                  },
                  signal,
                );
              },
              {
                signal,
                shouldRetry: (e) =>
                  e instanceof UpstreamError ? e.retryable : !(e instanceof RangeError),
              },
            );
            results.set(step.id, result);
            span.status = 'ok';
          } finally {
            span.durationMs = performance.now() - stepStart;
          }
        }),
      );
      const failed = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (failed) throw failed.reason;
    }
    trace.status = 'ok';
    return {
      traceId: trace.traceId,
      results: Object.fromEntries(results),
      spans: trace.spans,
      durationMs: performance.now() - start,
    };
  } finally {
    trace.durationMs = performance.now() - start;
    trace.reservedTokens = budget.consumedOrReserved;
    recorder.record(trace);
  }
}

/** One node in a generic DAG, used by stage planners (e.g. deep-research hops). */
export interface DagNode {
  id: string;
  dependsOn: string[];
}

/**
 * Group node ids into parallel execution stages using Kahn's algorithm.
 * Nodes whose dependencies all appear in earlier stages are batched together.
 * Throws when the graph has a cycle or an unknown dependency — callers decide
 * how to surface that (the deep-research engine maps it to a skipped stage).
 */
export function computeDagStages(nodes: readonly DagNode[]): string[][] {
  const ids = new Set(nodes.map((node) => node.id));
  const indegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const node of nodes) {
    const deps = node.dependsOn.filter((dep) => dep !== node.id);
    if (deps.some((dep) => !ids.has(dep))) {
      throw new Error(`DAG node "${node.id}" depends on an unknown node.`);
    }
    indegree.set(node.id, new Set(deps).size);
    for (const dep of deps) {
      dependents.set(dep, [...(dependents.get(dep) ?? []), node.id]);
    }
  }
  const stages: string[][] = [];
  const remaining = new Map(indegree);
  while (remaining.size > 0) {
    const ready = [...remaining.entries()].filter(([, degree]) => degree === 0).map(([id]) => id);
    if (ready.length === 0) {
      throw new Error('DAG contains a cycle.');
    }
    stages.push(ready.sort());
    for (const id of ready) {
      remaining.delete(id);
      for (const dependent of dependents.get(id) ?? []) {
        remaining.set(dependent, (remaining.get(dependent) ?? 1) - 1);
      }
    }
  }
  return stages;
}

import { streamProvider as streamLiveProviderResponse, providers, isProvider, isApiKey, isModel, type Provider } from '@/lib/ai/provider-client';
import { activeProviderHeaders, defaultState, modelFor, readProviderState, toProviderTier } from '@/features/providers/provider-store';
import { validateChatRequest, type ValidatedChatRequest } from '@/lib/ai/validation';
import { createChatStream } from '@/lib/ai/engine';
import { estimateTokens } from '@/lib/token-estimator';
import { MODEL_IDS, type ChatStreamEvent, type EngineMode, type ModelId } from '@/lib/ai/types';

export type ComparisonModelId = ModelId;

export interface Scorecard {
  clarityScore: number;
  depthScore: number;
  concisenessScore: number;
}

export interface ComparisonResult {
  modelId: ComparisonModelId;
  response: string;
  reasoningSteps: string[];
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  tokensPerSecond: number;
  scorecard: Scorecard;
  mode?: EngineMode | 'offline';
  tokenUsage?: 'estimated';
}

export interface ComparisonRun {
  prompt: string;
  results: ComparisonResult[];
  metrics: {
    modelsCompared: number;
    totalLatencyMs: number;
    totalTokens: number;
    averageTokensPerSecond: number;
  };
}

export interface BenchmarkScenario {
  id: string;
  title: string;
  category: string;
  prompt: string;
  results: ComparisonResult[];
}

const modelLabels: Record<ComparisonModelId, string> = {
  kavora: 'Kavora',
  'kavora-pro': 'Kavora Pro',
  'kavora-light': 'Kavora Light',
};

function clampScore(value: number): number {
  return Math.max(1, Math.min(100, Math.round(value)));
}

/** A deterministic rubric scorecard used consistently for live and benchmark answers. */
export function evaluateResponse(response: string): Scorecard {
  const text = response.trim();
  const words = text ? text.split(/\s+/).length : 0;
  const sentences = text.split(/[.!?]+/).filter((part) => part.trim()).length;
  const sections = (text.match(/^\s*(?:#{1,4}\s|[-*]\s|\d+[.)]\s)/gm) ?? []).length;
  const hasConcreteStructure = /```|\b(for example|e\.g\.|because|trade-?off|test|measure)\b/i.test(text);
  const clarityScore = clampScore(56 + Math.min(sections, 7) * 4 + (sentences > 1 ? 8 : 0) - (words > 700 ? 8 : 0));
  const depthScore = clampScore(48 + Math.min(sections, 7) * 4 + (hasConcreteStructure ? 14 : 0) + (words > 120 ? 8 : 0));
  const concisenessScore = clampScore(92 - Math.max(0, words - 120) * 0.14 + (sections > 0 ? 4 : 0));
  return { clarityScore, depthScore, concisenessScore };
}

function makeResult(
  modelId: ComparisonModelId,
  response: string,
  promptTokens: number,
  latencyMs: number,
  reasoningSteps: string[],
): ComparisonResult {
  const completionTokens = estimateTokens(response);
  return {
    modelId,
    response,
    reasoningSteps,
    latencyMs,
    promptTokens,
    completionTokens,
    tokensPerSecond: Number((completionTokens / Math.max(latencyMs / 1000, 0.1)).toFixed(1)),
    scorecard: evaluateResponse(response),
  };
}

function benchmarkResult(
  modelId: ComparisonModelId,
  response: string,
  prompt: string,
  latencyMs: number,
  reasoningSteps: string[],
): ComparisonResult {
  return makeResult(modelId, response, estimateTokens(prompt), latencyMs, reasoningSteps);
}

const architectureResponse = `## Recommendation\n\nStart with a **modular monolith** and define clean domain boundaries before introducing network boundaries. It keeps deployment and operational overhead low while preserving a credible path to service extraction.\n\n- **Choose the monolith** when one team owns the product, transactions cross domains, and independent scaling is not yet demonstrated.\n- **Choose services** when a domain has distinct reliability or scaling needs, teams need release independence, or a clear security boundary requires isolation.\n- **Defer extraction** until traces show a bottleneck or ownership friction that cannot be resolved inside the shared runtime.\n\nKeep interfaces explicit, isolate persistence behind domain APIs, and measure change lead time, incident blast radius, and per-domain resource use. Extract one high-signal boundary only when those measures justify the operational cost.`;

const concurrencyResponse = `## Refactor direction\n\nUse a bounded worker pool rather than launching every task at once. This limits resource pressure, makes cancellation predictable, and preserves a straightforward error policy.\n\n\`\`\`ts\nasync function mapConcurrent<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>) {\n  const output = new Array<R>(items.length);\n  let next = 0;\n  async function worker() {\n    while (true) {\n      const index = next++;\n      if (index >= items.length) return;\n      output[index] = await work(items[index]!);\n    }\n  }\n  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));\n  return output;\n}\n\`\`\`\n\nValidate that the limit is positive, pass an abort signal into each operation, and decide whether the first failure cancels remaining work or is collected per item. Test ordering, empty inputs, rejection, and cancellation.`;

const executiveResponse = `## Executive summary\n\nThe initiative is on track to improve customer onboarding, with early evidence pointing to fewer setup delays. The strongest next step is to validate the effect across a broader customer cohort before increasing investment.\n\n**What matters:** the pilot supports the proposed direction, but the sample is not yet large enough to establish durable impact.\n\n**Decision:** continue the measured rollout, preserve a comparison group, and review activation, time-to-value, and support demand together. Expand only if the improvement holds without shifting cost into later support.`;

const sharedReasoning = [
  'Identify the decision or outcome the prompt is asking for.',
  'Separate hard constraints from assumptions and compare the relevant options.',
  'Present a useful conclusion with a practical way to verify it.',
];

export const BENCHMARK_SCENARIOS: BenchmarkScenario[] = [
  {
    id: 'architecture-tradeoffs',
    title: 'Architecture Tradeoff Analysis',
    category: 'Architecture',
    prompt: 'Should our early-stage product use a modular monolith or split into microservices? Compare the trade-offs and give a practical decision rule.',
    results: [
      benchmarkResult('kavora', architectureResponse, 'Should our early-stage product use a modular monolith or split into microservices?', 684, sharedReasoning),
      benchmarkResult('kavora-pro', `${architectureResponse}\n\n### Decision gate\n\nSet a review threshold before extraction: repeated domain-specific scaling incidents, costly coordination between teams, or measurable reliability isolation needs. Compare the full cost of ownership, including deployment automation, observability, on-call coverage, and data consistency.`, 'Should our early-stage product use a modular monolith or split into microservices?', 1188, sharedReasoning),
      benchmarkResult('kavora-light', 'Begin with a modular monolith. It is simpler to operate and still supports clear boundaries. Split a domain into a service only when independent scaling, release ownership, or reliability isolation is a measured need; include the added deployment and observability cost in that decision.', 'Should our early-stage product use a modular monolith or split into microservices?', 402, sharedReasoning.slice(0, 2)),
    ],
  },
  {
    id: 'typescript-concurrency',
    title: 'TypeScript Concurrency Refactor',
    category: 'Engineering',
    prompt: 'Refactor a sequential TypeScript task loop to run concurrently with a limit of four workers. Preserve input order and explain failure handling.',
    results: [
      benchmarkResult('kavora', concurrencyResponse, 'Refactor a sequential TypeScript task loop to run concurrently with a limit of four workers.', 712, sharedReasoning),
      benchmarkResult('kavora-pro', `${concurrencyResponse}\n\nFor production work, accept an AbortSignal and use a shared failure policy. If partial results are useful, return a discriminated result for each index instead of rejecting the whole batch.`, 'Refactor a sequential TypeScript task loop to run concurrently with a limit of four workers.', 1260, sharedReasoning),
      benchmarkResult('kavora-light', 'Use a worker pool of four async workers that claim the next index from a shared counter. Store each result at its original index so output ordering is stable. Decide explicitly whether one rejection aborts the batch or becomes an item-level error, and test both the ordering and failure behavior.', 'Refactor a sequential TypeScript task loop to run concurrently with a limit of four workers.', 438, sharedReasoning.slice(0, 2)),
    ],
  },
  {
    id: 'executive-synthesis',
    title: 'Executive Synthesis',
    category: 'Strategy',
    prompt: 'Synthesize a small customer onboarding pilot into an executive recommendation. State what is known, what remains uncertain, and the next decision.',
    results: [
      benchmarkResult('kavora', executiveResponse, 'Synthesize a small customer onboarding pilot into an executive recommendation.', 631, sharedReasoning),
      benchmarkResult('kavora-pro', `${executiveResponse}\n\n### Before scaling\n\nCheck that the result is consistent across customer segments and that the comparison group is not materially different from the pilot cohort. Define an agreed effect threshold and a review date so the next investment decision has a clear evidence standard.`, 'Synthesize a small customer onboarding pilot into an executive recommendation.', 1096, sharedReasoning),
      benchmarkResult('kavora-light', 'Continue the onboarding pilot, but do not treat early results as proof. Keep a comparison group and track activation, time-to-value, and support demand. Expand after a defined review if improvements persist across a broader cohort without increasing downstream support costs.', 'Synthesize a small customer onboarding pilot into an executive recommendation.', 376, sharedReasoning.slice(0, 2)),
    ],
  },
];

function decodeEventFrame(frame: string): ChatStreamEvent | undefined {
  const data = frame.split('\n').find((line) => line.startsWith('data: '))?.slice(6);
  if (!data) return undefined;
  try {
    return JSON.parse(data) as ChatStreamEvent;
  } catch {
    return undefined;
  }
}

function readActiveProviderState() {
  try { return readProviderState(window.localStorage); }
  catch { return defaultState; }
}

export function getActiveProviderRequestHeaders(modelId: ComparisonModelId = 'kavora'): Headers {
  try { return activeProviderHeaders(readActiveProviderState(), toProviderTier(modelId)); }
  catch { return new Headers(); }
}

type ComparisonProviderConfig = NonNullable<ValidatedChatRequest['providerConfig']> & {
  upstreamModels?: Partial<Record<ComparisonModelId, string>>;
};

export function comparisonProviderConfig(payload: unknown, headers = new Headers()): ComparisonProviderConfig | undefined {
  const body = payload as Record<string, unknown>;
  const providerConfig = body.providerConfig ?? (body.provider !== undefined ? {
    provider: body.provider, apiKey: body.apiKey, upstreamModel: body.upstreamModel ?? body.model,
  } : undefined);
  const validation = validateChatRequest({ messages: [{ role: 'user', content: 'Compare' }], modelId: 'kavora', extendedThinking: false, providerConfig }, headers);
  if (!validation.success) throw new Error('Invalid provider configuration.');
  const config = validation.data.providerConfig;
  if (body.upstreamModels === undefined) return config;
  if (!config || !body.upstreamModels || typeof body.upstreamModels !== 'object' || Array.isArray(body.upstreamModels)) {
    throw new Error('Invalid comparison model mapping.');
  }
  const upstreamModels: ComparisonProviderConfig['upstreamModels'] = {};
  for (const [slot, model] of Object.entries(body.upstreamModels)) {
    if (!MODEL_IDS.includes(slot as ComparisonModelId) || !isModel(model)) {
      throw new Error('Invalid comparison model mapping.');
    }
    upstreamModels[slot as ComparisonModelId] = model;
  }
  return { ...config, upstreamModels };
}

async function runLive(prompt: string, modelId: ComparisonModelId, config: ValidatedChatRequest['providerConfig'], signal?: AbortSignal): Promise<ComparisonResult | undefined> {
  const provider = config?.provider ?? (Object.keys(providers) as Provider[]).find(p => isApiKey(process.env[providers[p].env]));
  if (!isProvider(provider)) return undefined;
  const apiKey = config?.apiKey ?? process.env[providers[provider].env];
  if (!isApiKey(apiKey)) return undefined;
  const model = config?.upstreamModel ?? providers[provider].models[MODEL_IDS.indexOf(modelId)];
  const startedAt = performance.now();
  let response = '';
  for await (const chunk of streamLiveProviderResponse({ provider, apiKey, model }, [{ role: 'user', content: prompt }], signal)) {
    signal?.throwIfAborted(); response += chunk;
    if (response.length > 262144) throw new Error('Provider output exceeds comparison limit.');
  }
  signal?.throwIfAborted();
  if (!response.trim()) throw new Error('Provider returned an empty comparison.');
  const latencyMs = Math.max(performance.now() - startedAt, 0.01);
  const result = makeResult(modelId, response, estimateTokens(prompt), latencyMs, []);
  return { ...result, mode: 'live', tokenUsage: 'estimated', tokensPerSecond: Number((result.completionTokens * 1000 / latencyMs).toFixed(1)) };
}

async function runOne(prompt: string, modelId: ComparisonModelId, signal?: AbortSignal, config?: ValidatedChatRequest['providerConfig']): Promise<ComparisonResult> {
  signal?.throwIfAborted();
  const live = await runLive(prompt, modelId, config, signal);
  if (live) return live;
  const startedAt = Date.now();
  const stream = createChatStream(
    { messages: [{ role: 'user', content: prompt }], modelId, extendedThinking: true, providerConfig: config },
    { signal },
  );
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let response = '';
  let promptTokens = estimateTokens(prompt);
  let latencyMs = 0;
  let mode: EngineMode | undefined;
  const reasoningSteps: string[] = [];

  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      pending += decoder.decode(chunk.value, { stream: true });
      const frames = pending.split('\n\n');
      pending = frames.pop() ?? '';
      for (const frame of frames) {
        const event = decodeEventFrame(frame);
        if (!event) continue;
        if (event.type === 'delta') response += event.content;
        if (event.type === 'reasoning') reasoningSteps.push(event.step);
        if (event.type === 'meta') {
          promptTokens = event.usage.promptTokens;
          latencyMs = event.usage.latencyMs;
          mode = event.usage.mode;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  if (!response) response = 'I could not complete this response. Please try again with a more focused prompt.';
  if (reasoningSteps.length === 0) reasoningSteps.push('Frame the request, identify constraints, and prepare a concise answer.');
  signal?.throwIfAborted();
  return { ...makeResult(modelId, response, promptTokens, latencyMs || Date.now() - startedAt, reasoningSteps), mode, tokenUsage: 'estimated' };
}

export function validateComparisonInput(value: unknown): { prompt: string; models: ComparisonModelId[] } | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const body = value as Record<string, unknown>;
  if (typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > 12000) return undefined;
  if (!Array.isArray(body.models) || body.models.length < 2 || body.models.length > 3) return undefined;
  const allowed = new Set<ComparisonModelId>(['kavora', 'kavora-pro', 'kavora-light']);
  if (!body.models.every((model): model is ComparisonModelId => typeof model === 'string' && allowed.has(model as ComparisonModelId))) return undefined;
  if (new Set(body.models).size !== body.models.length) return undefined;
  return { prompt: body.prompt.trim(), models: body.models };
}

export async function requestComparison(prompt: string, models: ComparisonModelId[], signal?: AbortSignal, config?: ValidatedChatRequest['providerConfig']): Promise<ComparisonRun> {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  const upstreamModels: NonNullable<ComparisonProviderConfig['upstreamModels']> = {};
  const state = readActiveProviderState();
  const provider = state.activeProvider;
  if (provider && (!config || config.provider === provider)) {
    headers.set('x-kavora-provider', provider);
    const apiKey = config?.apiKey ?? state.keys[provider]?.trim();
    if (apiKey) headers.set('x-kavora-api-key', apiKey);
    for (const [index, model] of models.entries()) {
      const override = index === 0 ? config?.upstreamModel : undefined;
      upstreamModels[model] = override ?? modelFor(state, provider, toProviderTier(model));
    }
  }
  const response = await fetch('/api/compare', {
    method: 'POST', headers, signal,
    body: JSON.stringify({
      prompt, models, providerConfig: config,
      ...(Object.keys(upstreamModels).length > 0 ? { upstreamModels } : {}),
    }),
  });
  if (!response.ok) throw new Error('Comparison request failed.');
  return response.json();
}

export async function compareModels(
  prompt: string,
  models: ComparisonModelId[],
  signal?: AbortSignal,
  config?: ComparisonProviderConfig,
): Promise<ComparisonRun> {
  const results = await Promise.all(models.map((modelId, index) => {
    // Older clients sent one override; honor it only for the first slot.
    const upstreamModel = config?.upstreamModels
      ? config.upstreamModels[modelId]
      : index === 0 ? config?.upstreamModel : undefined;
    const slotConfig = config && { provider: config.provider, apiKey: config.apiKey, upstreamModel };
    return runOne(prompt, modelId, signal, slotConfig);
  }));
  const totalTokens = results.reduce((total, result) => total + result.promptTokens + result.completionTokens, 0);
  const averageTokensPerSecond = results.reduce((total, result) => total + result.tokensPerSecond, 0) / Math.max(results.length, 1);
  return {
    prompt,
    results,
    metrics: {
      modelsCompared: results.length,
      totalLatencyMs: Math.max(...results.map((result) => result.latencyMs), 0),
      totalTokens,
      averageTokensPerSecond: Number(averageTokensPerSecond.toFixed(1)),
    },
  };
}

export function getModelLabel(modelId: ComparisonModelId): string {
  return modelLabels[modelId];
}

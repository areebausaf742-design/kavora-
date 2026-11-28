import { createChatStream } from '@/lib/ai/engine';
import { estimateTokens } from '@/lib/token-estimator';
import type { ChatStreamEvent, ModelId } from '@/lib/ai/types';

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

async function runOne(prompt: string, modelId: ComparisonModelId, signal?: AbortSignal): Promise<ComparisonResult> {
  const startedAt = Date.now();
  const stream = createChatStream(
    { messages: [{ role: 'user', content: prompt }], modelId, extendedThinking: true },
    { signal },
  );
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let response = '';
  let promptTokens = estimateTokens(prompt);
  let latencyMs = 0;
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
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  if (!response) response = 'I could not complete this response. Please try again with a more focused prompt.';
  if (reasoningSteps.length === 0) reasoningSteps.push('Frame the request, identify constraints, and prepare a concise answer.');
  return makeResult(modelId, response, promptTokens, latencyMs || Date.now() - startedAt, reasoningSteps);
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

export async function compareModels(
  prompt: string,
  models: ComparisonModelId[],
  signal?: AbortSignal,
): Promise<ComparisonRun> {
  const results = await Promise.all(models.map((modelId) => runOne(prompt, modelId, signal)));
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

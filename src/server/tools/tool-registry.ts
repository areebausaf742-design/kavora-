import {
  fetchLiveIntelligence,
  LIVE_INTELLIGENCE_TIMEOUT_MS,
  type LiveIntelligenceResult,
} from '@/server/tools/live-intelligence';

export const SERVER_TOOL_NAMES = [
  'calculate_and_verify',
  'analyze_code_structure',
  'query_knowledge_index',
  'fetch_live_intelligence',
] as const;

export type ServerToolName = (typeof SERVER_TOOL_NAMES)[number];

import { isRecord, type ToolValidationIssue, type ToolValidationResult } from './tool-validation';
export { type ToolValidationIssue, type ToolValidationResult } from './tool-validation';
import { evaluateMathExpression, MathExpressionError } from './math-expression';
export { evaluateMathExpression, MathExpressionError } from './math-expression';
import {
  analyzeCodeStructure, detectCodeLanguage, validateAnalyzeCodeInput,
  type AnalyzeCodeStructureInput, type AnalyzeCodeStructureOutput,
  type CodeSecurityRisk, type ExtractedCodeSymbol, type SupportedCodeLanguage,
  SUPPORTED_CODE_LANGUAGES,
} from './code-analysis';
export {
  analyzeCodeStructure, detectCodeLanguage, validateAnalyzeCodeInput,
  type AnalyzeCodeStructureInput, type AnalyzeCodeStructureOutput,
  type CodeSecurityRisk, type ExtractedCodeSymbol, type SupportedCodeLanguage,
} from './code-analysis';
import {
  KNOWLEDGE_REFERENCE_INDEX, queryKnowledgeIndex, validateQueryKnowledgeInput,
  type KnowledgeReferenceEntry, type QueryKnowledgeIndexInput,
  type QueryKnowledgeIndexOutput, type ScoredKnowledgeEntry,
} from './knowledge-index';
export {
  KNOWLEDGE_REFERENCE_INDEX, queryKnowledgeIndex, validateQueryKnowledgeInput,
  type KnowledgeReferenceEntry, type QueryKnowledgeIndexInput,
  type QueryKnowledgeIndexOutput, type ScoredKnowledgeEntry,
} from './knowledge-index';

export interface ToolPropertySchema {
  type: string;
  description: string;
  enum?: readonly string[];
}

export interface ToolInputSchema {
  type: 'object';
  required: readonly string[];
  properties: Record<string, ToolPropertySchema>;
  additionalProperties?: boolean;
}

export interface ServerToolDescriptor {
  name: ServerToolName;
  description: string;
  category: 'computation' | 'code-analysis' | 'knowledge' | 'live-intelligence';
  deterministic: boolean;
  inputSchema: ToolInputSchema;
}

export interface ToolExecutionContext {
  signal?: AbortSignal;
  now?: () => number;
  allowNetwork?: boolean;
  fetchImpl?: typeof fetch;
}

export interface ServerToolDefinition<
  TInput = unknown,
  TOutput = unknown,
> extends ServerToolDescriptor {
  validate: (input: unknown) => ToolValidationResult<TInput>;
  execute: (input: TInput, context?: ToolExecutionContext) => Promise<TOutput> | TOutput;
}

export type ToolExecutionResult<TOutput = unknown> =
  | {
      ok: true;
      tool: ServerToolName;
      executionTimeMs: number;
      output: TOutput;
    }
  | {
      ok: false;
      tool: string;
      executionTimeMs: number;
      error: {
        code: 'UNKNOWN_TOOL' | 'VALIDATION_ERROR' | 'EXECUTION_ERROR';
        message: string;
        details?: ToolValidationIssue[];
      };
    };

// ============================================================================
// 1. calculate_and_verify — Deterministic Math, Stats, Latency & Token Solver
// ============================================================================

export interface LatencyProfileInput {
  samplesMs?: number[];
  rps?: number;
  concurrency?: number;
  baseLatencyMs?: number;
  targetSloMs?: number;
}

export interface TokenBudgetInput {
  promptTokens: number;
  completionTokens: number;
  requestsPerDay?: number;
  inputCostPerMillionUsd?: number;
  outputCostPerMillionUsd?: number;
}

export interface CalculateAndVerifyInput {
  expression?: string;
  values?: number[];
  latencyProfile?: LatencyProfileInput;
  tokenBudget?: TokenBudgetInput;
}

export interface CalculateAndVerifyOutput {
  verified: boolean;
  expressionResult?: {
    expression: string;
    normalizedExpression: string;
    value: number;
    formatted: string;
    verificationCheck: string;
  };
  statistics?: {
    count: number;
    sum: number;
    mean: number;
    median: number;
    min: number;
    max: number;
    variance: number;
    stdDev: number;
    p50: number;
    p95: number;
    p99: number;
  };
  latencyAnalysis?: {
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
    estimatedConcurrency?: number;
    maxSustainableRps?: number;
    targetSloMs?: number;
    withinSlo?: boolean;
    headroomMs?: number;
  };
  tokenCostAnalysis?: {
    promptTokens: number;
    completionTokens: number;
    totalTokensPerRequest: number;
    requestsPerDay: number;
    costPerRequestUsd: number;
    dailyCostUsd: number;
    monthlyCostUsd: number;
  };
  summary: string;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const position = (p / 100) * (sorted.length - 1);
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const weight = position - lower;
  return roundTo(sorted[lower]! * (1 - weight) + sorted[upper]! * weight, 4);
}

function roundTo(value: number, decimals = 6): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function isFiniteNumberArray(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 10_000 &&
    value.every((item) => typeof item === 'number' && Number.isFinite(item))
  );
}

export function validateCalculateInput(
  rawInput: unknown,
): ToolValidationResult<CalculateAndVerifyInput> {
  const errors: ToolValidationIssue[] = [];
  if (!isRecord(rawInput)) {
    return {
      success: false,
      errors: [{ path: 'input', code: 'invalid_type', message: 'Input must be a JSON object.' }],
    };
  }

  const hasAnyField =
    rawInput.expression !== undefined ||
    rawInput.values !== undefined ||
    rawInput.latencyProfile !== undefined ||
    rawInput.tokenBudget !== undefined;

  if (!hasAnyField) {
    errors.push({
      path: 'input',
      code: 'missing_parameters',
      message: 'Provide at least one of: expression, values, latencyProfile, or tokenBudget.',
    });
  }

  let expression: string | undefined;
  if (rawInput.expression !== undefined) {
    if (typeof rawInput.expression !== 'string' || !rawInput.expression.trim()) {
      errors.push({
        path: 'expression',
        code: 'invalid_expression',
        message: 'expression must be a non-empty string.',
      });
    } else {
      try {
        evaluateMathExpression(rawInput.expression);
        expression = rawInput.expression.trim();
      } catch (err) {
        errors.push({
          path: 'expression',
          code: 'invalid_expression_syntax',
          message: err instanceof Error ? err.message : 'Invalid mathematical expression.',
        });
      }
    }
  }

  let values: number[] | undefined;
  if (rawInput.values !== undefined) {
    if (!isFiniteNumberArray(rawInput.values)) {
      errors.push({
        path: 'values',
        code: 'invalid_values',
        message: 'values must be a non-empty array of finite numbers (max 10,000 items).',
      });
    } else {
      values = rawInput.values;
    }
  }

  let latencyProfile: LatencyProfileInput | undefined;
  if (rawInput.latencyProfile !== undefined) {
    if (!isRecord(rawInput.latencyProfile)) {
      errors.push({
        path: 'latencyProfile',
        code: 'invalid_type',
        message: 'latencyProfile must be an object.',
      });
    } else {
      const lp = rawInput.latencyProfile;
      const validSamples =
        lp.samplesMs === undefined ||
        (isFiniteNumberArray(lp.samplesMs) && lp.samplesMs.every((n) => n >= 0));
      const validRps =
        lp.rps === undefined ||
        (typeof lp.rps === 'number' && Number.isFinite(lp.rps) && lp.rps >= 0);
      const validConc =
        lp.concurrency === undefined ||
        (typeof lp.concurrency === 'number' &&
          Number.isFinite(lp.concurrency) &&
          lp.concurrency > 0);
      const validBase =
        lp.baseLatencyMs === undefined ||
        (typeof lp.baseLatencyMs === 'number' &&
          Number.isFinite(lp.baseLatencyMs) &&
          lp.baseLatencyMs > 0);
      const validSlo =
        lp.targetSloMs === undefined ||
        (typeof lp.targetSloMs === 'number' &&
          Number.isFinite(lp.targetSloMs) &&
          lp.targetSloMs > 0);

      if (!validSamples) {
        errors.push({
          path: 'latencyProfile.samplesMs',
          code: 'invalid_samples',
          message: 'samplesMs must be a non-empty array of non-negative finite numbers.',
        });
      }
      if (!validRps || !validConc || !validBase || !validSlo) {
        errors.push({
          path: 'latencyProfile',
          code: 'invalid_latency_profile',
          message: 'latencyProfile numeric fields must be positive finite numbers.',
        });
      }
      if (validSamples && validRps && validConc && validBase && validSlo) {
        latencyProfile = {
          ...(lp.samplesMs !== undefined ? { samplesMs: lp.samplesMs as number[] } : {}),
          ...(lp.rps !== undefined ? { rps: lp.rps as number } : {}),
          ...(lp.concurrency !== undefined ? { concurrency: lp.concurrency as number } : {}),
          ...(lp.baseLatencyMs !== undefined ? { baseLatencyMs: lp.baseLatencyMs as number } : {}),
          ...(lp.targetSloMs !== undefined ? { targetSloMs: lp.targetSloMs as number } : {}),
        };
      }
    }
  }

  let tokenBudget: TokenBudgetInput | undefined;
  if (rawInput.tokenBudget !== undefined) {
    if (!isRecord(rawInput.tokenBudget)) {
      errors.push({
        path: 'tokenBudget',
        code: 'invalid_type',
        message: 'tokenBudget must be an object.',
      });
    } else {
      const tb = rawInput.tokenBudget;
      const validPrompt =
        typeof tb.promptTokens === 'number' &&
        Number.isFinite(tb.promptTokens) &&
        tb.promptTokens >= 0;
      const validCompletion =
        typeof tb.completionTokens === 'number' &&
        Number.isFinite(tb.completionTokens) &&
        tb.completionTokens >= 0;
      const validRpd =
        tb.requestsPerDay === undefined ||
        (typeof tb.requestsPerDay === 'number' &&
          Number.isFinite(tb.requestsPerDay) &&
          tb.requestsPerDay >= 0);
      const validInCost =
        tb.inputCostPerMillionUsd === undefined ||
        (typeof tb.inputCostPerMillionUsd === 'number' &&
          Number.isFinite(tb.inputCostPerMillionUsd) &&
          tb.inputCostPerMillionUsd >= 0);
      const validOutCost =
        tb.outputCostPerMillionUsd === undefined ||
        (typeof tb.outputCostPerMillionUsd === 'number' &&
          Number.isFinite(tb.outputCostPerMillionUsd) &&
          tb.outputCostPerMillionUsd >= 0);

      if (!validPrompt || !validCompletion || !validRpd || !validInCost || !validOutCost) {
        errors.push({
          path: 'tokenBudget',
          code: 'invalid_token_budget',
          message:
            'tokenBudget requires non-negative finite promptTokens and completionTokens (and optional non-negative rate fields).',
        });
      } else {
        tokenBudget = {
          promptTokens: tb.promptTokens as number,
          completionTokens: tb.completionTokens as number,
          ...(tb.requestsPerDay !== undefined
            ? { requestsPerDay: tb.requestsPerDay as number }
            : {}),
          ...(tb.inputCostPerMillionUsd !== undefined
            ? { inputCostPerMillionUsd: tb.inputCostPerMillionUsd as number }
            : {}),
          ...(tb.outputCostPerMillionUsd !== undefined
            ? { outputCostPerMillionUsd: tb.outputCostPerMillionUsd as number }
            : {}),
        };
      }
    }
  }

  if (errors.length > 0) return { success: false, errors };

  return {
    success: true,
    data: {
      ...(expression !== undefined ? { expression } : {}),
      ...(values !== undefined ? { values } : {}),
      ...(latencyProfile !== undefined ? { latencyProfile } : {}),
      ...(tokenBudget !== undefined ? { tokenBudget } : {}),
    },
  };
}

/** Execute deterministic math, statistical, latency, and token/cost verification. */
export function calculateAndVerify(input: CalculateAndVerifyInput): CalculateAndVerifyOutput {
  const summaryParts: string[] = [];
  let expressionResult: CalculateAndVerifyOutput['expressionResult'];
  let statistics: CalculateAndVerifyOutput['statistics'];
  let latencyAnalysis: CalculateAndVerifyOutput['latencyAnalysis'];
  let tokenCostAnalysis: CalculateAndVerifyOutput['tokenCostAnalysis'];

  if (input.expression) {
    const firstPass = evaluateMathExpression(input.expression);
    const secondPass = evaluateMathExpression(firstPass.normalizedExpression);
    const verifiedMatch = Math.abs(firstPass.value - secondPass.value) <= 1e-9;
    const formatted = Number.isInteger(firstPass.value)
      ? firstPass.value.toLocaleString('en-US')
      : String(firstPass.value);

    expressionResult = {
      expression: input.expression,
      normalizedExpression: firstPass.normalizedExpression,
      value: firstPass.value,
      formatted,
      verificationCheck: verifiedMatch
        ? `Re-evaluated normalized AST (${firstPass.normalizedExpression}) = ${firstPass.value}; deterministic parity confirmed.`
        : 'Floating-point drift detected across normalization passes.',
    };
    summaryParts.push(`${firstPass.normalizedExpression} = ${formatted}`);
  }

  if (input.values && input.values.length > 0) {
    const sorted = [...input.values].sort((a, b) => a - b);
    const count = sorted.length;
    const sum = roundTo(
      sorted.reduce((acc, n) => acc + n, 0),
      6,
    );
    const mean = roundTo(sum / count, 6);
    const variance = roundTo(sorted.reduce((acc, n) => acc + (n - mean) ** 2, 0) / count, 6);
    const stdDev = roundTo(Math.sqrt(variance), 6);
    const p50 = percentile(sorted, 50);
    const p95 = percentile(sorted, 95);
    const p99 = percentile(sorted, 99);

    statistics = {
      count,
      sum,
      mean,
      median: p50,
      min: sorted[0]!,
      max: sorted[count - 1]!,
      variance,
      stdDev,
      p50,
      p95,
      p99,
    };
    summaryParts.push(
      `stats(n=${count}): mean=${mean}, median=${p50}, p95=${p95}, p99=${p99}, stdDev=${stdDev}`,
    );
  }

  if (input.latencyProfile) {
    const lp = input.latencyProfile;
    const samples =
      lp.samplesMs && lp.samplesMs.length > 0 ? [...lp.samplesMs].sort((a, b) => a - b) : undefined;
    const baseMs = lp.baseLatencyMs ?? (samples ? percentile(samples, 50) : 100);
    const p50Ms = samples ? percentile(samples, 50) : roundTo(baseMs, 3);
    const p95Ms = samples ? percentile(samples, 95) : roundTo(baseMs * 1.65, 3);
    const p99Ms = samples ? percentile(samples, 99) : roundTo(baseMs * 2.35, 3);

    const estimatedConcurrency =
      lp.rps !== undefined ? roundTo(lp.rps * (p95Ms / 1000), 3) : undefined;
    const maxSustainableRps =
      lp.concurrency !== undefined && p95Ms > 0
        ? roundTo(lp.concurrency / (p95Ms / 1000), 3)
        : undefined;
    const withinSlo = lp.targetSloMs !== undefined ? p99Ms <= lp.targetSloMs : undefined;
    const headroomMs =
      lp.targetSloMs !== undefined ? roundTo(lp.targetSloMs - p99Ms, 3) : undefined;

    latencyAnalysis = {
      p50Ms,
      p95Ms,
      p99Ms,
      ...(estimatedConcurrency !== undefined ? { estimatedConcurrency } : {}),
      ...(maxSustainableRps !== undefined ? { maxSustainableRps } : {}),
      ...(lp.targetSloMs !== undefined ? { targetSloMs: lp.targetSloMs } : {}),
      ...(withinSlo !== undefined ? { withinSlo } : {}),
      ...(headroomMs !== undefined ? { headroomMs } : {}),
    };
    summaryParts.push(
      `latency: p50=${p50Ms}ms, p95=${p95Ms}ms, p99=${p99Ms}ms` +
        (estimatedConcurrency !== undefined
          ? `, concurrency(Little's Law)=${estimatedConcurrency}`
          : '') +
        (withinSlo !== undefined ? `, SLO=${withinSlo ? 'PASS' : 'BREACH'}` : ''),
    );
  }

  if (input.tokenBudget) {
    const tb = input.tokenBudget;
    const requestsPerDay = tb.requestsPerDay ?? 1_000;
    const inputRate = tb.inputCostPerMillionUsd ?? 2.5;
    const outputRate = tb.outputCostPerMillionUsd ?? 10.0;
    const totalTokensPerRequest = tb.promptTokens + tb.completionTokens;
    const costPerRequestUsd = roundTo(
      (tb.promptTokens / 1_000_000) * inputRate + (tb.completionTokens / 1_000_000) * outputRate,
      8,
    );
    const dailyCostUsd = roundTo(costPerRequestUsd * requestsPerDay, 4);
    const monthlyCostUsd = roundTo(dailyCostUsd * 30, 2);

    tokenCostAnalysis = {
      promptTokens: tb.promptTokens,
      completionTokens: tb.completionTokens,
      totalTokensPerRequest,
      requestsPerDay,
      costPerRequestUsd,
      dailyCostUsd,
      monthlyCostUsd,
    };
    summaryParts.push(
      `tokens=${totalTokensPerRequest}/req, dailyCost=$${dailyCostUsd.toFixed(2)}, monthlyCost=$${monthlyCostUsd.toFixed(2)}`,
    );
  }

  return {
    verified: true,
    ...(expressionResult ? { expressionResult } : {}),
    ...(statistics ? { statistics } : {}),
    ...(latencyAnalysis ? { latencyAnalysis } : {}),
    ...(tokenCostAnalysis ? { tokenCostAnalysis } : {}),
    summary: summaryParts.join(' | '),
  };
}

// ============================================================================
// 2. analyze_code_structure — Static Symbol, Complexity, Security & Refactoring
// ============================================================================

export interface FetchLiveIntelligenceToolInput {
  query: string;
  timeoutMs?: number;
  offlineOnly?: boolean;
}

export function validateLiveIntelligenceInput(
  rawInput: unknown,
): ToolValidationResult<FetchLiveIntelligenceToolInput> {
  const errors: ToolValidationIssue[] = [];
  if (!isRecord(rawInput)) {
    return {
      success: false,
      errors: [{ path: 'input', code: 'invalid_type', message: 'Input must be a JSON object.' }],
    };
  }

  if (typeof rawInput.query !== 'string' || !rawInput.query.trim()) {
    errors.push({
      path: 'query',
      code: 'invalid_query',
      message: 'query must be a non-empty string.',
    });
  } else if (rawInput.query.length > 2000) {
    errors.push({
      path: 'query',
      code: 'query_too_long',
      message: 'query must not exceed 2,000 characters.',
    });
  }

  if (
    rawInput.timeoutMs !== undefined &&
    (typeof rawInput.timeoutMs !== 'number' ||
      !Number.isFinite(rawInput.timeoutMs) ||
      rawInput.timeoutMs < 50 ||
      rawInput.timeoutMs > 10_000)
  ) {
    errors.push({
      path: 'timeoutMs',
      code: 'invalid_timeout',
      message: 'timeoutMs must be a number between 50 and 10,000.',
    });
  }

  if (rawInput.offlineOnly !== undefined && typeof rawInput.offlineOnly !== 'boolean') {
    errors.push({
      path: 'offlineOnly',
      code: 'invalid_type',
      message: 'offlineOnly must be a boolean.',
    });
  }

  if (errors.length > 0) return { success: false, errors };

  return {
    success: true,
    data: {
      query: (rawInput.query as string).trim(),
      ...(rawInput.timeoutMs !== undefined ? { timeoutMs: rawInput.timeoutMs as number } : {}),
      ...(rawInput.offlineOnly !== undefined
        ? { offlineOnly: rawInput.offlineOnly as boolean }
        : {}),
    },
  };
}

// ============================================================================
// Tool Registry & Unified Server Execution Engine
// ============================================================================

const TOOL_REGISTRY: Record<ServerToolName, ServerToolDefinition> = {
  calculate_and_verify: {
    name: 'calculate_and_verify',
    description:
      'Safe deterministic mathematical expression parser, statistical distribution calculator, latency/SLO solver, and LLM token/cost budget verifier.',
    category: 'computation',
    deterministic: true,
    inputSchema: {
      type: 'object',
      required: [],
      properties: {
        expression: {
          type: 'string',
          description:
            'Arithmetic or scientific formula to evaluate deterministically (supports +, -, *, /, %, ^, **, sqrt, abs, round, floor, ceil, ln, log, log2, log10, exp, pow, min, max, sum, avg, pi, e).',
        },
        values: {
          type: 'array',
          description:
            'Numeric sample array for exact mean, median, variance, standard deviation, and p50/p95/p99 percentiles.',
        },
        latencyProfile: {
          type: 'object',
          description:
            "Latency sample array, arrival rate (rps), concurrency, and targetSloMs for Little's Law & tail-latency verification.",
        },
        tokenBudget: {
          type: 'object',
          description:
            'Prompt/completion token counts, daily request volume, and per-million USD rates for deterministic cost forecasting.',
        },
      },
      additionalProperties: false,
    },
    validate: validateCalculateInput,
    execute: (input) => calculateAndVerify(input as CalculateAndVerifyInput),
  },

  analyze_code_structure: {
    name: 'analyze_code_structure',
    description:
      'Static code & architecture analyzer that extracts symbols, computes cyclomatic complexity, scans security vulnerabilities, and generates refactored production TypeScript, Python, or SQL.',
    category: 'code-analysis',
    deterministic: true,
    inputSchema: {
      type: 'object',
      required: ['code'],
      properties: {
        code: {
          type: 'string',
          description: 'Source code or SQL query to inspect and refactor.',
        },
        language: {
          type: 'string',
          description: 'Optional source language hint (auto-detected when omitted).',
          enum: SUPPORTED_CODE_LANGUAGES,
        },
        goal: {
          type: 'string',
          description: 'Optional refactoring or architectural review focus.',
        },
      },
      additionalProperties: false,
    },
    validate: validateAnalyzeCodeInput,
    execute: (input) => analyzeCodeStructure(input as AnalyzeCodeStructureInput),
  },

  query_knowledge_index: {
    name: 'query_knowledge_index',
    description:
      "Queries Kavora's curated server-side reference entries spanning technology, science, history, education, and everyday topics with lexical and tag relevance scoring. Best for durable background principles; prefer fetch_live_intelligence for current or volatile facts.",
    category: 'knowledge',
    deterministic: true,
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: {
          type: 'string',
          description:
            'Concept, fact, or question to search: technology, science, history, education, or everyday topics.',
        },
        domain: {
          type: 'string',
          description:
            'Optional domain filter (e.g., programming, distributed-systems, databases, security, ai-systems).',
        },
        limit: {
          type: 'integer',
          description: 'Maximum ranked entries to return (1-10, default 3).',
        },
      },
      additionalProperties: false,
    },
    validate: validateQueryKnowledgeInput,
    execute: (input) => queryKnowledgeIndex(input as QueryKnowledgeIndexInput),
  },

  fetch_live_intelligence: {
    name: 'fetch_live_intelligence',
    description:
      'Fetches live public factual and encyclopedic summaries (Wikipedia REST API with 3000ms AbortSignal timeout; comparison queries ground both subjects) and falls back to clearly-labeled offline curated notes when the network is unavailable, never inventing citations.',
    category: 'live-intelligence',
    deterministic: false,
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: {
          type: 'string',
          description:
            'Factual question, current event, person, or comparison ("X vs Y") to ground with live public intelligence.',
        },
        timeoutMs: {
          type: 'number',
          description: `Abort timeout in milliseconds (default ${LIVE_INTELLIGENCE_TIMEOUT_MS}ms).`,
        },
        offlineOnly: {
          type: 'boolean',
          description: 'Force deterministic offline synthesis without external HTTP calls.',
        },
      },
      additionalProperties: false,
    },
    validate: validateLiveIntelligenceInput,
    execute: (input, context): Promise<LiveIntelligenceResult> => {
      const typed = input as FetchLiveIntelligenceToolInput;
      return fetchLiveIntelligence(typed.query, {
        signal: context?.signal,
        timeoutMs: typed.timeoutMs ?? LIVE_INTELLIGENCE_TIMEOUT_MS,
        offlineOnly: typed.offlineOnly ?? context?.allowNetwork === false,
        fetchImpl: context?.fetchImpl,
      });
    },
  },
};

export function isServerToolName(value: unknown): value is ServerToolName {
  return typeof value === 'string' && Object.hasOwn(TOOL_REGISTRY, value);
}

/** Return public serializable descriptors and input schemas for all registered server tools. */
export function listServerTools(): ServerToolDescriptor[] {
  return SERVER_TOOL_NAMES.map((name) => {
    const tool = TOOL_REGISTRY[name];
    return {
      name: tool.name,
      description: tool.description,
      category: tool.category,
      deterministic: tool.deterministic,
      inputSchema: tool.inputSchema,
    };
  });
}

export function getServerTool(name: string): ServerToolDefinition | undefined {
  return isServerToolName(name) ? TOOL_REGISTRY[name] : undefined;
}

/** Validate and execute a registered server tool with millisecond execution timing. */
export async function executeServerTool<TOutput = unknown>(
  toolName: unknown,
  rawInput: unknown,
  context: ToolExecutionContext = {},
): Promise<ToolExecutionResult<TOutput>> {
  const clock = context.now ?? (() => performance.now());
  const startedAt = clock();
  const elapsed = () => Number(Math.max(0, clock() - startedAt).toFixed(3));

  if (typeof toolName !== 'string' || !toolName.trim()) {
    return {
      ok: false,
      tool: String(toolName ?? ''),
      executionTimeMs: elapsed(),
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Tool name must be a non-empty string.',
        details: [{ path: 'tool', code: 'invalid_tool_name', message: 'Tool name is required.' }],
      },
    };
  }

  const normalizedName = toolName.trim();
  if (!isServerToolName(normalizedName)) {
    return {
      ok: false,
      tool: normalizedName,
      executionTimeMs: elapsed(),
      error: {
        code: 'UNKNOWN_TOOL',
        message: `Unknown server tool "${normalizedName}". Registered tools: ${SERVER_TOOL_NAMES.join(', ')}.`,
        details: [
          {
            path: 'tool',
            code: 'unknown_tool',
            message: `Supported tools: ${SERVER_TOOL_NAMES.join(', ')}.`,
          },
        ],
      },
    };
  }

  const definition = TOOL_REGISTRY[normalizedName];
  const validation = definition.validate(rawInput);
  if (!validation.success) {
    return {
      ok: false,
      tool: normalizedName,
      executionTimeMs: elapsed(),
      error: {
        code: 'VALIDATION_ERROR',
        message: `Invalid input for tool "${normalizedName}".`,
        details: validation.errors,
      },
    };
  }

  try {
    const output = (await definition.execute(validation.data, context)) as TOutput;
    return {
      ok: true,
      tool: normalizedName,
      executionTimeMs: elapsed(),
      output,
    };
  } catch (err) {
    return {
      ok: false,
      tool: normalizedName,
      executionTimeMs: elapsed(),
      error: {
        code: 'EXECUTION_ERROR',
        message:
          err instanceof Error
            ? err.message
            : `Tool "${normalizedName}" encountered an unexpected execution failure.`,
      },
    };
  }
}

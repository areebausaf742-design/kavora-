/**
 * Kavora token & context budget estimator.
 *
 * Pure, dependency-free utilities for estimating token counts for plain
 * text, code blocks, Markdown documents, and multi-turn message arrays.
 * Also provides context-window utilization, compact telemetry labels, and
 * cost estimation.
 *
 * Estimation heuristic (documented, deterministic):
 * - Plain English prose averages ~4 characters per token (OpenAI guidance).
 * - Code is denser (more symbols, shorter identifiers), so ~3.5 chars/token.
 * - Each chat turn adds a small fixed overhead for role/separator tokens,
 *   mirroring chat-template framing in real tokenizers.
 */

/** Default maximum context window in tokens. */
export const MAX_CONTEXT_TOKENS = 128_000;

/** Average characters per token for plain prose. */
export const CHARS_PER_TOKEN = 4;

/** Average characters per token for code (denser than prose). */
export const CODE_CHARS_PER_TOKEN = 3.5;

/** Fixed per-message overhead (role + separators) in tokens. */
export const MESSAGE_OVERHEAD_TOKENS = 4;

/** Fixed overhead added when a message carries a code artifact. */
export const ARTIFACT_OVERHEAD_TOKENS = 8;

/** Fraction of the window at/above which usage is considered "near limit". */
export const NEAR_LIMIT_THRESHOLD = 0.9;

/** Minimal structural shape for token estimation (compatible with Kavora Message). */
export interface EstimatorMessage {
  role: string;
  content: string;
  thoughts?: readonly string[] | null;
  artifact?: { code: string; language?: string } | null;
}

/** Context-window utilization snapshot. */
export interface ContextUsage {
  tokens: number;
  maxTokens: number;
  /** Percentage of the window used (0–100, may exceed 100 when over limit). */
  usedPercentage: number;
  remainingTokens: number;
  remainingPercentage: number;
  isNearLimit: boolean;
  isOverLimit: boolean;
}

/** Per-model pricing in USD per 1M tokens. */
export interface ModelPricing {
  inputPerMillionUsd: number;
  outputPerMillionUsd: number;
}

/** Built-in pricing table (USD per 1M tokens). */
export const MODEL_PRICING: Record<string, ModelPricing> = {
  kavora: { inputPerMillionUsd: 1.5, outputPerMillionUsd: 6 },
  pro: { inputPerMillionUsd: 5, outputPerMillionUsd: 15 },
  light: { inputPerMillionUsd: 0.5, outputPerMillionUsd: 2 },
};

function sanitizeNonNegative(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, value);
}

function sanitizeMaxTokens(maxTokens: number): number {
  if (!Number.isFinite(maxTokens) || maxTokens <= 0) return MAX_CONTEXT_TOKENS;
  return Math.floor(maxTokens);
}

/**
 * Estimate tokens for plain text.
 * Empty or whitespace-only input returns 0; any other non-empty text
 * returns at least 1.
 */
export function estimateTokens(text: string): number {
  if (typeof text !== 'string' || !text.trim()) return 0;
  return Math.max(1, Math.ceil(text.length / CHARS_PER_TOKEN));
}

/**
 * Estimate tokens for a code block.
 * Code uses a denser divisor than prose because symbols and short
 * identifiers tokenize more tightly.
 */
export function estimateCodeTokens(code: string): number {
  if (typeof code !== 'string' || !code.trim()) return 0;
  return Math.max(1, Math.ceil(code.length / CODE_CHARS_PER_TOKEN));
}

/**
 * Estimate tokens for a Markdown document.
 * Fenced code blocks (``` ... ```) are estimated with the code rate;
 * everything outside fences uses the prose rate. An unclosed fence
 * treats the remainder of the document as code.
 */
export function estimateMarkdownTokens(markdown: string): number {
  if (typeof markdown !== 'string' || !markdown.trim()) return 0;
  const fencePattern = /```[^\n]*\n?([\s\S]*?)(?:```|$)/g;
  let total = 0;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = fencePattern.exec(markdown)) !== null) {
    total += estimateTokens(markdown.slice(lastIndex, match.index));
    total += estimateCodeTokens(match[1] ?? '');
    lastIndex = fencePattern.lastIndex;
  }
  total += estimateTokens(markdown.slice(lastIndex));
  return total;
}

/**
 * Estimate tokens for a single chat message, including role overhead,
 * reasoning thoughts, and any attached code artifact.
 */
export function estimateMessageTokens(message: EstimatorMessage): number {
  if (!message || typeof message !== 'object') return 0;
  let total = MESSAGE_OVERHEAD_TOKENS;
  total += estimateTokens(typeof message.content === 'string' ? message.content : '');
  if (Array.isArray(message.thoughts)) {
    for (const thought of message.thoughts) {
      total += estimateTokens(typeof thought === 'string' ? thought : '');
    }
  }
  if (message.artifact && typeof message.artifact.code === 'string') {
    total += ARTIFACT_OVERHEAD_TOKENS;
    total += estimateCodeTokens(message.artifact.code);
  }
  return total;
}

/** Estimate tokens for a multi-turn message array. */
export function estimateMessagesTokens(messages: readonly EstimatorMessage[]): number {
  if (!Array.isArray(messages) || messages.length === 0) return 0;
  let total = 0;
  for (const message of messages) {
    total += estimateMessageTokens(message);
  }
  return total;
}

/**
 * Compute context-window utilization for a token count.
 * Defaults to the 128k window; pass a custom `maxTokens` for other models.
 */
export function getContextUsage(tokens: number, maxTokens: number = MAX_CONTEXT_TOKENS): ContextUsage {
  const safeTokens = sanitizeNonNegative(tokens);
  const safeMax = sanitizeMaxTokens(maxTokens);
  const usedPercentage = (safeTokens / safeMax) * 100;
  const remainingTokens = Math.max(0, safeMax - safeTokens);
  return {
    tokens: safeTokens,
    maxTokens: safeMax,
    usedPercentage,
    remainingTokens,
    remainingPercentage: (remainingTokens / safeMax) * 100,
    isNearLimit: usedPercentage >= NEAR_LIMIT_THRESHOLD * 100,
    isOverLimit: safeTokens > safeMax,
  };
}

/**
 * Format a token count compactly: 950 → "950", 1400 → "1.4k",
 * 128000 → "128k", 1200000 → "1.2M".
 */
export function formatCompactTokens(tokens: number): string {
  const safe = sanitizeNonNegative(tokens);
  if (safe < 1000) return String(Math.floor(safe));
  if (safe < 999_950) {
    const rounded = Math.round((safe / 1000) * 10) / 10;
    return `${Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)}k`;
  }
  const rounded = Math.round((safe / 1_000_000) * 10) / 10;
  return `${Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)}M`;
}

/**
 * Format a compact telemetry label, e.g. "1.4k / 128k ctx · 1.1%".
 */
export function formatTelemetryLabel(tokens: number, maxTokens: number = MAX_CONTEXT_TOKENS): string {
  const safeTokens = sanitizeNonNegative(tokens);
  const safeMax = sanitizeMaxTokens(maxTokens);
  const percentage = (safeTokens / safeMax) * 100;
  return `${formatCompactTokens(safeTokens)} / ${formatCompactTokens(safeMax)} ctx · ${percentage.toFixed(1)}%`;
}

/** Look up pricing for a model id, falling back to the default model. */
export function getModelPricing(modelId: string): ModelPricing {
  return MODEL_PRICING[modelId] ?? MODEL_PRICING.kavora;
}

/**
 * Estimate USD cost for given input/output token counts.
 * Returns the raw (unrounded) USD amount.
 */
export function estimateCost(
  inputTokens: number,
  outputTokens: number,
  pricing: ModelPricing,
): number {
  const input = sanitizeNonNegative(inputTokens);
  const output = sanitizeNonNegative(outputTokens);
  const inputRate = sanitizeNonNegative(pricing.inputPerMillionUsd);
  const outputRate = sanitizeNonNegative(pricing.outputPerMillionUsd);
  return (input / 1_000_000) * inputRate + (output / 1_000_000) * outputRate;
}

/**
 * Estimate the cost of a conversation: input tokens are derived from the
 * message array; output tokens are supplied by the caller (e.g. expected
 * completion length).
 */
export function estimateSessionCost(
  messages: readonly EstimatorMessage[],
  pricing: ModelPricing,
  outputTokens: number = 0,
): { inputTokens: number; outputTokens: number; totalUsd: number } {
  const inputTokens = estimateMessagesTokens(messages);
  const safeOutput = sanitizeNonNegative(outputTokens);
  return {
    inputTokens,
    outputTokens: safeOutput,
    totalUsd: estimateCost(inputTokens, safeOutput, pricing),
  };
}

/**
 * Format a USD amount for display: small amounts keep 4 decimals
 * (e.g. "$0.0035"), larger amounts use 2 decimals (e.g. "$1.25").
 */
export function formatCost(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return '$0.00';
  if (usd < 1) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

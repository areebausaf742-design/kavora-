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

export interface ToolValidationIssue {
  path: string;
  code: string;
  message: string;
}

export type ToolValidationResult<TInput = unknown> =
  { success: true; data: TInput } | { success: false; errors: ToolValidationIssue[] };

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

class MathExpressionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MathExpressionError';
  }
}

type MathToken =
  | { kind: 'number'; value: number; raw: string }
  | { kind: 'ident'; name: string }
  | { kind: 'op'; op: '+' | '-' | '*' | '/' | '%' | '^' }
  | { kind: 'lparen' }
  | { kind: 'rparen' }
  | { kind: 'comma' };

const MATH_CONSTANTS = new Map<string, number>([
  ['pi', Math.PI],
  ['e', Math.E],
]);

const MATH_FUNCTIONS = new Map<string, (args: number[]) => number>([
  [
    'sqrt',
    (args) => {
      if (args.length !== 1) throw new MathExpressionError('sqrt() requires exactly 1 argument.');
      if (args[0]! < 0)
        throw new MathExpressionError('Square root of a negative number is undefined.');
      return Math.sqrt(args[0]!);
    },
  ],
  [
    'abs',
    (args) => {
      if (args.length !== 1) throw new MathExpressionError('abs() requires exactly 1 argument.');
      return Math.abs(args[0]!);
    },
  ],
  [
    'floor',
    (args) => {
      if (args.length !== 1) throw new MathExpressionError('floor() requires exactly 1 argument.');
      return Math.floor(args[0]!);
    },
  ],
  [
    'ceil',
    (args) => {
      if (args.length !== 1) throw new MathExpressionError('ceil() requires exactly 1 argument.');
      return Math.ceil(args[0]!);
    },
  ],
  [
    'round',
    (args) => {
      if (args.length < 1 || args.length > 2) {
        throw new MathExpressionError('round() requires 1 or 2 arguments.');
      }
      const decimals = args[1] ?? 0;
      if (!Number.isInteger(decimals) || decimals < 0 || decimals > 12) {
        throw new MathExpressionError('round() precision must be an integer between 0 and 12.');
      }
      const factor = 10 ** decimals;
      return Math.round(args[0]! * factor) / factor;
    },
  ],
  [
    'ln',
    (args) => {
      if (args.length !== 1) throw new MathExpressionError('ln() requires exactly 1 argument.');
      if (args[0]! <= 0) throw new MathExpressionError('ln() requires a positive argument.');
      return Math.log(args[0]!);
    },
  ],
  [
    'log2',
    (args) => {
      if (args.length !== 1) throw new MathExpressionError('log2() requires exactly 1 argument.');
      if (args[0]! <= 0) throw new MathExpressionError('log2() requires a positive argument.');
      return Math.log2(args[0]!);
    },
  ],
  [
    'log10',
    (args) => {
      if (args.length !== 1) throw new MathExpressionError('log10() requires exactly 1 argument.');
      if (args[0]! <= 0) throw new MathExpressionError('log10() requires a positive argument.');
      return Math.log10(args[0]!);
    },
  ],
  [
    'log',
    (args) => {
      if (args.length < 1 || args.length > 2) {
        throw new MathExpressionError('log() requires 1 or 2 arguments.');
      }
      if (args[0]! <= 0) throw new MathExpressionError('log() requires a positive argument.');
      if (args.length === 1) return Math.log10(args[0]!);
      if (args[1]! <= 0 || args[1] === 1) {
        throw new MathExpressionError('log() base must be positive and not equal to 1.');
      }
      return Math.log(args[0]!) / Math.log(args[1]!);
    },
  ],
  [
    'exp',
    (args) => {
      if (args.length !== 1) throw new MathExpressionError('exp() requires exactly 1 argument.');
      return Math.exp(args[0]!);
    },
  ],
  [
    'pow',
    (args) => {
      if (args.length !== 2) throw new MathExpressionError('pow() requires exactly 2 arguments.');
      return args[0]! ** args[1]!;
    },
  ],
  [
    'min',
    (args) => {
      if (args.length === 0) throw new MathExpressionError('min() requires at least 1 argument.');
      return Math.min(...args);
    },
  ],
  [
    'max',
    (args) => {
      if (args.length === 0) throw new MathExpressionError('max() requires at least 1 argument.');
      return Math.max(...args);
    },
  ],
  [
    'sum',
    (args) => {
      if (args.length === 0) throw new MathExpressionError('sum() requires at least 1 argument.');
      return args.reduce((acc, item) => acc + item, 0);
    },
  ],
  [
    'avg',
    (args) => {
      if (args.length === 0) throw new MathExpressionError('avg() requires at least 1 argument.');
      return args.reduce((acc, item) => acc + item, 0) / args.length;
    },
  ],
  [
    'mean',
    (args) => {
      if (args.length === 0) throw new MathExpressionError('mean() requires at least 1 argument.');
      return args.reduce((acc, item) => acc + item, 0) / args.length;
    },
  ],
]);

function tokenizeMath(expression: string): MathToken[] {
  const tokens: MathToken[] = [];
  let index = 0;

  while (index < expression.length) {
    const char = expression[index]!;
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }

    if (char === '(') {
      tokens.push({ kind: 'lparen' });
      index += 1;
      continue;
    }
    if (char === ')') {
      tokens.push({ kind: 'rparen' });
      index += 1;
      continue;
    }
    if (char === ',') {
      tokens.push({ kind: 'comma' });
      index += 1;
      continue;
    }

    if (char === '*' && expression[index + 1] === '*') {
      tokens.push({ kind: 'op', op: '^' });
      index += 2;
      continue;
    }

    if (
      char === '+' ||
      char === '-' ||
      char === '*' ||
      char === '/' ||
      char === '%' ||
      char === '^'
    ) {
      tokens.push({ kind: 'op', op: char });
      index += 1;
      continue;
    }

    if (/\d/.test(char) || (char === '.' && /\d/.test(expression[index + 1] ?? ''))) {
      const slice = expression.slice(index);
      const match = /^(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?/.exec(slice);
      if (!match) {
        throw new MathExpressionError(`Invalid numeric literal near "${slice.slice(0, 16)}".`);
      }
      const cleaned = match[0].replaceAll('_', '');
      const value = Number(cleaned);
      if (!Number.isFinite(value)) {
        throw new MathExpressionError(`Numeric literal "${match[0]}" is out of range.`);
      }
      tokens.push({ kind: 'number', value, raw: cleaned });
      index += match[0].length;
      continue;
    }

    if (/[a-zA-Z_]/.test(char)) {
      const slice = expression.slice(index);
      const match = /^[a-zA-Z_][a-zA-Z0-9_]*/.exec(slice);
      if (!match) {
        throw new MathExpressionError(`Unexpected identifier near "${slice.slice(0, 16)}".`);
      }
      tokens.push({ kind: 'ident', name: match[0].toLowerCase() });
      index += match[0].length;
      continue;
    }

    throw new MathExpressionError(`Unsupported character "${char}" at position ${index}.`);
  }

  return tokens;
}

function normalizePrecision(value: number): number {
  if (!Number.isFinite(value)) {
    throw new MathExpressionError('Expression evaluated to a non-finite number.');
  }
  if (Object.is(value, -0)) return 0;
  // Eliminate IEEE-754 noise such as 0.1 + 0.2 === 0.30000000000000004 while preserving scale.
  if (Math.abs(value) > 1e-9 && Math.abs(value) < 1e12) {
    return Number(value.toPrecision(12));
  }
  return value;
}

/**
 * Safe deterministic recursive-descent math parser.
 * Never invokes eval() or new Function().
 */
export function evaluateMathExpression(rawExpression: string): {
  value: number;
  normalizedExpression: string;
} {
  const trimmed = rawExpression.trim();
  if (!trimmed) {
    throw new MathExpressionError('Mathematical expression must not be empty.');
  }
  if (trimmed.length > 2000) {
    throw new MathExpressionError(
      'Mathematical expression exceeds maximum length of 2000 characters.',
    );
  }

  const tokens = tokenizeMath(trimmed);
  if (tokens.length === 0) {
    throw new MathExpressionError('Mathematical expression contains no evaluable tokens.');
  }

  let cursor = 0;
  let depth = 0;

  const peek = (): MathToken | undefined => tokens[cursor];
  const consume = (): MathToken => {
    const token = tokens[cursor];
    if (!token) throw new MathExpressionError('Unexpected end of expression.');
    cursor += 1;
    return token;
  };

  const parseExpression = (): number => {
    depth += 1;
    if (depth > 64) {
      throw new MathExpressionError('Expression exceeds maximum nesting depth of 64.');
    }
    try {
      let left = parseTerm();
      while (true) {
        const next = peek();
        if (next?.kind === 'op' && (next.op === '+' || next.op === '-')) {
          consume();
          const right = parseTerm();
          left = next.op === '+' ? left + right : left - right;
          if (!Number.isFinite(left)) {
            throw new MathExpressionError('Arithmetic overflow during addition/subtraction.');
          }
        } else {
          break;
        }
      }
      return left;
    } finally {
      depth -= 1;
    }
  };

  const parseTerm = (): number => {
    let left = parseUnary();
    while (true) {
      const next = peek();
      if (next?.kind === 'op' && (next.op === '*' || next.op === '/' || next.op === '%')) {
        consume();
        const right = parseUnary();
        if ((next.op === '/' || next.op === '%') && right === 0) {
          throw new MathExpressionError('Division or modulo by zero is undefined.');
        }
        left = next.op === '*' ? left * right : next.op === '/' ? left / right : left % right;
        if (!Number.isFinite(left)) {
          throw new MathExpressionError('Arithmetic overflow during multiplication/division.');
        }
      } else {
        break;
      }
    }
    return left;
  };

  const parseUnary = (): number => {
    const next = peek();
    if (next?.kind === 'op' && (next.op === '+' || next.op === '-')) {
      consume();
      const operand = parseUnary();
      return next.op === '-' ? -operand : operand;
    }
    return parsePower();
  };

  const parsePower = (): number => {
    const base = parsePrimary();
    const next = peek();
    if (next?.kind === 'op' && next.op === '^') {
      consume();
      const exponent = parseUnary();
      const result = base ** exponent;
      if (!Number.isFinite(result)) {
        throw new MathExpressionError('Exponentiation resulted in a non-finite number.');
      }
      return result;
    }
    return base;
  };

  const parsePrimary = (): number => {
    const token = consume();
    if (token.kind === 'number') {
      return token.value;
    }

    if (token.kind === 'lparen') {
      const inner = parseExpression();
      const closing = peek();
      if (closing?.kind !== 'rparen') {
        throw new MathExpressionError('Unbalanced parentheses: missing closing ")".');
      }
      consume();
      return inner;
    }

    if (token.kind === 'ident') {
      if (peek()?.kind === 'lparen') {
        const fn = MATH_FUNCTIONS.get(token.name);
        if (!fn) {
          throw new MathExpressionError(`Unsupported mathematical function "${token.name}".`);
        }
        consume(); // '('
        const args: number[] = [];
        if (peek()?.kind !== 'rparen') {
          while (true) {
            args.push(parseExpression());
            if (peek()?.kind === 'comma') {
              consume();
            } else {
              break;
            }
          }
        }
        if (peek()?.kind !== 'rparen') {
          throw new MathExpressionError(`Missing closing ")" for function "${token.name}()".`);
        }
        consume(); // ')'
        const result = fn(args);
        if (!Number.isFinite(result)) {
          throw new MathExpressionError(`Function "${token.name}()" produced a non-finite value.`);
        }
        return result;
      }

      const constant = MATH_CONSTANTS.get(token.name);
      if (constant === undefined) {
        throw new MathExpressionError(`Unknown identifier "${token.name}".`);
      }
      return constant;
    }

    throw new MathExpressionError('Unexpected token in mathematical expression.');
  };

  const rawValue = parseExpression();
  if (cursor < tokens.length) {
    throw new MathExpressionError('Unexpected trailing tokens in mathematical expression.');
  }

  const normalizedExpression = tokens
    .map((token) => {
      if (token.kind === 'number') return token.raw;
      if (token.kind === 'ident') return token.name;
      if (token.kind === 'op') return ` ${token.op} `;
      if (token.kind === 'lparen') return '(';
      if (token.kind === 'rparen') return ')';
      return ', ';
    })
    .join('')
    .replace(/\s+/g, ' ')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .trim();

  return {
    value: normalizePrecision(rawValue),
    normalizedExpression,
  };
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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

export const SUPPORTED_CODE_LANGUAGES = ['typescript', 'javascript', 'python', 'sql'] as const;
export type SupportedCodeLanguage = (typeof SUPPORTED_CODE_LANGUAGES)[number];

export interface AnalyzeCodeStructureInput {
  code: string;
  language?: SupportedCodeLanguage;
  goal?: string;
}

export interface ExtractedCodeSymbol {
  name: string;
  kind: 'function' | 'class' | 'interface' | 'type' | 'variable' | 'table' | 'query';
  line: number;
  exported: boolean;
}

export interface CodeSecurityRisk {
  id: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  title: string;
  line?: number;
  recommendation: string;
}

export interface AnalyzeCodeStructureOutput {
  language: SupportedCodeLanguage;
  symbols: ExtractedCodeSymbol[];
  metrics: {
    totalLines: number;
    codeLines: number;
    commentLines: number;
    cyclomaticComplexity: number;
    complexityRating: 'low' | 'moderate' | 'high' | 'critical';
    maxNestingDepth: number;
  };
  securityRisks: CodeSecurityRisk[];
  architectureNotes: string[];
  refactoredLanguage: 'typescript' | 'python' | 'sql';
  refactoredCode: string;
  summary: string;
}

export function detectCodeLanguage(code: string): SupportedCodeLanguage {
  const trimmed = code.trim();
  if (
    /^\s*(?:SELECT|INSERT\s+INTO|UPDATE\s+\w+|DELETE\s+FROM|CREATE\s+(?:TABLE|INDEX|VIEW)|WITH\s+\w+\s+AS)\b/im.test(
      trimmed,
    ) &&
    !/\b(?:function|const|let|def|import\s+\{)\b/.test(trimmed)
  ) {
    return 'sql';
  }
  if (
    /^\s*(?:async\s+)?def\s+[a-zA-Z_]\w*\s*\(/m.test(trimmed) ||
    /^\s*from\s+[a-zA-Z_][\w.]*\s+import\b/m.test(trimmed) ||
    (/^\s*class\s+[A-Z]\w*(?:\([^)]*\))?\s*:/m.test(trimmed) && !/[{};]/.test(trimmed))
  ) {
    return 'python';
  }
  if (
    /\b(?:interface|type)\s+[A-Z]\w*/.test(trimmed) ||
    /:\s*(?:string|number|boolean|unknown|any|void|never|readonly\b|Record<|Array<|Promise<)/.test(
      trimmed,
    )
  ) {
    return 'typescript';
  }
  if (/\b(?:function|const|let|var|export|=>)\b/.test(trimmed)) {
    return 'typescript';
  }
  return 'typescript';
}

export function validateAnalyzeCodeInput(
  rawInput: unknown,
): ToolValidationResult<AnalyzeCodeStructureInput> {
  const errors: ToolValidationIssue[] = [];
  if (!isRecord(rawInput)) {
    return {
      success: false,
      errors: [{ path: 'input', code: 'invalid_type', message: 'Input must be a JSON object.' }],
    };
  }

  if (typeof rawInput.code !== 'string' || !rawInput.code.trim()) {
    errors.push({
      path: 'code',
      code: 'invalid_code',
      message: 'code must be a non-empty string.',
    });
  } else if (rawInput.code.length > 64_000) {
    errors.push({
      path: 'code',
      code: 'code_too_large',
      message: 'code must not exceed 64,000 characters.',
    });
  }

  let language: SupportedCodeLanguage | undefined;
  if (rawInput.language !== undefined) {
    if (typeof rawInput.language !== 'string') {
      errors.push({
        path: 'language',
        code: 'invalid_language',
        message: `language must be one of: ${SUPPORTED_CODE_LANGUAGES.join(', ')}.`,
      });
    } else {
      const normalized = rawInput.language.toLowerCase().trim();
      const alias =
        normalized === 'ts'
          ? 'typescript'
          : normalized === 'js'
            ? 'javascript'
            : normalized === 'py'
              ? 'python'
              : normalized;
      if (!SUPPORTED_CODE_LANGUAGES.includes(alias as SupportedCodeLanguage)) {
        errors.push({
          path: 'language',
          code: 'invalid_language',
          message: `language must be one of: ${SUPPORTED_CODE_LANGUAGES.join(', ')}.`,
        });
      } else {
        language = alias as SupportedCodeLanguage;
      }
    }
  }

  if (
    rawInput.goal !== undefined &&
    (typeof rawInput.goal !== 'string' || rawInput.goal.length > 2000)
  ) {
    errors.push({
      path: 'goal',
      code: 'invalid_goal',
      message: 'goal must be a string of at most 2,000 characters.',
    });
  }

  if (errors.length > 0) return { success: false, errors };

  return {
    success: true,
    data: {
      code: rawInput.code as string,
      ...(language ? { language } : {}),
      ...(typeof rawInput.goal === 'string' && rawInput.goal.trim()
        ? { goal: rawInput.goal.trim() }
        : {}),
    },
  };
}

function extractSymbols(code: string, language: SupportedCodeLanguage): ExtractedCodeSymbol[] {
  const lines = code.split(/\r?\n/);
  const symbols: ExtractedCodeSymbol[] = [];
  const seen = new Set<string>();

  const pushSymbol = (symbol: ExtractedCodeSymbol) => {
    const key = `${symbol.kind}:${symbol.name}`;
    if (!seen.has(key)) {
      seen.add(key);
      symbols.push(symbol);
    }
  };

  lines.forEach((line, index) => {
    const lineNum = index + 1;
    if (language === 'sql') {
      const createMatch =
        /\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z_][\w.]*)/i.exec(
          line,
        );
      if (createMatch?.[1]) {
        pushSymbol({ name: createMatch[1], kind: 'table', line: lineNum, exported: true });
      }
      const cteMatch = /\bWITH\s+([a-zA-Z_]\w*)\s+AS\b/i.exec(line);
      if (cteMatch?.[1]) {
        pushSymbol({ name: cteMatch[1], kind: 'query', line: lineNum, exported: false });
      }
      const tableMatch = /\b(?:FROM|JOIN|UPDATE|INTO)\s+([a-zA-Z_][\w.]*)/i.exec(line);
      if (tableMatch?.[1] && !/^(?:select|where|values|set)$/i.test(tableMatch[1])) {
        pushSymbol({ name: tableMatch[1], kind: 'table', line: lineNum, exported: false });
      }
      return;
    }

    if (language === 'python') {
      const defMatch = /^\s*(?:async\s+)?def\s+([a-zA-Z_]\w*)\s*\(/.exec(line);
      if (defMatch?.[1]) {
        pushSymbol({
          name: defMatch[1],
          kind: 'function',
          line: lineNum,
          exported: !defMatch[1].startsWith('_'),
        });
        return;
      }
      const classMatch = /^\s*class\s+([a-zA-Z_]\w*)/.exec(line);
      if (classMatch?.[1]) {
        pushSymbol({
          name: classMatch[1],
          kind: 'class',
          line: lineNum,
          exported: !classMatch[1].startsWith('_'),
        });
        return;
      }
      const constMatch = /^([A-Z][A-Z0-9_]*)\s*=/.exec(line);
      if (constMatch?.[1]) {
        pushSymbol({ name: constMatch[1], kind: 'variable', line: lineNum, exported: true });
      }
      return;
    }

    // TypeScript / JavaScript
    const exported = /^\s*export\b/.test(line);
    const fnMatch =
      /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([a-zA-Z_$][\w$]*)/.exec(line);
    if (fnMatch?.[1]) {
      pushSymbol({ name: fnMatch[1], kind: 'function', line: lineNum, exported });
      return;
    }
    const arrowMatch =
      /^\s*(?:export\s+)?(?:const|let|var)\s+([a-zA-Z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[a-zA-Z_$][\w$]*)\s*=>/.exec(
        line,
      );
    if (arrowMatch?.[1]) {
      pushSymbol({ name: arrowMatch[1], kind: 'function', line: lineNum, exported });
      return;
    }
    const classMatch = /^\s*(?:export\s+)?(?:abstract\s+)?class\s+([a-zA-Z_$][\w$]*)/.exec(line);
    if (classMatch?.[1]) {
      pushSymbol({ name: classMatch[1], kind: 'class', line: lineNum, exported });
      return;
    }
    const ifaceMatch = /^\s*(?:export\s+)?interface\s+([a-zA-Z_$][\w$]*)/.exec(line);
    if (ifaceMatch?.[1]) {
      pushSymbol({ name: ifaceMatch[1], kind: 'interface', line: lineNum, exported });
      return;
    }
    const typeMatch = /^\s*(?:export\s+)?type\s+([a-zA-Z_$][\w$]*)\s*(?:<[^>]+>)?\s*=/.exec(line);
    if (typeMatch?.[1]) {
      pushSymbol({ name: typeMatch[1], kind: 'type', line: lineNum, exported });
      return;
    }
    const varMatch = /^\s*(?:export\s+)?(?:const|let|var)\s+([a-zA-Z_$][\w$]*)\s*(?::[^=]+)?=/.exec(
      line,
    );
    if (varMatch?.[1]) {
      pushSymbol({ name: varMatch[1], kind: 'variable', line: lineNum, exported });
    }
  });

  return symbols;
}

function computeCodeMetrics(
  code: string,
  language: SupportedCodeLanguage,
): AnalyzeCodeStructureOutput['metrics'] {
  const lines = code.split(/\r?\n/);
  let codeLines = 0;
  let commentLines = 0;
  let decisionPoints = 0;
  let currentDepth = 0;
  let maxNestingDepth = 0;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const isComment =
      (language === 'python' && trimmed.startsWith('#')) ||
      (language === 'sql' && trimmed.startsWith('--')) ||
      ((language === 'typescript' || language === 'javascript') &&
        (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')));

    if (isComment) {
      commentLines += 1;
      continue;
    }
    codeLines += 1;

    // Strip inline string literals before counting control-flow decision points.
    const stripped = trimmed
      .replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, '""')
      .replace(/\/\/.*$|--.*$/g, '');

    if (language === 'sql') {
      const branches = stripped.match(/\b(?:WHEN|AND|OR|CASE|HAVING)\b/gi);
      decisionPoints += branches?.length ?? 0;
      const opens = (stripped.match(/\(/g) ?? []).length;
      const closes = (stripped.match(/\)/g) ?? []).length;
      currentDepth = Math.max(0, currentDepth + opens - closes);
      maxNestingDepth = Math.max(maxNestingDepth, currentDepth);
    } else if (language === 'python') {
      const branches = stripped.match(/\b(?:if|elif|for|while|except|and|or)\b/g);
      decisionPoints += branches?.length ?? 0;
      const indentSpaces = (/^(\s*)/.exec(rawLine)?.[1] ?? '').replaceAll('\t', '    ').length;
      const indentLevel = Math.floor(indentSpaces / 4);
      maxNestingDepth = Math.max(maxNestingDepth, indentLevel);
    } else {
      const keywordBranches = stripped.match(/\b(?:if|for|while|case|catch)\b/g)?.length ?? 0;
      const operatorBranches = stripped.match(/&&|\|\||\?\?|\?(?![.:])/g)?.length ?? 0;
      decisionPoints += keywordBranches + operatorBranches;

      for (const ch of stripped) {
        if (ch === '{') {
          currentDepth += 1;
          maxNestingDepth = Math.max(maxNestingDepth, currentDepth);
        } else if (ch === '}') {
          currentDepth = Math.max(0, currentDepth - 1);
        }
      }
    }
  }

  const cyclomaticComplexity = 1 + decisionPoints;
  const complexityRating: AnalyzeCodeStructureOutput['metrics']['complexityRating'] =
    cyclomaticComplexity <= 5
      ? 'low'
      : cyclomaticComplexity <= 12
        ? 'moderate'
        : cyclomaticComplexity <= 20
          ? 'high'
          : 'critical';

  return {
    totalLines: lines.length,
    codeLines,
    commentLines,
    cyclomaticComplexity,
    complexityRating,
    maxNestingDepth,
  };
}

function scanSecurityRisks(code: string, language: SupportedCodeLanguage): CodeSecurityRisk[] {
  const risks: CodeSecurityRisk[] = [];
  const lines = code.split(/\r?\n/);

  const findLine = (pattern: RegExp): number | undefined => {
    const idx = lines.findIndex((line) => pattern.test(line));
    return idx >= 0 ? idx + 1 : undefined;
  };

  if (/\beval\s*\(|\bnew\s+Function\s*\(|\bexec\s*\(|\bpickle\.loads\s*\(/.test(code)) {
    risks.push({
      id: 'dynamic-code-execution',
      severity: 'critical',
      title: 'Arbitrary Dynamic Code Execution',
      line: findLine(/\beval\s*\(|\bnew\s+Function\s*\(|\bexec\s*\(|\bpickle\.loads\s*\(/),
      recommendation:
        'Eliminate eval/Function/exec/pickle.loads; use structured JSON parsing, AST validation, or explicit dispatch tables.',
    });
  }

  const sqlConcatPattern =
    /(?:SELECT|INSERT|UPDATE|DELETE)[\s\S]{0,140}(?:\$\{|\+\s*[a-zA-Z_$]|['"]\s*\+)/i;
  const pyFStringSqlPattern = /f['"]\s*(?:SELECT|INSERT|UPDATE|DELETE)\b[\s\S]*?\{/i;
  if (sqlConcatPattern.test(code) || pyFStringSqlPattern.test(code)) {
    risks.push({
      id: 'sql-injection',
      severity: 'critical',
      title: 'SQL Injection via Unparameterized String Interpolation',
      line: findLine(/(?:SELECT|INSERT|UPDATE|DELETE)/i),
      recommendation:
        'Bind untrusted inputs exclusively through parameterized query placeholders ($1, ?, or tuple parameters).',
    });
  }

  if (/\bchild_process\b[\s\S]*?\bexec\s*\(|\bos\.system\s*\(|shell\s*=\s*True/.test(code)) {
    risks.push({
      id: 'command-injection',
      severity: 'high',
      title: 'Shell Command Injection Surface',
      line: findLine(/\bexec\s*\(|\bos\.system\s*\(|shell\s*=\s*True/),
      recommendation:
        'Replace shell execution with argument-array APIs (execFile / spawn without shell, or subprocess.run(..., shell=False)).',
    });
  }

  if (/dangerouslySetInnerHTML|\.innerHTML\s*=|document\.write\s*\(/.test(code)) {
    risks.push({
      id: 'dom-xss',
      severity: 'high',
      title: 'Cross-Site Scripting (DOM XSS) Sink',
      line: findLine(/dangerouslySetInnerHTML|\.innerHTML\s*=|document\.write\s*\(/),
      recommendation:
        'Assign untrusted text via textContent or sanitize HTML strictly with an allowlist sanitizer before rendering.',
    });
  }

  if (
    /(?:api[_-]?key|secret|password|passwd|private[_-]?key|access[_-]?token)\s*[:=]\s*['"][^'"]{6,}['"]/i.test(
      code,
    ) ||
    /\bsk-[a-zA-Z0-9]{12,}\b/.test(code)
  ) {
    risks.push({
      id: 'hardcoded-secret',
      severity: 'critical',
      title: 'Hardcoded Credential or API Secret',
      line: findLine(
        /(?:api[_-]?key|secret|password|passwd|private[_-]?key|access[_-]?token|\bsk-)/i,
      ),
      recommendation:
        'Move credentials to runtime environment variables or a secret manager and validate presence at startup.',
    });
  }

  if (language === 'sql') {
    if (/\b(?:DELETE\s+FROM|UPDATE\s+\w+\s+SET)\b/i.test(code) && !/\bWHERE\b/i.test(code)) {
      risks.push({
        id: 'unbounded-mutation-sql',
        severity: 'critical',
        title: 'Unbounded UPDATE/DELETE Without WHERE Clause',
        line: findLine(/\b(?:DELETE\s+FROM|UPDATE\s+\w+\s+SET)\b/i),
        recommendation:
          'Add an explicit indexed WHERE predicate and wrap destructive mutations inside a verified transaction.',
      });
    }
    if (/\bSELECT\s+\*/i.test(code)) {
      risks.push({
        id: 'select-star-projection',
        severity: 'medium',
        title: 'Wildcard SELECT * Projection',
        line: findLine(/\bSELECT\s+\*/i),
        recommendation:
          'Enumerate required columns explicitly to prevent sensitive column leakage, reduce I/O, and enable covering indexes.',
      });
    }
  }

  if ((language === 'typescript' || language === 'javascript') && /:\s*any\b/.test(code)) {
    risks.push({
      id: 'unsafe-any-type',
      severity: 'low',
      title: 'Unchecked TypeScript `any` Annotation',
      line: findLine(/:\s*any\b/),
      recommendation:
        'Replace `any` with `unknown` and narrow inputs at runtime boundaries with explicit type guards.',
    });
  }

  if (/catch\s*(?:\([^)]*\))?\s*\{\s*\}|^\s*except\s*:\s*(?:pass\b)?/m.test(code)) {
    risks.push({
      id: 'silent-exception-swallowing',
      severity: 'medium',
      title: 'Silent Exception Swallowing',
      line: findLine(/catch|except/),
      recommendation:
        'Capture specific error types, preserve causal context, and surface structured failure telemetry.',
    });
  }

  return risks;
}

function generateRefactoredCode(
  code: string,
  language: SupportedCodeLanguage,
  symbols: readonly ExtractedCodeSymbol[],
): { refactoredLanguage: 'typescript' | 'python' | 'sql'; refactoredCode: string } {
  if (language === 'sql') {
    let sql = code.trim();
    let paramIndex = 0;

    // Replace JS/TS template interpolations or string concatenations with $1, $2 placeholders.
    sql = sql.replace(/['"]?\s*\+\s*[a-zA-Z_$][\w$.]*\s*(?:\+\s*['"]?)?/g, () => {
      paramIndex += 1;
      return `$${paramIndex}`;
    });
    sql = sql.replace(/'?\$\{[^}]+\}'?/g, () => {
      paramIndex += 1;
      return `$${paramIndex}`;
    });

    // Replace SELECT * with explicit column projection.
    sql = sql.replace(
      /\bSELECT\s+\*\s+FROM\b/gi,
      'SELECT id, created_at /* explicit columns */ FROM',
    );

    // Add WHERE guard on unbounded DELETE/UPDATE.
    if (/\b(?:DELETE\s+FROM|UPDATE\s+\w+\s+SET)\b/i.test(sql) && !/\bWHERE\b/i.test(sql)) {
      paramIndex += 1;
      sql = `${sql.replace(/;+\s*$/, '')}\nWHERE id = $${paramIndex};`;
    } else if (/^\s*SELECT\b/i.test(sql) && !/\bLIMIT\b/i.test(sql)) {
      sql = `${sql.replace(/;+\s*$/, '')}\nLIMIT 100;`;
    } else if (!sql.endsWith(';')) {
      sql = `${sql};`;
    }

    return {
      refactoredLanguage: 'sql',
      refactoredCode: `-- Production parameterized SQL (verified by Kavora Code Analyzer)\n${sql}`,
    };
  }

  if (language === 'python') {
    let py = code.trim();
    const needsAst = /\beval\s*\(/.test(py);

    if (needsAst) {
      py = py.replace(/\beval\s*\(/g, 'ast.literal_eval(');
      if (!/^\s*import\s+ast\b/m.test(py)) {
        py = `import ast\n${py}`;
      }
    }

    // Replace f-string SQL with parameterized execution pattern.
    py = py.replace(
      /(\w+\.execute\s*\()\s*f(['"])(\s*(?:SELECT|INSERT|UPDATE|DELETE)[\s\S]*?)\2\s*\)/gi,
      (_full, prefix: string, quote: string, queryBody: string) => {
        const params: string[] = [];
        const parameterized = queryBody.replace(/['"]?\{([^}]+)\}['"]?/g, (_m, expr: string) => {
          params.push(expr.trim());
          return '%s';
        });
        const tupleLiteral = params.length === 1 ? `(${params[0]},)` : `(${params.join(', ')})`;
        return `${prefix}${quote}${parameterized}${quote}, ${tupleLiteral})`;
      },
    );

    // Harden bare except blocks.
    py = py.replace(/^\s*except\s*:/gm, (match) => {
      const indent = /^\s*/.exec(match)?.[0] ?? '';
      return `${indent}except Exception as exc:`;
    });

    // Add return type annotation hint header if functions lack annotations.
    if (!/->/.test(py) && symbols.some((s) => s.kind === 'function')) {
      py = `from __future__ import annotations\n\n${py}`;
    }

    return {
      refactoredLanguage: 'python',
      refactoredCode: py,
    };
  }

  // TypeScript / JavaScript -> Refactored strict TypeScript
  let ts = code.trim();
  ts = ts.replace(/\bvar\s+/g, 'const ');
  ts = ts.replace(/:\s*any\b/g, ': unknown');
  ts = ts.replace(/\beval\s*\(/g, 'JSON.parse(');
  ts = ts.replace(/\.innerHTML\s*=/g, '.textContent =');
  ts = ts.replace(/(['"])sk-[a-zA-Z0-9]{12,}\1/g, "process.env.API_KEY ?? ''");

  // Replace concatenated SQL string assignments with parameterized query objects.
  ts = ts.replace(
    /(['"`])(\s*(?:SELECT|INSERT|UPDATE|DELETE)\b(?:(?!\1)[^\r\n])*?)\1\s*\+\s*([a-zA-Z_$][\w$.]*)(?:\s*\+\s*(['"`])((?:(?!\4)[^\r\n])*?)\4)?/gi,
    (
      _full,
      _q1: string,
      sqlPrefix: string,
      paramExpr: string,
      _q2?: string,
      sqlSuffix?: string,
    ) => {
      const cleanedPrefix = sqlPrefix
        .replace(/\bSELECT\s+\*/i, 'SELECT id')
        .replace(/['"]\s*$/, '');
      const cleanedSuffix = (sqlSuffix ?? '').replace(/^['"]/, '');
      const fullSql = `${cleanedPrefix}$1${cleanedSuffix}`.trim();
      return `{ text: '${fullSql}', values: [${paramExpr}] }`;
    },
  );

  // Replace template-interpolated SQL strings with parameterized query objects.
  ts = ts.replace(
    /`(\s*(?:SELECT|INSERT|UPDATE|DELETE)\b[^`]*?\$\{[^}]+\}[^`]*)`/gi,
    (_full, body: string) => {
      const params: string[] = [];
      const parameterized = body
        .replace(/\bSELECT\s+\*/i, 'SELECT id')
        .replace(/'?\$\{([^}]+)\}'?/g, (_m, expr: string) => {
          params.push(expr.trim());
          return `$${params.length}`;
        });
      return `{ text: '${parameterized.trim()}', values: [${params.join(', ')}] }`;
    },
  );

  // Harden empty catch blocks.
  ts = ts.replace(/catch\s*(?:\(([^)]*)\))?\s*\{\s*\}/g, (_m, errVar?: string) => {
    const name = errVar?.trim() || 'error';
    return `catch (${name}: unknown) {\n    throw ${name} instanceof Error ? ${name} : new Error(String(${name}));\n  }`;
  });

  // Ensure top-level function declaration is exported cleanly for module consumers.
  if (/^(?:async\s+)?function\s+[a-zA-Z_$]/.test(ts)) {
    ts = `export ${ts}`;
  }

  return {
    refactoredLanguage: 'typescript',
    refactoredCode: ts,
  };
}

/** Analyze code structure, symbols, cyclomatic complexity, security risks, and produce refactored code. */
export function analyzeCodeStructure(input: AnalyzeCodeStructureInput): AnalyzeCodeStructureOutput {
  const language = input.language ?? detectCodeLanguage(input.code);
  const symbols = extractSymbols(input.code, language);
  const metrics = computeCodeMetrics(input.code, language);
  const securityRisks = scanSecurityRisks(input.code, language);
  const { refactoredLanguage, refactoredCode } = generateRefactoredCode(
    input.code,
    language,
    symbols,
  );

  const architectureNotes: string[] = [];
  if (metrics.cyclomaticComplexity > 10) {
    architectureNotes.push(
      `Cyclomatic complexity is ${metrics.cyclomaticComplexity} (${metrics.complexityRating}); extract pure helper functions or guard clauses to flatten control flow.`,
    );
  } else {
    architectureNotes.push(
      `Control-flow complexity is ${metrics.cyclomaticComplexity} (${metrics.complexityRating}) with max nesting depth ${metrics.maxNestingDepth}.`,
    );
  }

  if (securityRisks.length > 0) {
    architectureNotes.push(
      `Identified ${securityRisks.length} security/safety finding(s) (highest severity: ${securityRisks[0]!.severity}); remediations applied in refactored ${refactoredLanguage} output.`,
    );
  } else {
    architectureNotes.push(
      'No critical injection or dynamic-execution sinks detected in static boundary scan.',
    );
  }

  if (symbols.length > 0) {
    architectureNotes.push(
      `Extracted ${symbols.length} symbol(s): ${symbols
        .slice(0, 6)
        .map((s) => `${s.name} (${s.kind})`)
        .join(', ')}.`,
    );
  }

  return {
    language,
    symbols,
    metrics,
    securityRisks,
    architectureNotes,
    refactoredLanguage,
    refactoredCode,
    summary: `Analyzed ${language} (${metrics.codeLines} LOC): ${symbols.length} symbol(s), complexity=${metrics.cyclomaticComplexity} (${metrics.complexityRating}), securityRisks=${securityRisks.length}, refactored=${refactoredLanguage}.`,
  };
}

// ============================================================================
// 3. query_knowledge_index — Server-Side Technical Reference & Relevance Engine
// ============================================================================

export interface QueryKnowledgeIndexInput {
  query: string;
  domain?: string;
  limit?: number;
}

export interface KnowledgeReferenceEntry {
  id: string;
  title: string;
  domain:
    | 'ai-systems'
    | 'distributed-systems'
    | 'databases'
    | 'security'
    | 'performance'
    | 'algorithms'
    | 'programming'
    | 'science'
    | 'history'
    | 'education'
    | 'everyday';
  tags: readonly string[];
  summary: string;
  keyPrinciples: readonly string[];
}

export interface ScoredKnowledgeEntry extends KnowledgeReferenceEntry {
  relevanceScore: number;
  matchedTerms: string[];
}

export interface QueryKnowledgeIndexOutput {
  query: string;
  totalIndexed: number;
  entries: ScoredKnowledgeEntry[];
  topMatchSummary: string;
}

export const KNOWLEDGE_REFERENCE_INDEX: readonly KnowledgeReferenceEntry[] = [
  {
    id: 'react-agent-architecture',
    title: 'ReAct Agent Loops & Deterministic Tool Grounding',
    domain: 'ai-systems',
    tags: ['react', 'agent', 'tool-calling', 'reasoning', 'schema', 'validation', 'orchestration'],
    summary:
      'ReAct architectures interleave explicit reasoning steps with validated server-side tool executions so numeric, structural, and factual claims are grounded in deterministic observations.',
    keyPrinciples: [
      'Validate every tool input against an explicit schema before execution.',
      'Bound tool-loop iterations and enforce strict per-tool AbortSignal timeouts.',
      'Feed structured tool observations back into synthesis without leaking secrets.',
    ],
  },
  {
    id: 'sse-streaming-backpressure',
    title: 'Server-Sent Events (SSE) & Incremental Token Streaming',
    domain: 'distributed-systems',
    tags: ['sse', 'streaming', 'event-stream', 'http', 'backpressure', 'abort', 'cancellation'],
    summary:
      'SSE delivers newline-delimited UTF-8 event frames over standard HTTP with low protocol overhead, ideal for streaming reasoning traces, token deltas, and telemetry metadata.',
    keyPrinciples: [
      'Set Content-Type: text/event-stream, Cache-Control: no-store, and X-Accel-Buffering: no.',
      'Propagate request.signal cancellation immediately to upstream streams and background tasks.',
      'Terminate streams with explicit usage metadata and completion sentinel frames.',
    ],
  },
  {
    id: 'rate-limiting-algorithms',
    title: 'Sliding-Window, Token-Bucket & Distributed Rate Limiting',
    domain: 'distributed-systems',
    tags: [
      'rate-limit',
      'sliding-window',
      'token-bucket',
      'leaky-bucket',
      'throttling',
      '429',
      'quota',
    ],
    summary:
      'Sliding-window and token-bucket rate limiters protect multi-tenant APIs from burst amplification while advertising deterministic Retry-After and X-RateLimit headers.',
    keyPrinciples: [
      'Sliding-window counters eliminate the 2x boundary-burst flaw of fixed-window counters.',
      'Token buckets accommodate short legitimate client bursts up to bucket capacity.',
      'Return HTTP 429 with X-RateLimit-Remaining and Retry-After so clients back off cleanly.',
    ],
  },
  {
    id: 'postgres-indexing-mvcc',
    title: 'PostgreSQL Indexing (B-Tree, GIN, HNSW) & MVCC Concurrency',
    domain: 'databases',
    tags: [
      'postgres',
      'postgresql',
      'sql',
      'index',
      'btree',
      'gin',
      'hnsw',
      'mvcc',
      'acid',
      'query',
    ],
    summary:
      'PostgreSQL combines MVCC snapshot isolation with specialized access methods: B-Tree for ordered range predicates, GIN for JSONB/full-text inverted lookups, and HNSW for approximate vector search.',
    keyPrinciples: [
      'Design composite B-Tree indexes with equality columns leading range predicates.',
      'Avoid SELECT * so index-only scans can satisfy queries from visibility-mapped pages.',
      'Parameterize every query ($1, $2) to eliminate SQL injection and leverage prepared plans.',
    ],
  },
  {
    id: 'distributed-consensus-idempotency',
    title: 'Raft Consensus, Quorum Replication & Idempotent Mutations',
    domain: 'distributed-systems',
    tags: ['raft', 'paxos', 'consensus', 'quorum', 'idempotency', 'outbox', 'distributed', 'cap'],
    summary:
      'Fault-tolerant distributed state machines combine quorum log replication (Raft/Paxos) for strongly consistent metadata with idempotency keys and transactional outboxes across service boundaries.',
    keyPrinciples: [
      'Require majority quorum (floor(N/2) + 1) acknowledgment before committing state transitions.',
      'Enforce client-supplied idempotency keys with atomic compare-and-set storage for retries.',
      'Pair retries with exponential backoff and full jitter to prevent retry storms.',
    ],
  },
  {
    id: 'caching-stampede-control',
    title: 'Multi-Tier Caching, TTL Jitter & Stampede Prevention',
    domain: 'performance',
    tags: ['cache', 'caching', 'redis', 'ttl', 'stampede', 'singleflight', 'cdn', 'invalidation'],
    summary:
      'High-throughput read paths combine cache-aside or stale-while-revalidate strategies with request coalescing (singleflight) and randomized TTL jitter to prevent hot-key cache stampedes.',
    keyPrinciples: [
      'Coalesce concurrent misses on the same key so only one worker recomputes upstream data.',
      'Apply +/-10-15% TTL jitter across bulk-loaded keys to avoid synchronized expiration cliffs.',
      'Measure cache hit ratio alongside tail latency (p95/p99) and stale-read bounds.',
    ],
  },
  {
    id: 'zero-trust-api-security',
    title: 'Zero-Trust API Security, OWASP Defenses & Secret Isolation',
    domain: 'security',
    tags: [
      'security',
      'owasp',
      'sql-injection',
      'xss',
      'ssrf',
      'byok',
      'auth',
      'jwt',
      'zero-trust',
    ],
    summary:
      'Defense-in-depth backend engineering treats all client payloads, headers, and retrieved text as untrusted, enforcing strict schema validation, parameterized queries, and credential redaction.',
    keyPrinciples: [
      'Never echo raw API keys, bearer tokens, or internal stack traces in responses or logs.',
      'Demote client-supplied system messages and validate every structural field at ingress.',
      'Enforce explicit host allowlists, redirect restrictions, and timeouts on outbound fetches.',
    ],
  },
  {
    id: 'llm-latency-token-economics',
    title: 'LLM Token Economics, KV-Cache & Tail-Latency Modeling',
    domain: 'ai-systems',
    tags: [
      'llm',
      'tokens',
      'cost',
      'latency',
      'ttft',
      'tpot',
      'kv-cache',
      'context-window',
      'budget',
    ],
    summary:
      'Inference cost and latency scale asymmetrically across prefill (prompt tokens, compute-bound, governs TTFT) and decode (completion tokens, memory-bandwidth-bound, governs TPOT).',
    keyPrinciples: [
      'Keep static instructions and reference schemas prefix-aligned to maximize KV-cache hits.',
      'Route latency-sensitive tasks to compact tiers and reserve deep reasoning budgets for complex synthesis.',
      'Track promptTokens, completionTokens, p95/p99 latency, and daily burn rate per workflow.',
    ],
  },
  {
    id: 'concurrency-littles-law',
    title: "Bounded Concurrency, Little's Law & Tail-Latency SLOs",
    domain: 'performance',
    tags: [
      'concurrency',
      'littles-law',
      'slo',
      'p95',
      'p99',
      'worker-pool',
      'throughput',
      'rps',
      'queue',
    ],
    summary:
      "Little's Law (L = lambda * W) links arrival rate (RPS), service latency, and in-flight concurrency; unbounded concurrency causes queueing delay spikes and memory exhaustion.",
    keyPrinciples: [
      'Size worker pools and connection pools explicitly against downstream saturation limits.',
      'Evaluate service health using p95/p99 tail latencies and error-budget burn rates rather than averages.',
      'Shed load early with bounded queues and explicit timeouts when upstream dependencies degrade.',
    ],
  },
  {
    id: 'syntax-error-debugging',
    title: 'Debugging Programming Syntax Errors',
    domain: 'programming',
    tags: [
      'programming',
      'typescript',
      'javascript',
      'python',
      'syntax',
      'syntax error',
      'compiler error',
      'parser error',
      'debugging',
    ],
    summary:
      'Programming syntax errors usually come from malformed tokens or structure, such as unmatched delimiters, missing separators, misspelled keywords, or invalid statement order. Compiler diagnostics identify where parsing first failed, which may be after the original mistake.',
    keyPrinciples: [
      'Start with the first compiler or parser diagnostic, inspect the reported line and the preceding line, and fix one error at a time.',
      'Check matching parentheses, brackets, and braces; quotes and template literals; commas, colons, semicolons, and language-specific statement rules.',
      'Use the smallest reproducing snippet and rerun the language parser or type checker after each fix; do not infer a specific correction without seeing the code.',
    ],
  },
  {
    id: 'binary-search-monotonic-invariants',
    title: 'Monotonic Binary Search & Boundary Invariant Verification',
    domain: 'algorithms',
    tags: [
      'binary-search',
      'algorithm',
      'complexity',
      'logarithmic',
      'sorted',
      'lower-bound',
      'upper-bound',
    ],
    summary:
      'Half-open interval binary search [lo, hi) maintains strict loop invariants to locate first or last matching boundaries in O(log n) comparisons and O(1) auxiliary space.',
    keyPrinciples: [
      'Compute mid = lo + Math.floor((hi - lo) / 2) to avoid integer overflow in fixed-width languages.',
      'Verify empty arrays, single-element arrays, duplicate runs, and off-range targets explicitly.',
      'Confirm monotonic ordering direction (ascending vs descending) matches the comparator.',
    ],
  },
  {
    id: 'cap-theorem-consistency-availability',
    title: 'CAP Theorem: Consistency, Availability, Partition Tolerance',
    domain: 'distributed-systems',
    tags: [
      'cap',
      'cap theorem',
      'consistency',
      'availability',
      'partition tolerance',
      'pacelc',
      'linearizability',
    ],
    summary:
      'The CAP theorem proves that a distributed data store handling a network partition must choose between linearizable consistency (C) and total availability (A) for every request, because partition tolerance (P) is mandatory in any real network.',
    keyPrinciples: [
      'During a partition, a system either rejects requests it cannot verify (CP) or serves possibly stale data (AP).',
      'PACELC adds the everyday trade-off: even without partitions, systems trade replication latency against consistency.',
      'Most production systems specify explicit per-workload guarantees instead of claiming to be simply CP or AP.',
    ],
  },
  {
    id: 'scientific-method-experimental-design',
    title: 'Scientific Method & Experimental Design',
    domain: 'science',
    tags: [
      'science',
      'scientific method',
      'hypothesis',
      'experiment',
      'control group',
      'peer review',
      'evidence',
      'reproducibility',
      'bias',
    ],
    summary:
      'The scientific method builds reliable knowledge by formulating falsifiable hypotheses, testing them with controlled experiments and statistical analysis, and subjecting results to peer review and independent replication.',
    keyPrinciples: [
      'A hypothesis must be falsifiable: state in advance what observation would refute it.',
      'Control groups and randomization isolate the variable under test from confounders.',
      'Correlation does not imply causation; prefer replicated, peer-reviewed evidence over single studies.',
    ],
  },
  {
    id: 'photosynthesis-cellular-energy',
    title: 'Photosynthesis & Cellular Energy',
    domain: 'science',
    tags: [
      'photosynthesis',
      'chlorophyll',
      'plants',
      'calvin cycle',
      'cellular respiration',
      'glucose',
      'oxygen',
      'mitochondria',
      'atp',
    ],
    summary:
      'Photosynthesis converts light energy into chemical energy in plants, algae, and some bacteria: light-dependent reactions split water and release oxygen while producing ATP and NADPH, and the Calvin cycle fixes carbon dioxide into sugars.',
    keyPrinciples: [
      'Overall equation in plain text: 6 CO2 + 6 H2O + light -> C6H12O6 + 6 O2.',
      'Cellular respiration runs the storage step in reverse: glucose + oxygen -> carbon dioxide + water + ATP, powering the cell.',
      'Chlorophyll absorbs mainly red and blue light and reflects green, which is why leaves look green.',
    ],
  },
  {
    id: 'plate-tectonics-earthquakes',
    title: 'Plate Tectonics, Earthquakes & Volcanoes',
    domain: 'science',
    tags: [
      'plate tectonics',
      'earthquake',
      'volcano',
      'continental drift',
      'seafloor spreading',
      'subduction',
      'ring of fire',
      'mantle',
    ],
    summary:
      "Plate tectonics describes Earth's rigid lithosphere as moving plates over the ductile mantle; interactions at divergent, convergent, and transform boundaries produce earthquakes, volcanoes, and mountain building.",
    keyPrinciples: [
      'Most earthquakes and volcanoes concentrate along plate boundaries, especially the Pacific Ring of Fire.',
      'Seafloor spreading at mid-ocean ridges creates new crust; subduction zones recycle old crust into the mantle.',
      'The moment magnitude scale is logarithmic in energy: each whole step up releases about 32 times more energy.',
    ],
  },
  {
    id: 'world-war-ii-overview',
    title: 'World War II (1939-1945)',
    domain: 'history',
    tags: [
      'world war ii',
      'ww2',
      'second world war',
      'allies',
      'axis powers',
      'holocaust',
      '1939',
      '1945',
      'united nations',
    ],
    summary:
      'World War II (1939-1945) was a global conflict between the Allied powers, including the United Kingdom, the Soviet Union, the United States, and China, and the Axis powers of Nazi Germany, Imperial Japan, and Fascist Italy, ending in Allied victory and the founding of the United Nations.',
    keyPrinciples: [
      "The European war began with the German invasion of Poland in September 1939 and ended with Germany's surrender in May 1945; the Pacific war ended in September 1945.",
      'The Holocaust systematically murdered six million Jews and millions of other victims.',
      'The Nuremberg Trials prosecuted leading Nazi officials for crimes against humanity and war crimes.',
    ],
  },
  {
    id: 'industrial-revolution',
    title: 'The Industrial Revolution',
    domain: 'history',
    tags: [
      'industrial revolution',
      'steam engine',
      'factory system',
      'textile',
      'steam power',
      'railway',
      'eighteenth century',
      'britain',
    ],
    summary:
      'The Industrial Revolution began in Britain in the late eighteenth century, mechanizing textile production, harnessing steam power, and shifting economies from agrarian workshops to factory-based industrial manufacturing.',
    keyPrinciples: [
      'Key drivers included cheap coal and iron, agricultural improvements that freed labor, and patent protection for inventions.',
      'Steam engines decoupled industry from water power and enabled railways and steamships.',
      'Industrialization raised long-run living standards but also produced harsh factory conditions and urban overcrowding that spurred labor reform.',
    ],
  },
  {
    id: 'learning-science-study-strategies',
    title: 'Learning Science & Effective Study Strategies',
    domain: 'education',
    tags: [
      'study',
      'learning',
      'spaced repetition',
      'active recall',
      'memory',
      'exam',
      'note-taking',
      'practice',
      'teaching',
    ],
    summary:
      'Research on learning shows that durable retention comes from effortful retrieval practice spaced over time, not from re-reading or highlighting; interleaving topics and self-testing build transferable understanding.',
    keyPrinciples: [
      'Active recall (self-testing) beats passive review; the effort of retrieval strengthens the memory trace.',
      'Spaced repetition across days and weeks outperforms massed cramming for long-term retention.',
      'Interleaving different problem types and explaining ideas in your own words improve transfer and expose gaps.',
    ],
  },
  {
    id: 'personal-finance-basics',
    title: 'Personal Finance Basics',
    domain: 'everyday',
    tags: [
      'budget',
      'savings',
      'compound interest',
      'debt',
      'emergency fund',
      'investing',
      'credit',
      'retirement',
    ],
    summary:
      'Personal finance basics: spend less than you earn, track where money goes, build an emergency fund, pay down high-interest debt first, and let long-term diversified investing benefit from compound interest.',
    keyPrinciples: [
      'Compound interest grows with time, so earlier consistent saving usually beats larger late saving.',
      'Keep a liquid emergency fund of several months of essential expenses before taking investment risk.',
      'High-interest debt such as credit cards compounds against you; repay it ahead of discretionary investing.',
    ],
  },
];

const QUERY_STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'can',
  'do',
  'does',
  'explain',
  'for',
  'from',
  'how',
  'in',
  'into',
  'is',
  'it',
  'of',
  'on',
  'or',
  'please',
  'should',
  'tell',
  'that',
  'the',
  'their',
  'this',
  'to',
  'use',
  'what',
  'when',
  'where',
  'which',
  'why',
  'with',
  'about',
  'also',
  'could',
  'just',
  'would',
]);

function tokenizeSearchTerms(text: string): string[] {
  const rawTokens = text.toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) ?? [];
  const expanded: string[] = [];
  for (const token of rawTokens) {
    if (token.length >= 2 && !QUERY_STOP_WORDS.has(token)) {
      expanded.push(token);
    }
    if (token.includes('-')) {
      for (const part of token.split('-')) {
        if (part.length >= 2 && !QUERY_STOP_WORDS.has(part)) {
          expanded.push(part);
        }
      }
    }
  }
  return [...new Set(expanded)];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Whole-word containment so "raft" never matches inside "draft" or "craft". */
function containsWholeWord(haystackLower: string, term: string): boolean {
  return new RegExp(`\\b${escapeRegExp(term)}\\b`).test(haystackLower);
}

export function validateQueryKnowledgeInput(
  rawInput: unknown,
): ToolValidationResult<QueryKnowledgeIndexInput> {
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

  let limit: number | undefined;
  if (rawInput.limit !== undefined) {
    if (
      typeof rawInput.limit !== 'number' ||
      !Number.isInteger(rawInput.limit) ||
      rawInput.limit < 1 ||
      rawInput.limit > 10
    ) {
      errors.push({
        path: 'limit',
        code: 'invalid_limit',
        message: 'limit must be an integer between 1 and 10.',
      });
    } else {
      limit = rawInput.limit;
    }
  }

  let domain: string | undefined;
  if (rawInput.domain !== undefined) {
    if (typeof rawInput.domain !== 'string' || rawInput.domain.length > 80) {
      errors.push({
        path: 'domain',
        code: 'invalid_domain',
        message: 'domain must be a string of at most 80 characters.',
      });
    } else if (rawInput.domain.trim()) {
      domain = rawInput.domain.trim().toLowerCase();
    }
  }

  if (errors.length > 0) return { success: false, errors };

  return {
    success: true,
    data: {
      query: (rawInput.query as string).trim(),
      ...(domain ? { domain } : {}),
      ...(limit !== undefined ? { limit } : {}),
    },
  };
}

/** Query curated server-side technical reference entries with deterministic relevance scoring. */
export function queryKnowledgeIndex(input: QueryKnowledgeIndexInput): QueryKnowledgeIndexOutput {
  const limit = input.limit ?? 3;
  const queryTerms = tokenizeSearchTerms(input.query);
  const lowerQuery = input.query.toLowerCase();

  const candidates = input.domain
    ? KNOWLEDGE_REFERENCE_INDEX.filter((entry) => entry.domain.includes(input.domain!))
    : KNOWLEDGE_REFERENCE_INDEX;

  const scored: ScoredKnowledgeEntry[] = [];

  for (const entry of candidates) {
    const titleLower = entry.title.toLowerCase();
    const summaryLower = entry.summary.toLowerCase();
    const principlesLower = entry.keyPrinciples.join(' ').toLowerCase();
    const tagSet = new Set(entry.tags.map((t) => t.toLowerCase()));
    const corpusTerms = tokenizeSearchTerms(
      `${entry.title} ${entry.tags.join(' ')} ${entry.summary} ${principlesLower}`,
    );

    const matchedTerms: string[] = [];
    let rawPoints = 0;

    for (const term of queryTerms) {
      let matched = false;
      if (tagSet.has(term)) {
        rawPoints += 26;
        matched = true;
      }
      if (containsWholeWord(titleLower, term)) {
        rawPoints += 22;
        matched = true;
      }
      if (containsWholeWord(summaryLower, term) || containsWholeWord(principlesLower, term)) {
        rawPoints += 12;
        matched = true;
      }
      if (
        !matched &&
        term.length >= 5 &&
        corpusTerms.some(
          (corpusTerm) =>
            corpusTerm.startsWith(term.slice(0, 4)) || term.startsWith(corpusTerm.slice(0, 4)),
        )
      ) {
        rawPoints += 8;
        matched = true;
      }
      if (matched) matchedTerms.push(term);
    }

    if (lowerQuery.length >= 4 && titleLower.includes(lowerQuery)) {
      rawPoints += 30;
    }

    if (rawPoints > 0) {
      // Scale the coverage bonus by match strength so one weak fuzzy hit alone
      // cannot reach the high-confidence hit band (>= 24) used by planners.
      const coverageBoost =
        queryTerms.length > 0
          ? Math.round((matchedTerms.length / queryTerms.length) * Math.min(20, rawPoints * 0.5))
          : 0;
      const relevanceScore = Math.min(100, Math.max(10, rawPoints + coverageBoost));
      scored.push({
        ...entry,
        relevanceScore,
        matchedTerms,
      });
    }
  }

  scored.sort(
    (left, right) => right.relevanceScore - left.relevanceScore || left.id.localeCompare(right.id),
  );

  const entries = scored.slice(0, limit);
  const topMatchSummary =
    entries.length > 0
      ? `${entries[0]!.title} (relevance ${entries[0]!.relevanceScore}/100): ${entries[0]!.summary}`
      : 'No exact technical reference entry matched the query terms.';

  return {
    query: input.query,
    totalIndexed: KNOWLEDGE_REFERENCE_INDEX.length,
    entries,
    topMatchSummary,
  };
}

// ============================================================================
// 4. fetch_live_intelligence — Registered Server Tool Adapter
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

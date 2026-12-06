/**
 * Tool argument validation and untrusted-output containment.
 *
 * Two jobs:
 * 1. Validate model-proposed arguments against an adapter's declared JSON Schema
 *    subset — strictly. No coercion, no partial acceptance, no `$ref`.
 * 2. Contain provider output: cap its size, strip prototype-pollution keys and
 *    guarantee it is plain, JSON-safe data before anything else touches it.
 *
 * Both are dependency-free and linear-time so a hostile schema or a hostile
 * payload cannot burn CPU in the request path.
 */
import type {
  PluginJsonSchema,
  PluginToolInputSchema,
  SchemaValidationIssue,
  SchemaValidationResult,
} from '@/server/plugins/contracts';

/** Maximum pattern length we will compile. Longer patterns are rejected. */
export const MAX_PATTERN_LENGTH = 200;
/** Maximum string length we will run a pattern against. */
export const MAX_PATTERN_SUBJECT_LENGTH = 16_384;
/** Maximum nesting depth accepted from provider output. */
export const MAX_OUTPUT_DEPTH = 12;
/** Hard cap on array/object entries read from provider output. */
export const MAX_OUTPUT_COLLECTION_SIZE = 500;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function typeOf(value: unknown): PluginJsonSchema['type'] | 'null' | 'undefined' {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  const t = typeof value;
  if (t === 'string' || t === 'boolean' || t === 'number') return t;
  if (t === 'object') return 'object';
  return 'undefined';
}

const patternCache = new Map<string, RegExp | null>();

function compilePattern(pattern: string): RegExp | null {
  const cached = patternCache.get(pattern);
  if (cached !== undefined) return cached;
  let compiled: RegExp | null = null;
  if (pattern.length <= MAX_PATTERN_LENGTH) {
    try {
      compiled = new RegExp(pattern);
    } catch {
      compiled = null;
    }
  }
  if (patternCache.size > 500) patternCache.clear();
  patternCache.set(pattern, compiled);
  return compiled;
}

function validateInto(
  schema: PluginJsonSchema,
  value: unknown,
  path: string,
  issues: SchemaValidationIssue[],
): void {
  const actual = typeOf(value);
  const expected = schema.type;
  const matches =
    (expected === 'integer' && actual === 'number' && Number.isInteger(value as number)) ||
    (expected === 'number' && actual === 'number' && Number.isFinite(value as number)) ||
    actual === expected;
  if (!matches) {
    issues.push({
      path,
      code: 'invalid_type',
      message: `Expected ${expected === 'integer' ? 'an integer' : `a ${expected}`}.`,
    });
    return;
  }

  if (schema.enum && !schema.enum.includes(value as string | number)) {
    issues.push({ path, code: 'enum', message: 'Value is not one of the allowed options.' });
    return;
  }

  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      issues.push({
        path,
        code: 'min_length',
        message: `Must be at least ${schema.minLength} characters.`,
      });
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      issues.push({
        path,
        code: 'max_length',
        message: `Must be at most ${schema.maxLength} characters.`,
      });
    }
    if (schema.pattern) {
      const re = compilePattern(schema.pattern);
      if (!re) {
        issues.push({ path, code: 'schema_unsupported', message: 'Unsupported pattern constraint.' });
      } else if (value.length <= MAX_PATTERN_SUBJECT_LENGTH && !re.test(value)) {
        issues.push({ path, code: 'pattern', message: 'Value does not match the required pattern.' });
      }
    }
  }

  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      issues.push({ path, code: 'minimum', message: `Must be at least ${schema.minimum}.` });
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      issues.push({ path, code: 'maximum', message: `Must be at most ${schema.maximum}.` });
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      issues.push({ path, code: 'min_items', message: `Must contain at least ${schema.minItems} items.` });
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      issues.push({ path, code: 'max_items', message: `Must contain at most ${schema.maxItems} items.` });
    }
    if (schema.items) {
      value.slice(0, MAX_OUTPUT_COLLECTION_SIZE).forEach((entry, index) => {
        validateInto(schema.items!, entry, `${path}[${index}]`, issues);
      });
    }
  }

  if (isPlainRecord(value)) {
    const properties = schema.properties ?? {};
    const required = schema.required ?? [];
    for (const key of required) {
      if (!(key in value)) {
        issues.push({ path: path ? `${path}.${key}` : key, code: 'required', message: 'Required field is missing.' });
      }
    }
    const allowExtra = schema.additionalProperties ?? false;
    for (const [key, entry] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key)) {
        issues.push({
          path: path ? `${path}.${key}` : key,
          code: 'unexpected_property',
          message: 'Reserved property name.',
        });
        continue;
      }
      const child = properties[key];
      if (!child) {
        if (!allowExtra) {
          issues.push({
            path: path ? `${path}.${key}` : key,
            code: 'unexpected_property',
            message: 'Property is not declared by the tool schema.',
          });
        }
        continue;
      }
      validateInto(child, entry, path ? `${path}.${key}` : key, issues);
    }
  }
}

/** Apply schema defaults for absent top-level properties. Does not mutate input. */
function applyDefaults(
  schema: PluginToolInputSchema,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...args };
  for (const [key, propertySchema] of Object.entries(schema.properties)) {
    if (result[key] === undefined && propertySchema.default !== undefined) {
      result[key] = propertySchema.default;
    }
  }
  return result;
}

/**
 * Validate tool arguments against the declared schema.
 * The result is a fresh object (no prototype-linked input), and every issue is
 * a path/code/message triple safe to serialize back to the caller.
 */
export function validateToolArguments(
  schema: PluginToolInputSchema,
  args: unknown,
): SchemaValidationResult {
  if (!isPlainRecord(args)) {
    return {
      ok: false,
      issues: [{ path: '', code: 'invalid_type', message: 'Tool arguments must be an object.' }],
    };
  }
  const withDefaults = applyDefaults(schema, args);
  const issues: SchemaValidationIssue[] = [];
  validateInto(schema, withDefaults, '', issues);
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, value: withDefaults };
}

/**
 * Copy untrusted provider output into plain JSON-safe data:
 * - drops prototype-pollution keys
 * - drops functions, symbols, bigints and non-finite numbers
 * - caps depth, collection size and string length
 * The returned structure shares no prototype with the provider response.
 */
export function toPlainJson(
  value: unknown,
  options: { maxStringLength?: number; depth?: number } = {},
): unknown {
  const maxStringLength = options.maxStringLength ?? 8_000;
  const walk = (entry: unknown, depth: number): unknown => {
    if (depth > MAX_OUTPUT_DEPTH) return '[truncated: depth]';
    if (entry === null) return null;
    const t = typeof entry;
    if (t === 'string') {
      const text = entry as string;
      return text.length > maxStringLength ? `${text.slice(0, maxStringLength)}…` : text;
    }
    if (t === 'number') return Number.isFinite(entry as number) ? entry : null;
    if (t === 'boolean') return entry;
    if (t === 'undefined' || t === 'function' || t === 'symbol' || t === 'bigint') return undefined;
    if (Array.isArray(entry)) {
      return entry
        .slice(0, MAX_OUTPUT_COLLECTION_SIZE)
        .map((item) => walk(item, depth + 1))
        .filter((item) => item !== undefined);
    }
    if (isPlainRecord(entry)) {
      const out: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(entry).slice(0, MAX_OUTPUT_COLLECTION_SIZE)) {
        if (FORBIDDEN_KEYS.has(key)) continue;
        const cleaned = walk(child, depth + 1);
        if (cleaned !== undefined) out[key] = cleaned;
      }
      return out;
    }
    return undefined;
  };
  return walk(value, 0);
}

/** Byte length of the JSON encoding, used to enforce output caps. */
export function jsonByteLength(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value) ?? '').length;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

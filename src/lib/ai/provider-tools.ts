import type { Provider } from '@/lib/ai/provider-client';

/** Token usage reported by the upstream provider itself (never estimated here). */
export interface ProviderUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

/**
 * Provider-neutral description of one function the model may call.
 *
 * `parameters` is a JSON Schema object. It is only ever *proposed* to a model:
 * the plugin runtime re-validates ownership, tool existence and arguments
 * before anything executes.
 */
export interface ProviderToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: readonly string[];
    additionalProperties?: boolean;
  };
}

/** One tool call reassembled from a provider stream. */
export interface ProviderToolCall {
  id: string;
  name: string;
  /** Raw JSON arguments string. Empty strings are normalized to `{}`. */
  arguments: string;
}

/** At most this many tool calls are collected from one response. */
export const MAX_PROVIDER_TOOL_CALLS = 8;
/** Argument fragments are capped so a hostile stream cannot grow unbounded. */
export const MAX_PROVIDER_TOOL_ARGUMENT_CHARS = 16_000;

interface PartialToolCall {
  id: string;
  name: string;
  arguments: string;
}

/**
 * Reassembles streamed tool-call fragments into complete calls.
 *
 * OpenAI-compatible lanes stream `delta.tool_calls[]` fragments keyed by
 * `index`, Anthropic streams a `tool_use` content block whose JSON arrives in
 * `input_json_delta` pieces, and Gemini returns whole `functionCall` parts.
 */
export class ProviderToolCallBuffer {
  private readonly calls = new Map<string, PartialToolCall>();
  private readonly order: string[] = [];

  get size(): number {
    return this.calls.size;
  }

  private slot(key: string, seed: Partial<PartialToolCall>): void {
    let call = this.calls.get(key);
    if (!call) {
      if (this.calls.size >= MAX_PROVIDER_TOOL_CALLS) return;
      call = { id: '', name: '', arguments: '' };
      this.calls.set(key, call);
      this.order.push(key);
    }
    if (seed.id && !call.id) call.id = seed.id;
    if (seed.name && !call.name) call.name = seed.name;
    if (seed.arguments) {
      call.arguments = (call.arguments + seed.arguments).slice(0, MAX_PROVIDER_TOOL_ARGUMENT_CHARS);
    }
  }

  push(provider: Provider, event: unknown): void {
    if (typeof event !== 'object' || event === null) return;
    const frame = event as {
      type?: unknown;
      index?: unknown;
      content_block?: { type?: unknown; id?: unknown; name?: unknown; input?: unknown };
      delta?: { type?: unknown; partial_json?: unknown };
      candidates?: Array<{
        content?: { parts?: Array<{ functionCall?: { name?: unknown; args?: unknown } }> };
      }>;
      choices?: Array<{
        delta?: { tool_calls?: unknown };
        message?: { tool_calls?: unknown };
      }>;
    };

    if (provider === 'anthropic') {
      if (frame.type === 'content_block_start' && frame.content_block?.type === 'tool_use') {
        const block = frame.content_block;
        if (typeof block.name !== 'string' || !block.name) return;
        const input =
          block.input && typeof block.input === 'object' && Object.keys(block.input).length > 0
            ? JSON.stringify(block.input)
            : '';
        this.slot(`block:${String(frame.index ?? this.calls.size)}`, {
          id: typeof block.id === 'string' ? block.id : '',
          name: block.name,
          arguments: input,
        });
        return;
      }
      if (
        frame.type === 'content_block_delta' &&
        frame.delta?.type === 'input_json_delta' &&
        typeof frame.delta.partial_json === 'string'
      ) {
        const key = `block:${String(frame.index)}`;
        if (this.calls.has(key)) this.slot(key, { arguments: frame.delta.partial_json });
      }
      return;
    }

    if (provider === 'gemini') {
      const parts = frame.candidates?.[0]?.content?.parts;
      if (!Array.isArray(parts)) return;
      for (const part of parts) {
        const call = part?.functionCall;
        if (!call || typeof call.name !== 'string' || !call.name) continue;
        const args = call.args && typeof call.args === 'object' ? JSON.stringify(call.args) : '{}';
        this.slot(`part:${this.calls.size}`, { name: call.name, arguments: args });
      }
      return;
    }

    const choice = frame.choices?.[0];
    for (const list of [choice?.delta?.tool_calls, choice?.message?.tool_calls]) {
      if (!Array.isArray(list)) continue;
      list.forEach((entry: unknown, position: number) => {
        if (typeof entry !== 'object' || entry === null) return;
        const record = entry as {
          index?: unknown;
          id?: unknown;
          function?: { name?: unknown; arguments?: unknown };
        };
        const name = typeof record.function?.name === 'string' ? record.function.name : '';
        const args =
          typeof record.function?.arguments === 'string' ? record.function.arguments : '';
        const id = typeof record.id === 'string' ? record.id : '';
        if (!name && !args && !id) return;
        const key = `call:${typeof record.index === 'number' ? record.index : position}`;
        this.slot(key, { id, name, arguments: args });
      });
    }
  }

  /** Complete calls in arrival order. The buffer is emptied. */
  drain(): ProviderToolCall[] {
    const out: ProviderToolCall[] = [];
    for (const key of this.order) {
      const call = this.calls.get(key);
      if (!call?.name) continue;
      out.push({
        id: call.id || `call_${out.length + 1}`,
        name: call.name,
        arguments: call.arguments.trim() || '{}',
      });
    }
    this.calls.clear();
    this.order.length = 0;
    return out;
  }
}

/** OpenAI-compatible `tools` array (OpenAI, Groq, OpenRouter, built-in lane). */
export function openAiTools(tools: readonly ProviderToolDefinition[]): object[] {
  return tools.map((tool) => ({
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }));
}

/** Anthropic `tools` array (optionally marking the final tool with ephemeral prompt caching). */
export function anthropicTools(
  tools: readonly ProviderToolDefinition[],
  cacheLast = false,
): object[] {
  return tools.map((tool, index) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.parameters,
    ...(cacheLast && index === tools.length - 1 ? { cache_control: { type: 'ephemeral' } } : {}),
  }));
}

/** Deterministic FNV-1a 32-bit hash for non-secret static prompt prefix cache keys. */
export function computeStaticPromptCacheKey(prefix: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < prefix.length; i += 1) {
    hash ^= prefix.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `kavora-prefix-${hash.toString(16).padStart(8, '0')}`;
}

/**
 * Fields Gemini's `Schema` proto accepts. `additionalProperties` and `default`
 * are absent from it, and an unknown field is rejected with HTTP 400, so they
 * are dropped here rather than at the call site.
 */
const GEMINI_SCHEMA_KEYS: ReadonlySet<string> = new Set([
  'type',
  'description',
  'enum',
  'minLength',
  'maxLength',
  'pattern',
  'minimum',
  'maximum',
  'items',
  'minItems',
  'maxItems',
  'properties',
  'required',
]);

function geminiSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(geminiSchema);
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!GEMINI_SCHEMA_KEYS.has(key)) continue;
    out[key] =
      key === 'properties' && entry && typeof entry === 'object'
        ? Object.fromEntries(
            Object.entries(entry as Record<string, unknown>).map(([name, schema]) => [
              name,
              geminiSchema(schema),
            ]),
          )
        : geminiSchema(entry);
  }
  return out;
}

/** Gemini `tools` array with function declarations. */
export function geminiTools(tools: readonly ProviderToolDefinition[]): object[] {
  return [
    {
      functionDeclarations: tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: geminiSchema(tool.parameters),
      })),
    },
  ];
}

/** Statuses that mean "this lane rejected the tools field", not "the request was bad". */
export function isToolUnsupportedStatus(status: number): boolean {
  return status === 400 || status === 404 || status === 422;
}

export function withoutTools(body: object): object {
  return Object.fromEntries(
    Object.entries(body as Record<string, unknown>).filter(
      ([key]) => key !== 'tools' && key !== 'tool_choice',
    ),
  );
}

export function withoutStructuredOutput(body: object): object {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    if (key === 'response_format' || key === 'prompt_cache_key') continue;
    if (key === 'generationConfig' && value && typeof value === 'object') {
      const cfg = { ...(value as Record<string, unknown>) };
      delete cfg.responseMimeType;
      delete cfg.responseSchema;
      next[key] = cfg;
      continue;
    }
    next[key] = value;
  }
  return next;
}


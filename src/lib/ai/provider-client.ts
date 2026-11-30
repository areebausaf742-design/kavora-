import type { ChatImagePart } from '@/lib/ai/image-attachments';
import { dataUrlFor } from '@/lib/ai/image-attachments';

export const providers = {
  openai: {
    name: 'OpenAI',
    env: 'OPENAI_API_KEY',
    base: 'https://api.openai.com/v1',
    models: ['gpt-4.1-mini', 'gpt-4.1', 'gpt-4.1-nano'],
  },
  anthropic: {
    name: 'Anthropic',
    env: 'ANTHROPIC_API_KEY',
    base: 'https://api.anthropic.com/v1',
    models: ['claude-sonnet-4-6', 'claude-opus-4-6', 'claude-haiku-4-5'],
  },
  gemini: {
    name: 'Google Gemini',
    env: 'GEMINI_API_KEY',
    base: 'https://generativelanguage.googleapis.com/v1beta',
    models: ['gemini-3.8-flash', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'],
  },
  groq: {
    name: 'Groq',
    env: 'GROQ_API_KEY',
    base: 'https://api.groq.com/openai/v1',
    models: ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b', 'llama-3.1-8b-instant'],
  },
  openrouter: {
    name: 'OpenRouter',
    env: 'OPENROUTER_API_KEY',
    base: 'https://openrouter.ai/api/v1',
    models: ['openai/gpt-4.1-mini', 'anthropic/claude-sonnet-4.6', 'google/gemini-3.5-flash-lite'],
  },
} as const;

/**
 * Keyless, OpenAI-compatible cloud model that powers Kavora out of the box.
 * It is only used after every BYOK header and server environment key has been
 * considered, and it never runs inside the unit-test runtime unless a request
 * explicitly opts in with `x-kavora-default-live: true`.
 */
export const BUILT_IN_LIVE_ENDPOINT = 'https://text.pollinations.ai/openai';
export const BUILT_IN_LIVE_MODEL = 'openai';
/** Retained for compatibility; live streams now use a per-chunk idle watchdog instead. */
export const BUILT_IN_LIVE_TIMEOUT_MS = 15_000;
/** Time allowed for the first upstream chunk, including model thinking time. */
export const STREAM_FIRST_CHUNK_TIMEOUT_MS = 45_000;
/** Maximum idle time between upstream chunks. */
export const STREAM_IDLE_TIMEOUT_MS = 15_000;
/** Hard ceiling for one live stream attempt, measured from the moment fetch starts. */
export const STREAM_TOTAL_CEILING_MS = 55_000;
/** Upstream statuses that earn one automatic retry before the first token is emitted. */
export const STREAM_RETRYABLE_STATUSES: ReadonlySet<number> = new Set([429, 502, 503]);
export const BUILT_IN_LIVE_MAX_CHARACTERS = 200_000;
export const DEFAULT_LIVE_HEADER = 'x-kavora-default-live';

export type Provider = keyof typeof providers;
export type Connection = { provider: Provider; model: string; apiKey: string };
export type Verification = {
  valid: boolean;
  provider: string;
  mode: 'live-cloud' | 'server-env' | 'local-fallback';
  latencyMs: number;
  message: string;
};

type Message = {
  role: 'system' | 'user' | 'assistant';
  content: string;
  images?: ChatImagePart[];
};

export type ProviderChatMessage = Message;

export function connectionSupportsVision(connection: {
  provider: Provider;
  model: string;
}): boolean {
  const model = connection.model.toLowerCase();
  if (connection.provider === 'gemini') return true;
  if (connection.provider === 'openai') return true;
  if (connection.provider === 'anthropic') return true;
  if (connection.provider === 'openrouter') {
    return /gpt-4|claude|gemini|vision|omni/i.test(model);
  }
  if (connection.provider === 'groq') {
    return /vision|llama-4|scout|maverick/i.test(model);
  }
  return false;
}

export function geminiPartsFor(message: Message): Array<Record<string, unknown>> {
  const parts: Array<Record<string, unknown>> = [];
  if (message.content.trim()) parts.push({ text: message.content });
  for (const image of message.images ?? []) {
    parts.push({ inlineData: { mimeType: image.mime, data: image.data } });
  }
  if (parts.length === 0) parts.push({ text: 'The user sent an image.' });
  return parts;
}

export function openAiContentFor(message: Message): unknown {
  if (!message.images?.length) return message.content;
  const parts: Array<Record<string, unknown>> = [];
  if (message.content.trim()) parts.push({ type: 'text', text: message.content });
  for (const image of message.images) {
    parts.push({ type: 'image_url', image_url: { url: dataUrlFor(image) } });
  }
  return parts;
}

export function anthropicContentFor(message: Message): unknown {
  if (!message.images?.length) return message.content;
  const parts: Array<Record<string, unknown>> = [];
  if (message.content.trim()) parts.push({ type: 'text', text: message.content });
  for (const image of message.images) {
    parts.push({
      type: 'image',
      source: { type: 'base64', media_type: image.mime, data: image.data },
    });
  }
  return parts;
}
export const isProvider = (value: unknown): value is Provider =>
  typeof value === 'string' && Object.hasOwn(providers, value);
export const isModel = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/.test(value);
export const isApiKey = (value: unknown): value is string =>
  typeof value === 'string' && /^[!-~]{8,512}$/.test(value);

export function resolveConnection(headers: Headers, fallback?: Provider): Connection | null {
  const provider = headers.get('x-kavora-provider') ?? fallback;
  if (!isProvider(provider)) return null;
  const model = headers.get('x-kavora-model') ?? providers[provider].models[0];
  const apiKey =
    headers.get('x-kavora-api-key') ??
    (typeof window === 'undefined' ? process.env[providers[provider].env] : undefined);
  return isModel(model) && isApiKey(apiKey) ? { provider, model, apiKey } : null;
}

function runtimeEnv(key: string): string | undefined {
  try {
    return typeof process === 'undefined' ? undefined : process.env[key];
  } catch {
    return undefined;
  }
}

function readOptionalHeader(headers: Headers, name: string): string | null {
  try {
    return headers.get(name);
  } catch {
    return null;
  }
}

/** True inside the unit-test runtime (vitest/jest), where live network calls are skipped. */
export function isTestRuntime(): boolean {
  return runtimeEnv('NODE_ENV') === 'test' || Boolean(runtimeEnv('VITEST'));
}

/**
 * Resolve the built-in, zero-key default live model. It is active automatically
 * whenever Kavora runs outside the unit-test runtime, and a test can opt in by
 * sending `x-kavora-default-live: true`.
 */
export function resolveBuiltInLiveModel(headers = new Headers()): string | null {
  return isBuiltInLiveEnabled(headers) ? BUILT_IN_LIVE_MODEL : null;
}

/** Whether the built-in keyless lane is enabled for the current request. */
export function isBuiltInLiveEnabled(headers = new Headers()): boolean {
  const override = readOptionalHeader(headers, DEFAULT_LIVE_HEADER);
  return override === 'true' || (override !== 'false' && !isTestRuntime());
}

/** Keys the built-in streamer must not forward upstream. */
const DROPPED_HEADERS = new Set([
  'connection',
  'content-length',
  'host',
  'keep-alive',
  'proxy-authorization',
  'te',
  'transfer-encoding',
  'upgrade',
  'accept-encoding',
  'authorization',
  'cookie',
]);

function outboundHeaders(source?: HeadersInit): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream, application/json',
  };
  const entries =
    source instanceof Headers
      ? Array.from(source.entries())
      : Object.entries(Object.fromEntries(new Headers(source ?? {})));
  // Never forward an unrelated credential (such as a stale x-kavora-api-key) upstream.
  for (const [name, value] of entries) {
    const lower = name.toLowerCase();
    if (DROPPED_HEADERS.has(lower) || lower.startsWith('x-kavora-') || lower.startsWith('x-')) {
      continue;
    }
    headers[name] = value;
  }
  return headers;
}

const STREAM_RETRY_DELAY_MS = 250;
const MAX_RETRY_AFTER_MS = 5_000;

function setWatchdogTimer(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
  const timer = setTimeout(fn, ms);
  // Never keep a Node process alive just for the watchdog.
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    (timer as unknown as { unref: () => void }).unref();
  }
  return timer;
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  }
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isFinite(timestamp)) {
    return Math.max(0, timestamp - Date.now());
  }
  return null;
}

type StreamWatchdog = {
  /** AbortSignal wired into the upstream fetch and body reader. */
  signal: AbortSignal;
  /** Reset the idle countdown. Call every time an upstream chunk arrives. */
  poke: () => void;
  /** Clear both timers and detach the caller-signal listener. */
  cancel: () => void;
};

/**
 * Allow `firstChunkMs` for the first chunk, then reset the `idleMs` countdown
 * on each chunk. The `totalMs` ceiling applies across both phases.
 */
function createStreamWatchdog(
  signal: AbortSignal | undefined,
  idleMs: number,
  totalMs: number,
  firstChunkMs = STREAM_FIRST_CHUNK_TIMEOUT_MS,
): StreamWatchdog {
  const controller = new AbortController();
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let totalTimer: ReturnType<typeof setTimeout> | undefined;

  const clearTimers = () => {
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    if (totalTimer !== undefined) clearTimeout(totalTimer);
    idleTimer = undefined;
    totalTimer = undefined;
  };
  const abortWith = (message: string) => {
    if (controller.signal.aborted) return;
    controller.abort(new DOMException(message, 'TimeoutError'));
    clearTimers();
  };
  const armIdleTimer = (delayMs: number) => {
    if (controller.signal.aborted) return;
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    idleTimer = setWatchdogTimer(() => abortWith('Live stream went idle.'), delayMs);
  };
  const onCallerAbort = () => {
    if (controller.signal.aborted) return;
    controller.abort(signal?.reason);
    clearTimers();
  };
  if (signal) {
    if (signal.aborted) {
      controller.abort(signal.reason);
    } else {
      signal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }
  totalTimer = setWatchdogTimer(
    () => abortWith('Live stream reached its total time ceiling.'),
    totalMs,
  );
  armIdleTimer(firstChunkMs);
  return {
    signal: controller.signal,
    poke: () => armIdleTimer(idleMs),
    cancel: () => {
      clearTimers();
      signal?.removeEventListener('abort', onCallerAbort);
    },
  };
}

/**
 * Open an upstream response with one automatic retry on HTTP 429/502/503.
 * The retry can only happen before the first token is emitted — once the
 * response body starts streaming, mid-stream failures propagate to the caller.
 */
async function fetchUpstreamWithRetry(
  fetchImpl: typeof fetch,
  input: Parameters<typeof fetch>[0],
  init: RequestInit,
  retry = true,
): Promise<Response> {
  const signal = init.signal ?? undefined;
  for (let attempt = 1; ; attempt++) {
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException('Aborted', 'AbortError');
    }
    const response = await fetchImpl(input, init);
    if (!retry || response.ok || attempt >= 2 || !STREAM_RETRYABLE_STATUSES.has(response.status)) {
      return response;
    }
    const retryAfterMs = parseRetryAfterMs(response.headers?.get?.('retry-after') ?? null);
    if (retryAfterMs !== null && retryAfterMs > MAX_RETRY_AFTER_MS) {
      return response;
    }
    const delayMs = retryAfterMs !== null ? Math.max(50, retryAfterMs) : STREAM_RETRY_DELAY_MS;
    // The first attempt produced no tokens yet: give a transient upstream one more shot.
    await response.body?.cancel().catch(() => undefined);
    await abortableSleep(delayMs, signal);
  }
}

/** Extract the exact text delta out of one upstream SSE/JSON frame. */
export function extractStreamText(payload: unknown): string | undefined {
  if (typeof payload === 'string') return payload || undefined;
  if (typeof payload !== 'object' || payload === null) return undefined;
  const event = payload as {
    choices?: Array<{
      delta?: { content?: unknown };
      message?: { content?: unknown };
      text?: unknown;
    }>;
    delta?: { content?: unknown };
    text?: unknown;
    content?: unknown;
  };
  const candidates = [
    event.choices?.[0]?.delta?.content,
    event.choices?.[0]?.message?.content,
    event.choices?.[0]?.text,
    event.delta?.content,
    event.text,
    event.content,
  ];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    if (!candidate) continue;
    return candidate;
  }
  return undefined;
}

/**
 * Normalize upstream bytes into an async iterator of text deltas. Both SSE
 * (`data: {...}` / `data: [DONE]`) and a single JSON completion body are
 * supported, so a proxy that buffers the answer still streams correctly.
 * `onChunk` fires every time a raw upstream chunk arrives (used by the idle watchdog).
 */
export async function* iterateCompletionStream(
  body: ReadableStream<Uint8Array>,
  onChunk?: () => void,
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let pendingRaw = '';
  let sawEventStream = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      onChunk?.();
      buffer += decoder.decode(value, { stream: true });
      // A JSON/plain-text body has no "data:" frames; keep it intact until the end.
      if (!sawEventStream) {
        const trimmed = buffer.trimStart();
        if (!trimmed) continue;
        if (!trimmed.startsWith('data:')) {
          pendingRaw += buffer;
          buffer = '';
          continue;
        }
      }
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        if (!line.startsWith('data:')) continue;
        sawEventStream = true;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(data);
        } catch {
          continue;
        }
        const text = extractStreamText(parsed);
        if (text) yield text;
      }
    }

    buffer += decoder.decode();
    if (!sawEventStream) {
      // One non-streaming JSON completion body.
      const source = (pendingRaw + buffer).trim();
      if (!source) return;
      if (/^data:/.test(source)) {
        for (const line of source.split(/\r?\n/)) {
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const text = extractStreamText(JSON.parse(payload));
            if (text) yield text;
          } catch {
            /* Ignore malformed frames. */
          }
        }
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(source);
      } catch {
        // A plain-text body is an upstream notice (quota, maintenance, or an error
        // page), never a completion: throwing lets the caller fall back instead of
        // showing that notice to the user as if it were the answer.
        parsed = undefined;
      }
      const text = extractStreamText(parsed);
      if (!text) throw new Error('Built-in live provider returned an unsupported completion body.');
      yield text;
      return;
    }

    // Flush a final frame that arrived without a trailing newline.
    const tail = buffer.trim();
    if (tail.startsWith('data:')) {
      const payload = tail.slice(5).trim();
      if (payload && payload !== '[DONE]') {
        try {
          const text = extractStreamText(JSON.parse(payload));
          if (text) yield text;
        } catch {
          /* Ignore a truncated final frame. */
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/**
 * Built-in zero-key live streamer. Mirrors the OpenAI chat-completions
 * contract against a keyless upstream endpoint with a per-chunk idle watchdog
 * (with extra time for the first chunk), a total time ceiling, and a
 * hard output cap, so a stalled or runaway upstream can never block Kavora:
 * the caller falls back to the local ReAct synthesizer. HTTP 429/502/503
 * responses are retried once before the first token is emitted.
 */
export async function* streamBuiltInFreeProvider(
  messages: Message[],
  systemPrompt: string,
  signal?: AbortSignal,
  options: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    headers?: HeadersInit;
    firstChunkMs?: number;
    noRetry?: boolean;
  } = {},
): AsyncGenerator<string> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('No fetch implementation is available.');
  const system = systemPrompt.trim();
  const turns = messages.filter(
    (message) => message.role !== 'system' && message.content.trim().length > 0,
  );
  // `timeoutMs` overrides the per-chunk idle window (not the total ceiling).
  const watchdog = createStreamWatchdog(
    signal,
    options.timeoutMs ?? STREAM_IDLE_TIMEOUT_MS,
    STREAM_TOTAL_CEILING_MS,
    options.firstChunkMs ?? STREAM_FIRST_CHUNK_TIMEOUT_MS,
  );
  try {
    const response = await fetchUpstreamWithRetry(
      fetchImpl,
      BUILT_IN_LIVE_ENDPOINT,
      {
        method: 'POST',
        headers: outboundHeaders(options.headers),
        body: JSON.stringify({
          model: BUILT_IN_LIVE_MODEL,
          messages: [...(system ? [{ role: 'system' as const, content: system }] : []), ...turns],
          stream: true,
        }),
        signal: watchdog.signal,
        redirect: 'error',
        cache: 'no-store',
        credentials: 'omit',
      },
      !options.noRetry,
    );
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`Built-in live provider unavailable (HTTP ${response.status}).`);
    }
    let emitted = 0;
    for await (const text of iterateCompletionStream(response.body, watchdog.poke)) {
      emitted += text.length;
      if (emitted > BUILT_IN_LIVE_MAX_CHARACTERS) break;
      yield text;
    }
    if (emitted === 0) throw new Error('Built-in live provider returned no text.');
  } finally {
    watchdog.cancel();
  }
}

function auth({ provider, apiKey }: Connection): Record<string, string> {
  if (provider === 'anthropic')
    return {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      ...(typeof window !== 'undefined'
        ? { 'anthropic-dangerous-direct-browser-access': 'true' }
        : {}),
    };
  if (provider === 'gemini') return { 'x-goog-api-key': apiKey };
  return { Authorization: `Bearer ${apiKey}` };
}

export async function verifyConnection(
  connection: Connection,
  signal?: AbortSignal,
): Promise<Verification> {
  const { provider, model } = connection;
  const start = performance.now();
  let valid = false;
  let message = 'The provider could not be reached. Check network access and browser CORS support.';
  try {
    // OpenRouter's key endpoint and Groq's catalog authenticate without generating tokens.
    const path =
      provider === 'openrouter'
        ? '/key'
        : provider === 'groq'
          ? '/models'
          : `/models/${encodeURIComponent(model)}`;
    const response = await fetch(`${providers[provider].base}${path}`, {
      headers: auth(connection),
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(8000)])
        : AbortSignal.timeout(8000),
    });
    valid = response.ok;
    message = valid
      ? provider === 'openrouter' || provider === 'groq'
        ? 'Connection verified; model access was not tested.'
        : 'Connection and model verified.'
      : `Provider rejected verification (HTTP ${response.status}).`;
    await response.body?.cancel();
  } catch {
    /* Never expose upstream errors or credentials. */
  }
  return {
    valid,
    provider,
    mode: valid ? 'live-cloud' : 'local-fallback',
    latencyMs: Math.round(performance.now() - start),
    message,
  };
}

/** Token usage reported by the upstream provider itself (never estimated here). */
export interface ProviderUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface ProviderStreamOptions {
  /** Output cap sent upstream (`max_tokens` / `max_output_tokens` / `maxOutputTokens`). */
  maxOutputTokens?: number;
  temperature?: number;
  /** Receives usage figures exactly as the provider reports them, possibly in parts. */
  onUsage?: (usage: ProviderUsage) => void;
  /** Receives `length` when the provider stopped because of the output cap. */
  onFinish?: (reason: 'length' | 'stop' | 'other') => void;
  fetchImpl?: typeof fetch;
  modelId?: 'kavora' | 'kavora-pro' | 'kavora-light';
  extendedThinking?: boolean;
  thinkingLevel?: 'minimal' | 'low' | 'high';
  firstChunkMs?: number;
  noRetry?: boolean;
}

/**
 * Raised when the upstream answers with a non-2xx status before streaming starts.
 * Carries only the numeric status: the upstream body may echo request content.
 */
export class ProviderHttpError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Provider stream unavailable (HTTP ${status}).`);
    this.name = 'ProviderHttpError';
    this.status = status;
  }
}

/** Loose shape of upstream stream frames; every field is optional and validated before use. */
interface UpstreamFrame {
  type?: string;
  message?: { usage?: { input_tokens?: unknown } };
  usage?: {
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
    total_tokens?: unknown;
    output_tokens?: unknown;
  };
  usageMetadata?: {
    promptTokenCount?: unknown;
    candidatesTokenCount?: unknown;
    totalTokenCount?: unknown;
  };
  delta?: { stop_reason?: unknown };
  choices?: Array<{ finish_reason?: unknown }>;
  candidates?: Array<{ finishReason?: unknown }>;
}

const finiteCount = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

/** Read usage from one parsed frame, using each provider's documented field names. */
export function extractProviderUsage(
  provider: Provider,
  event: unknown,
): ProviderUsage | undefined {
  if (typeof event !== 'object' || event === null) return undefined;
  const frame = event as UpstreamFrame;
  if (provider === 'anthropic') {
    if (frame.type === 'message_start') {
      const promptTokens = finiteCount(frame.message?.usage?.input_tokens);
      return promptTokens === undefined ? undefined : { promptTokens };
    }
    if (frame.type === 'message_delta') {
      const completionTokens = finiteCount(frame.usage?.output_tokens);
      return completionTokens === undefined ? undefined : { completionTokens };
    }
    return undefined;
  }
  if (provider === 'gemini') {
    const meta = frame.usageMetadata;
    if (!meta) return undefined;
    const usage: ProviderUsage = {
      promptTokens: finiteCount(meta.promptTokenCount),
      completionTokens: finiteCount(meta.candidatesTokenCount),
      totalTokens: finiteCount(meta.totalTokenCount),
    };
    return usage.promptTokens === undefined &&
      usage.completionTokens === undefined &&
      usage.totalTokens === undefined
      ? undefined
      : usage;
  }
  const usage = frame.usage;
  if (!usage || typeof usage !== 'object') return undefined;
  const result: ProviderUsage = {
    promptTokens: finiteCount(usage.prompt_tokens),
    completionTokens: finiteCount(usage.completion_tokens),
    totalTokens: finiteCount(usage.total_tokens),
  };
  return result.promptTokens === undefined &&
    result.completionTokens === undefined &&
    result.totalTokens === undefined
    ? undefined
    : result;
}

/** Normalize each provider's stop reason to `length`, `stop`, or `other`. */
export function extractFinishReason(
  provider: Provider,
  event: unknown,
): 'length' | 'stop' | 'other' | undefined {
  if (typeof event !== 'object' || event === null) return undefined;
  const frame = event as UpstreamFrame;
  let raw: unknown;
  if (provider === 'anthropic') {
    if (frame.type === 'message_delta') raw = frame.delta?.stop_reason;
  } else if (provider === 'gemini') {
    raw = frame.candidates?.[0]?.finishReason;
  } else {
    raw = frame.choices?.[0]?.finish_reason;
  }
  if (typeof raw !== 'string' || raw.length === 0) return undefined;
  const lower = raw.toLowerCase();
  if (lower === 'length' || lower === 'max_tokens') return 'length';
  if (lower === 'stop' || lower === 'end_turn' || lower === 'stop_sequence') return 'stop';
  return 'other';
}

export async function* streamProvider(
  connection: Connection,
  messages: Message[],
  signal?: AbortSignal,
  options: ProviderStreamOptions = {},
): AsyncGenerator<string> {
  const { provider, model } = connection;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const system = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n');
  const turns = messages.filter((m) => m.role !== 'system');
  const maxOutputTokens = options.maxOutputTokens;
  const temperature = options.temperature;
  const sampling = temperature === undefined ? {} : { temperature };
  let path = '/chat/completions';
  let body: object = {
    model,
    messages: messages.map((m) => ({
      role: m.role,
      content: openAiContentFor(m),
    })),
    stream: true,
    ...(maxOutputTokens === undefined ? {} : { max_tokens: maxOutputTokens }),
    ...sampling,
  };
  if (provider === 'anthropic') {
    path = '/messages';
    body = {
      model,
      messages: turns.map((m) => ({
        role: m.role,
        content: anthropicContentFor(m),
      })),
      ...(system ? { system } : {}),
      stream: true,
      // Anthropic requires an explicit output cap; 4096 is the historical default.
      max_tokens: maxOutputTokens ?? 4096,
      ...sampling,
    };
  } else if (provider === 'gemini') {
    path = `/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
    const thinkingLevel =
      options.thinkingLevel ??
      (options.modelId === 'kavora-pro' || options.extendedThinking ? 'high' : 'low');
    body = {
      contents: turns.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: geminiPartsFor(m),
      })),
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      generationConfig: {
        maxOutputTokens:
          thinkingLevel === 'high'
            ? Math.max(8192, maxOutputTokens ?? 0)
            : Math.max(2048, maxOutputTokens ?? 0),
        thinkingConfig: { thinkingLevel },
      },
    };
  }
  const watchdog = createStreamWatchdog(
    signal,
    STREAM_IDLE_TIMEOUT_MS,
    STREAM_TOTAL_CEILING_MS,
    options.firstChunkMs ?? STREAM_FIRST_CHUNK_TIMEOUT_MS,
  );
  try {
    const makeRequest = (requestBody: object) => ({
      method: 'POST',
      headers: { ...auth(connection), 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
      signal: watchdog.signal,
      redirect: 'error' as const,
      cache: 'no-store' as const,
      credentials: 'omit' as const,
    });
    let response = await fetchUpstreamWithRetry(
      fetchImpl,
      `${providers[provider].base}${path}`,
      makeRequest(body),
      !options.noRetry,
    );
    if (
      provider === 'gemini' &&
      response.status === 400 &&
      'generationConfig' in body &&
      typeof body.generationConfig === 'object' &&
      body.generationConfig !== null &&
      'thinkingConfig' in body.generationConfig
    ) {
      await response.body?.cancel();
      const generationConfig = { ...body.generationConfig } as Record<string, unknown>;
      delete generationConfig.thinkingConfig;
      response = await fetchUpstreamWithRetry(
        fetchImpl,
        `${providers[provider].base}${path}`,
        makeRequest({ ...body, generationConfig }),
        !options.noRetry,
      );
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new ProviderHttpError(response.status);
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    let data: string[] = [];
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        watchdog.poke();
        buffer += value;
        let newline: number;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline).replace(/\r$/, '');
          buffer = buffer.slice(newline + 1);
          if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
          if (line || !data.length) continue;
          const payload = data.join('\n');
          data = [];
          if (payload === '[DONE]') return;
          const event = JSON.parse(payload);
          if (event.error || event.type === 'error')
            throw new Error('Provider interrupted the stream.');
          const usage = extractProviderUsage(provider, event);
          if (usage) options.onUsage?.(usage);
          const finish = extractFinishReason(provider, event);
          if (finish) options.onFinish?.(finish);
          const text =
            provider === 'gemini'
              ? event.candidates?.[0]?.content?.parts
                  ?.map((part: { text?: string; thought?: boolean }) =>
                    part.thought ? '' : (part.text ?? ''),
                  )
                  .join('')
              : provider === 'anthropic'
                ? event.delta?.text
                : event.choices?.[0]?.delta?.content;
          if (typeof text === 'string' && text) yield text;
        }
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  } finally {
    watchdog.cancel();
  }
}

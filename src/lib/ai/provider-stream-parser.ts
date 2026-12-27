import type { Provider } from '@/lib/ai/provider-client';
import type { ProviderUsage } from '@/lib/ai/provider-tools';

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
  onFinish?: (reason: 'length' | 'stop' | 'other') => void,
  /** Receives every parsed JSON frame, for tool-call reassembly. */
  onFrame?: (event: unknown) => void,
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
        const finish = extractFinishReason(
          'openai',
          parsed as Parameters<typeof extractFinishReason>[1],
        );
        if (finish) onFinish?.(finish);
        onFrame?.(parsed);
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
            const tailFrame: unknown = JSON.parse(payload);
            onFrame?.(tailFrame);
            const text = extractStreamText(tailFrame);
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
      if (parsed === undefined) {
        throw new Error('Built-in live provider returned an unsupported completion body.');
      }
      onFrame?.(parsed);
      // A tool-call-only completion carries no text; the caller decides.
      const text = extractStreamText(parsed);
      if (text) yield text;
      return;
    }

    // Flush a final frame that arrived without a trailing newline.
    const tail = buffer.trim();
    if (tail.startsWith('data:')) {
      const payload = tail.slice(5).trim();
      if (payload && payload !== '[DONE]') {
        try {
          const finalFrame: unknown = JSON.parse(payload);
          onFrame?.(finalFrame);
          const text = extractStreamText(finalFrame);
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
 * Built-in live streamer. Mirrors the OpenAI chat-completions contract against
 * the current Pollinations API (`POST /v1/chat/completions` on `gen.pollinations.ai`)
 * with a per-chunk idle watchdog (with extra time for the first chunk), a total
 * time ceiling, and a hard output cap, so a stalled or runaway upstream can
 * never block Kavora: the caller falls back to the local ReAct synthesizer.
 * HTTP 429/502/503 responses are retried once before the first token is emitted.
 * The model id comes from server-side catalogue discovery (cached, validated),
 * and the request authenticates with the server-only `POLLINATIONS_API_KEY`.
 */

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

/** Bound selected-model startup independently of upstream heartbeats and retry waits. */

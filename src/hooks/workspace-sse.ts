import type { ChatStreamEvent } from '@/lib/ai/types';
import type { MessageToolActivity } from '@/types/workspace';

export interface WorkspaceError {
  code: string;
  message: string;
  status?: number;
  retryAfterSec?: number;
}

export async function readErrorDetails(response: Response): Promise<WorkspaceError> {
  const fallbackMessage =
    response.status === 429
      ? 'Rate limit reached. Please wait a moment before sending another message.'
      : response.status === 409 || response.status === 410
        ? 'An attached photo is no longer available. Attach it again to continue.'
        : response.status === 503
          ? 'Kavora is temporarily unavailable. Please try again in a moment.'
          : 'Your message could not be processed. Check the request and try again.';
  const rawRetryAfter = response.headers?.get?.('retry-after');
  const parsedRetrySec = rawRetryAfter ? Number(rawRetryAfter.trim()) : NaN;
  const retryAfterSec =
    Number.isFinite(parsedRetrySec) && parsedRetrySec > 0 ? Math.ceil(parsedRetrySec) : undefined;
  try {
    const body = (await response.json()) as {
      error?: string | { code?: unknown; message?: unknown };
    };
    const errorObj = typeof body?.error === 'object' && body.error !== null ? body.error : null;
    const code =
      typeof errorObj?.code === 'string'
        ? errorObj.code
        : response.status === 429
          ? 'RATE_LIMITED'
          : `HTTP_${response.status}`;
    const message =
      typeof errorObj?.message === 'string' && errorObj.message.trim()
        ? errorObj.message
        : typeof body?.error === 'string' && body.error.trim()
          ? body.error
          : fallbackMessage;
    return { code, message, status: response.status, retryAfterSec };
  } catch {
    return {
      code: response.status === 429 ? 'RATE_LIMITED' : `HTTP_${response.status}`,
      message: fallbackMessage,
      status: response.status,
      retryAfterSec,
    };
  }
}

/**
 * Validate a streamed `tool_start` frame. Every field is checked and bounded
 * before it reaches state: the frame is server-authored, but it crosses a
 * network boundary and must never be able to inject arbitrary text or grow the
 * turn without limit.
 */
export function readToolStart(
  event: Extract<ChatStreamEvent, { type: 'tool_start' }>,
): MessageToolActivity | null {
  const name = typeof event.name === 'string' ? event.name.trim().slice(0, 96) : '';
  const provider = typeof event.provider === 'string' ? event.provider.trim().slice(0, 48) : '';
  const label = typeof event.label === 'string' ? event.label.trim().slice(0, 140) : '';
  if (!name || !provider) return null;
  return { name, provider, label: label || provider, state: 'running' };
}

type ToolResult = Pick<MessageToolActivity, 'name' | 'state' | 'durationMs' | 'reason'>;

export function readToolResult(
  event: Extract<ChatStreamEvent, { type: 'tool_result' }>,
): ToolResult | null {
  const name = typeof event.name === 'string' ? event.name.trim().slice(0, 96) : '';
  if (!name) return null;
  const state: MessageToolActivity['state'] =
    event.state === 'failed' || event.state === 'skipped' || event.state === 'succeeded'
      ? event.state
      : 'succeeded';
  const durationMs =
    typeof event.durationMs === 'number' &&
    Number.isFinite(event.durationMs) &&
    event.durationMs >= 0
      ? Math.min(event.durationMs, 10 * 60_000)
      : undefined;
  const reason =
    state === 'failed' && typeof event.reason === 'string' ? event.reason.trim().slice(0, 200) : '';
  return {
    name,
    state,
    ...(reason ? { reason } : {}),
    ...(durationMs === undefined ? {} : { durationMs }),
  };
}

/** Apply a result to the running entry, or append one if its start was lost. */
export function settleToolActivity(
  tools: MessageToolActivity[] | undefined,
  result: ToolResult,
): MessageToolActivity[] {
  const current = tools ?? [];
  const index = current.findLastIndex((tool) => tool.name === result.name);
  if (index < 0) {
    return [...current, { provider: 'plugin', label: 'Connected app', ...result }];
  }
  const next = current.slice();
  next[index] = { ...current[index]!, ...result };
  return next;
}

/**
 * Consume a `text/event-stream` body, dispatching each `data:` frame as a
 * parsed ChatStreamEvent. Consecutive delta frames arriving inside the same
 * read chunk are coalesced so high-throughput streams do not flood React state.
 */
export async function readSseStream(
  response: Response,
  signal: AbortSignal,
  onEvent: (event: ChatStreamEvent) => void,
  onChunk?: () => void,
): Promise<void> {
  if (!response.body) throw new Error('The chat stream has no body.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const parseFrame = (frame: string): ChatStreamEvent | null => {
    const data: string[] = [];
    for (const line of frame.split('\n')) {
      if (!line || line.startsWith(':')) continue;
      const separator = line.indexOf(':');
      const field = separator < 0 ? line : line.slice(0, separator);
      const value = separator < 0 ? '' : line.slice(separator + 1).replace(/^ /, '');
      if (field === 'data') data.push(value);
    }
    if (data.length === 0) return null;
    try {
      return JSON.parse(data.join('\n')) as ChatStreamEvent;
    } catch {
      return null;
    }
  };

  const pump = (flush: boolean) => {
    buffer = buffer.replace(/\r\n/g, '\n');
    let pendingDelta = '';
    let pendingThought = '';
    const flushDelta = () => {
      if (!pendingDelta || signal.aborted) {
        pendingDelta = '';
        return;
      }
      onEvent({ type: 'delta', content: pendingDelta });
      pendingDelta = '';
    };
    const flushThought = () => {
      if (!pendingThought || signal.aborted) {
        pendingThought = '';
        return;
      }
      onEvent({ type: 'thought_delta', content: pendingThought });
      pendingThought = '';
    };

    const handleFrame = (frame: string) => {
      if (signal.aborted) return;
      const event = parseFrame(frame);
      if (!event) return;
      // `text_delta` is answer text exactly like `delta` (the post-<thought>
      // rename from the route): coalesce both into the same delta stream.
      if (event.type === 'delta' || event.type === 'text_delta') {
        pendingDelta += event.content;
      } else if (event.type === 'thought_delta') {
        pendingThought += event.content;
      } else {
        flushDelta();
        flushThought();
        onEvent(event);
      }
    };

    let separator = buffer.indexOf('\n\n');
    while (separator >= 0) {
      if (signal.aborted) return;
      const frame = buffer.slice(0, separator);
      buffer = buffer.slice(separator + 2);
      if (frame.trim()) handleFrame(frame);
      separator = buffer.indexOf('\n\n');
    }
    if (flush && !signal.aborted && buffer.trim()) {
      handleFrame(buffer);
      buffer = '';
    }
    flushDelta();
    flushThought();
  };

  const onAbort = () => {
    void reader.cancel(signal.reason).catch(() => undefined);
  };
  if (signal.aborted) onAbort();
  else signal.addEventListener('abort', onAbort, { once: true });

  try {
    while (true) {
      if (signal.aborted) throw signal.reason ?? new Error('The chat stream was aborted.');
      const { done, value } = await reader.read();
      if (signal.aborted) throw signal.reason ?? new Error('The chat stream was aborted.');
      if (done) break;
      onChunk?.();
      buffer += decoder.decode(value, { stream: true });
      pump(false);
      if (signal.aborted) throw signal.reason ?? new Error('The chat stream was aborted.');
    }
    buffer += decoder.decode();
    pump(true);
  } finally {
    signal.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }
}


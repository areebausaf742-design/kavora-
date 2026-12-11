import {
  detectVisualIntent,
  isVisualEnhancementEnabled,
  latestUserMessage,
  prepareVisualContext,
  withGuaranteedVisualStream,
  type ResolvedVisual,
} from '@/lib/ai/answer-enhancer';
import { createChatStream, isDefaultLiveEnabled, type PluginToolActivity } from '@/lib/ai/engine';
import {
  ATTACHMENT_BODY_HEADER,
  MAX_ATTACHMENT_REQUEST_BYTES,
} from '@/features/attachments/contracts';
import { providers, resolveBuiltInLiveModel } from '@/lib/ai/provider-client';
import {
  chatRateLimiter,
  contentLengthExceeds,
  getClientKey,
  isServerProvidersEnabled,
  payloadTooLargeResponse,
  rateLimitResponse,
  readJsonBody,
  withRateLimitHeaders,
} from '@/lib/ai/rate-limit';
import { crossOriginRejectionResponse, isSameOriginRequest } from '@/lib/same-origin';
import { planSpeed } from '@/lib/ai/speed-router';
import { dedupeTranscript, withPluginContext } from '@/lib/ai/transcript';
import { readEngineFrames, SseWriter } from './sse';
import { webSearchRateLimiter } from '@/server/search/web-search';
import { validateChatRequest, type ValidatedChatRequest } from '@/lib/ai/validation';
import type { ValidationIssue } from '@/lib/ai/types';
import {
  runChatPluginContext,
  runChatPluginToolCall,
  type ChatPluginToolActivity,
} from '@/server/plugins/chat';
import { hasBearerAuthorization } from '@/server/plugins/connections/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SPECULATION_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

/** Reads the client's optional speculative-execution id; unknown/malformed values are ignored. */
function readSpeculationId(headers: Headers): string | null {
  const raw = headers.get('x-kavora-speculation-id')?.trim();
  if (!raw || !SPECULATION_ID_PATTERN.test(raw)) return null;
  return raw;
}
/**
 * Vercel kills the function at this limit (the maximum every plan supports:
 * Hobby clamps to 300 s, Pro/Enterprise default to it). A think-longer turn can
 * legitimately deliberate for minutes, so the value must stay at the ceiling.
 * `CHAT_ROUTE_BUDGET_MS` stops the work slightly earlier, while the stream can
 * still be closed with a real error frame instead of a dropped connection.
 */
export const maxDuration = 300;

/**
 * Hard ceiling for one chat turn, kept below `maxDuration` so the route — not
 * the platform — ends an over-budget turn. Without it a slow deep-reasoning
 * chain could outlive the function and the browser reported the truncated
 * connection as "Could not reach the server.".
 */
export const CHAT_ROUTE_BUDGET_MS = 270_000;

/** Typed terminal code for a turn stopped by the execution budget. */
export const CHAT_MODEL_TIMEOUT_CODE = 'model_timeout';

/** Native PDF OCR may take minutes; keep its first-token budget below Vercel's 300s ceiling. */
export const CHAT_PDF_READ_TIMEOUT_MS = 240_000;
export const CHAT_PDF_TIMEOUT_CODE = 'gemini_pdf_timeout';
const PDF_READ_TIMEOUT_MESSAGE = 'Gemini took too long to read the PDF.';

/** Tool activity flushes every second; a heartbeat comment goes out every 10s. */
const KEEP_ALIVE_TICK_MS = 1_000;
const KEEP_ALIVE_HEARTBEAT_TICKS = 10;

/**
 * Fixed, credential-free text for a turn that the upstream cut off. Upstream
 * error messages are never forwarded to the client or logs.
 */
const STREAM_INTERRUPTED_MESSAGE =
  'The response was interrupted before it finished. Please try again.';

/** Fixed text for a turn stopped by the route budget (see CHAT_ROUTE_BUDGET_MS). */
const MODEL_TIMEOUT_MESSAGE = 'The model took too long to think. Please try again.';

/**
 * A per-turn timer that must never hold a finished invocation (or a test run)
 * open on its own.
 */
function scheduleRouteBudget(callback: () => void, ms: number): ReturnType<typeof setTimeout> {
  const timer = setTimeout(callback, ms);
  (timer as { unref?: () => void }).unref?.();
  return timer;
}

export const CHAT_MAX_BODY_BYTES = 512_000;
/**
 * Attachment-bearing chat requests have the same 4 MiB hard cap as direct
 * attachment uploads. Ordinary chat keeps the smaller 512 KB cap.
 */
export const CHAT_MAX_ATTACHMENT_BODY_BYTES = MAX_ATTACHMENT_REQUEST_BYTES;
// One definition, shared with the client that has to send the header.
export { ATTACHMENT_BODY_HEADER };

function jsonError(message: string, errors?: ValidationIssue[]): Response {
  return Response.json(
    {
      error: {
        code: 'VALIDATION_ERROR',
        message,
        ...(errors ? { details: errors } : {}),
      },
    },
    { status: 400, headers: { 'Cache-Control': 'no-store' } },
  );
}

/**
 * When `KAVORA_SERVER_PROVIDERS=off`, block fetches to server provider bases
 * so the engine cannot spend server keys (it falls back to the local
 * synthesizer). BYOK and the keyless built-in lane are unaffected. The engine
 * itself is outside this agent's ownership, so the gate lives here.
 */
function serverProviderBlockingFetch(): typeof fetch {
  const blockedBases = Object.values(providers).map((provider) => provider.base);
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (blockedBases.some((base) => url.startsWith(base))) {
      throw new Error('Server providers are disabled.');
    }
    return globalThis.fetch(input, init);
  }) as typeof fetch;
}

export async function POST(request: Request): Promise<Response> {
  // Refuse cross-site POSTs before spending any upstream provider quota.
  if (!isSameOriginRequest(request)) return crossOriginRejectionResponse();

  const clientKey = getClientKey(request);
  const bodyLimit =
    request.headers.get(ATTACHMENT_BODY_HEADER) === '1'
      ? CHAT_MAX_ATTACHMENT_BODY_BYTES
      : CHAT_MAX_BODY_BYTES;

  // 413 before parsing, then the rate limit, then the bounded read/parse.
  if (contentLengthExceeds(request, bodyLimit)) {
    return payloadTooLargeResponse();
  }

  const rateLimit = await chatRateLimiter.checkAsync(clientKey);
  const headers = new Headers();
  withRateLimitHeaders(headers, rateLimit);

  if (!rateLimit.allowed) {
    const response = rateLimitResponse(
      rateLimit,
      'Too many chat requests. Please try again after the rate-limit window resets.',
    );
    response.headers.set('Cache-Control', 'no-store');
    // A fail-closed limiter that cannot reach Redis answers 503, so the
    // advertised default lane is meaningless for this response: drop it.
    if (rateLimit.backendUnavailable) response.headers.delete('X-Kavora-Default-Live');
    return response;
  }

  const parsed = await readJsonBody(request, bodyLimit);
  if (!parsed.ok) {
    if (parsed.status === 413) return payloadTooLargeResponse();
    return jsonError('Request body must contain valid JSON.', [
      {
        path: '',
        code: 'invalid_json',
        message: 'Request body must contain valid JSON.',
      },
    ]);
  }
  const payload = parsed.value;

  const validation = validateChatRequest(payload, request.headers);
  if (!validation.success) {
    const oversized = validation.errors.find((issue) => issue.code === 'payload_too_large');
    if (oversized) return payloadTooLargeResponse(oversized.message);
    return jsonError('Request validation failed.', validation.errors);
  }

  const hasPdfAttachment =
    validation.data.attachments?.some((attachment) => attachment.kind === 'pdf') === true;

  if (validation.data.webSearch) {
    // Web searches cost provider quota, so they get their own budget on top of the chat limit.
    const searchLimit = await webSearchRateLimiter.checkAsync(clientKey);
    if (!searchLimit.allowed) {
      const response = rateLimitResponse(
        searchLimit,
        'Too many web searches. Please wait before searching again.',
      );
      response.headers.set('Cache-Control', 'no-store');
      return response;
    }
  }

  headers.set('Content-Type', 'text/event-stream; charset=utf-8');
  // no-transform keeps proxies from re-buffering or rewriting the stream.
  headers.set('Cache-Control', 'no-cache, no-transform');
  headers.set('Connection', 'keep-alive');
  headers.set('X-Accel-Buffering', 'no');
  // Advertise the keyless default lane so clients can show it without a probe.
  headers.set(
    'X-Kavora-Default-Live',
    isDefaultLiveEnabled(request.headers)
      ? (resolveBuiltInLiveModel(request.headers) ?? '1')
      : 'off',
  );

  const hasByok = Boolean(
    validation.data.providerConfig?.apiKey || request.headers.get('x-kavora-api-key')?.trim(),
  );
  const fetchImpl =
    !isServerProvidersEnabled() && !hasByok ? serverProviderBlockingFetch() : undefined;
  // Informational only: the client already rendered a speculative prefix and is
  // filtering it out of this stream itself. Nothing in the SSE contract depends on it,
  // so an absent or malformed value must never change the response.
  const speculationId = readSpeculationId(request.headers);
  if (speculationId) headers.set('X-Kavora-Speculation-Accepted', speculationId);

  const plan = planSpeed({
    messages: validation.data.messages,
    extendedThinking: Boolean(validation.data.extendedThinking),
    modelId: validation.data.modelId,
    webSearch: Boolean(validation.data.webSearch),
    hasAttachments: Boolean(validation.data.attachments?.length),
  });

  // Trace what the composer actually asked for. The client sends its picker id
  // (`pro`) while the engine works with the profile id (`kavora-pro`); recording
  // both is what makes a "Pro + Think longer" report reproducible from logs.
  // Fixed ids, flags, and numbers only: never message content or credentials.
  const requestedModelId = (payload as { modelId?: unknown } | null)?.modelId;
  console.info('[chat] turn', {
    requestedModel: typeof requestedModelId === 'string' ? requestedModelId : null,
    model: validation.data.modelId,
    extendedThinking: Boolean(validation.data.extendedThinking),
    webSearch: Boolean(validation.data.webSearch),
    responseStyle: validation.data.responseStyle ?? null,
    attachments: validation.data.attachments?.length ?? 0,
    tier: plan.tier,
    thinkingLevel: plan.thinkingLevel,
    maxOutputTokens: plan.maxOutputTokens,
    firstTokenBudgetMs: plan.firstTokenMs,
    byok: hasByok,
  });

  // Build the provider transcript exactly once, here. The messages array is
  // user/assistant turns only (no system message), the newest user message
  // appears exactly once, consecutive duplicates collapse, and older turns
  // beyond the window are dropped. The engine forwards this array unchanged.
  const latestUserText = latestUserMessage(validation.data.messages);
  const transcript = dedupeTranscript(validation.data.messages, latestUserText);
  const { systemInstructions: _ignoredSystemInstructions, ...requestWithoutSystem }
    = validation.data;
  void _ignoredSystemInstructions;
  const chatRequest: ValidatedChatRequest = {
    ...requestWithoutSystem,
    messages: transcript,
  };

  // Contextual image answers: for self-generated (keyless default-lane) turns with
  // genuine visual intent, resolve a verified reference photo and prepend it to the
  // streamed answer. The lookup runs concurrently with the model so the first token
  // is not blocked; non-visual, web-search, and BYOK turns are untouched (provider
  // behavior preserved, no extra latency on the user's key). The lane is gated by
  // KAVORA_VISUALS and is a no-op inside the unit-test runtime.
  const visualIntent = latestUserText ? detectVisualIntent(latestUserText) : null;
  const visualEnabled =
    isVisualEnhancementEnabled() &&
    !validation.data.webSearch &&
    !hasByok &&
    isDefaultLiveEnabled(request.headers) &&
    visualIntent !== null;

  // Plugin discovery/execution starts after the response stream is returned so
  // the existing immediate SSE ready frame stays immediate. Keep-alives continue
  // while authenticated plugin context is gathered.
  const workAbortController = new AbortController();
  const workSignal = AbortSignal.any([request.signal, workAbortController.signal]);
  // A non-empty bearer token is required: an empty `Bearer ` must not start
  // plugin discovery, and a guest turn stays on the original eager path.
  const pluginMayRun = Boolean(latestUserText && hasBearerAuthorization(request));
  /**
   * Intermediate plugin states, queued until the SSE writer is live and then
   * forwarded as `tool_start` / `tool_result` frames. Plugin context is
   * gathered before the model is asked, so without this the UI has nothing to
   * show for the whole pre-execution pass.
   */
  const pendingToolFrames: string[] = [];
  let flushToolFramesNow: (() => void) | undefined;
  const queueToolFrame = (frame: unknown) => {
    const encoded = `data: ${JSON.stringify(frame)}\n\n`;
    if (pendingToolFrames.push(encoded) > 32) {
      // Bounded: a runaway executor must not grow the pre-stream buffer.
      pendingToolFrames.splice(0, pendingToolFrames.length - 32);
    }
  };
  const contextToolStartedAt = new Map<string, number>();
  const streamToolActivity = (activity: ChatPluginToolActivity) => {
    if (activity.phase === 'start') {
      contextToolStartedAt.set(activity.name, Date.now());
      queueToolFrame({
        type: 'tool_start',
        name: activity.name,
        provider: activity.provider,
        label: activity.label,
      });
      flushToolFramesNow?.();
      return;
    }
    const startedAt = contextToolStartedAt.get(activity.name);
    contextToolStartedAt.delete(activity.name);
    queueToolFrame({
      type: 'tool_result',
      name: activity.name,
      provider: activity.provider,
      state: activity.state,
      durationMs: startedAt === undefined ? 0 : Math.max(0, Date.now() - startedAt),
    });
    flushToolFramesNow?.();
  };
  let streamReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let keepAliveTimer: ReturnType<typeof setInterval>;
  let budgetTimer: ReturnType<typeof setTimeout> | undefined;
  let pdfReadTimer: ReturnType<typeof setTimeout> | undefined;
  let pdfReadTimedOut = false;
  let cancelled = false;
  const clearPdfReadTimer = () => {
    if (pdfReadTimer !== undefined) clearTimeout(pdfReadTimer);
    pdfReadTimer = undefined;
  };
  const armPdfReadTimer = () => {
    if (!hasPdfAttachment || pdfReadTimer !== undefined || pdfReadTimedOut) return;
    pdfReadTimer = scheduleRouteBudget(() => {
      pdfReadTimedOut = true;
      workAbortController.abort(new DOMException(PDF_READ_TIMEOUT_MESSAGE, 'TimeoutError'));
    }, CHAT_PDF_READ_TIMEOUT_MS);
  };
  const immediateStream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      // Open the connection in this same tick. `: ok` is an SSE comment: it is
      // sent before any plugin discovery, visual lookup, or provider call so the
      // browser sees headers and a live stream immediately (well under 100ms).
      controller.enqueue(encoder.encode(': ok\n\n'));
      const pluginContextPromise = pluginMayRun
        ? runChatPluginContext(request, latestUserText, workSignal, {
            onToolActivity: streamToolActivity,
          }).catch(() => null)
        : Promise.resolve(null);
      // Ordinary guest/BYOK chats retain eager upstream start right after the
      // initial SSE flush. Only authenticated plugin turns defer model creation
      // until their context is ready.
      if (!pluginMayRun) armPdfReadTimer();
      const eagerStream = pluginMayRun
        ? null
        : createChatStream(chatRequest, {
            signal: workSignal,
            headers: request.headers,
            fetchImpl,
            allowServerProviders: isServerProvidersEnabled(),
          });
      const visualPromise: Promise<ResolvedVisual | null> = visualEnabled
        ? prepareVisualContext(latestUserText, {
            signal: workSignal,
            fetchImpl,
          }).then((context) => context?.visual ?? null)
        : Promise.resolve(null);
      // The platform ceiling is applied here, below the platform's own kill
      // switch, so an over-budget deep turn ends with a typed frame instead of
      // a connection the browser reports as unreachable.
      let budgetExceeded = false;
      budgetTimer = scheduleRouteBudget(() => {
        budgetExceeded = true;
        workAbortController.abort(new DOMException('Chat turn budget exceeded.', 'TimeoutError'));
      }, CHAT_ROUTE_BUDGET_MS);
      // Racing every upstream read against the abort signal keeps the budget
      // honest even when an upstream never answers and ignores cancellation.
      let releaseBudgetRace: (() => void) | undefined;
      const abortedRead = new Promise<never>((_resolve, reject) => {
        if (workSignal.aborted) {
          reject(workSignal.reason);
          return;
        }
        const onAbort = () =>
          reject(workSignal.reason ?? new DOMException('Aborted', 'AbortError'));
        workSignal.addEventListener('abort', onAbort, { once: true });
        releaseBudgetRace = () => workSignal.removeEventListener('abort', onAbort);
      });
      // The race is only awaited inside the producer loop; an early abort must
      // not surface as an unhandled rejection.
      void abortedRead.catch(() => undefined);
      /** Push every queued intermediate tool frame, in order, exactly once. */
      const flushToolFrames = () => {
        if (cancelled || pendingToolFrames.length === 0) return;
        const frames = pendingToolFrames.splice(0, pendingToolFrames.length);
        for (const frame of frames) {
          try {
            controller.enqueue(encoder.encode(frame));
          } catch {
            cancelled = true;
            return;
          }
        }
      };
      // Publish activity from plugin discovery/execution in the same event-loop
      // turn it is reported, rather than waiting for the keep-alive interval.
      flushToolFramesNow = flushToolFrames;
      // A mocked or cached context provider may report progress synchronously
      // from `start()` before this writer callback is assigned; drain that
      // small initial queue now, too.
      flushToolFrames();
      // Context frames are queued while discovery runs, so they must not wait
      // for the first model token: flush on a fast tick. A heartbeat comment
      // every KEEP_ALIVE_HEARTBEAT_TICKS keeps Vercel and other proxies from
      // buffering (or timing out) a connection that is only thinking.
      let ticks = 0;
      keepAliveTimer = setInterval(() => {
        try {
          flushToolFrames();
          ticks += 1;
          if (ticks % KEEP_ALIVE_HEARTBEAT_TICKS === 0) controller.enqueue(encoder.encode(': ping\n\n'));
        } catch {
          clearInterval(keepAliveTimer);
        }
      }, KEEP_ALIVE_TICK_MS);
      const turnStartedAt = Date.now();
      void (async () => {
        try {
          const pluginContext = pluginMayRun ? await pluginContextPromise : null;
          if (cancelled || workSignal.aborted) return;
          const pluginTools = pluginContext?.tools ?? [];
          // The pre-execution pass is done: publish its start/result frames
          // before the model request begins.
          flushToolFrames();
          // Credential-free trace for every turn: is the caller verified, how
          // many connections were found, and are tools going to the model?
          console.info('[chat] plugin context', {
            attempted: pluginMayRun,
            authenticated: pluginContext?.authenticated ?? false,
            connections: pluginContext?.connectionCount ?? 0,
            tools: pluginTools.length,
            sentToModel: pluginTools.length > 0,
          });
          // Findings are appended only when the pre-execution pass produced any.
          // They ride on the newest user turn as delimited untrusted evidence —
          // never a system message — so the transcript stays user/assistant only.
          const modelRequest: ValidatedChatRequest = pluginContext?.promptBlock
            ? { ...chatRequest, messages: withPluginContext(chatRequest.messages, pluginContext.promptBlock) }
            : chatRequest;
          if (!eagerStream) armPdfReadTimer();
          const stream =
            eagerStream ??
            createChatStream(modelRequest, {
              signal: workSignal,
              headers: request.headers,
              fetchImpl,
              allowServerProviders: isServerProvidersEnabled(),
              // Read-only plugin tools reach the model as real function
              // definitions; a model call is executed only through the
              // owner-verified runtime, which re-validates it before running.
              ...(pluginTools.length > 0
                ? {
                    pluginTools,
                    executePluginTool: (
                      call: { name: string; arguments: string },
                      onProgress?: (activity: PluginToolActivity) => void,
                    ) =>
                      runChatPluginToolCall(request, call, workSignal, {
                        onProgress,
                      }),
                  }
                : {}),
            });
          const sourceStream = visualEnabled
            ? withGuaranteedVisualStream(stream, visualPromise)
            : stream;
          const reader = sourceStream.getReader();
          streamReader = reader;
          const writer = new SseWriter(controller, encoder, () => cancelled);
          let sawTerminal = false;
          let sawReasoning = false;
          let announcedReasoning = false;
          while (true) {
            // Any tool frame produced while the model stream was being read is
            // published first, so a `tool_start` never arrives after its text.
            flushToolFrames();
            const { done, value } = await Promise.race([reader.read(), abortedRead]);
            if (done) {
              // The engine may observe the abort and close cleanly before the
              // abort race rejects. Preserve the typed PDF timeout either way.
              if (pdfReadTimedOut) {
                throw new DOMException(PDF_READ_TIMEOUT_MESSAGE, 'TimeoutError');
              }
              break;
            }
            if (cancelled) continue;
            for (const event of readEngineFrames(value)) {
              if (event.type === 'delta' || event.type === 'text_delta') {
                if (typeof event.content !== 'string' || !event.content) continue;
                clearPdfReadTimer();
                writer.answer(event.content);
                continue;
              }
              if (event.type === 'thought_delta') {
                if (typeof event.content !== 'string' || !event.content) continue;
                sawReasoning = true;
                // The first real reasoning token lights the client's thinking
                // box; a model that never reasons never sends this frame.
                if (!announcedReasoning) {
                  announcedReasoning = true;
                  writer.reasoningStart();
                }
                writer.reasoning(event.content);
                continue;
              }
              if (event.type === 'thought_end') {
                if (sawReasoning) writer.reasoningEnd();
                continue;
              }
              if (event.type === 'done') {
                sawTerminal = true;
                continue;
              }
              if (event.type === 'error') {
                sawTerminal = true;
                writer.error(
                  typeof event.message === 'string' ? event.message : STREAM_INTERRUPTED_MESSAGE,
                  typeof event.code === 'string' ? event.code : undefined,
                );
                continue;
              }
              // Progress, tools, search and meta keep their structured frames.
              writer.raw(event);
            }
            if (writer.failed) break;
          }
          // The stream can end with a tool round that produced no text: settle
          // its frames before closing so the client never leaves a spinner up.
          flushToolFrames();
          if (!cancelled && !writer.failed) {
            if (sawReasoning) writer.reasoningEnd();
            // A turn that produced no answer is reported as an error rather than
            // closed silently, so the client can show a retry instead of an
            // empty, finished-looking message.
            if (!sawTerminal && !writer.wroteAnswer) writer.error(STREAM_INTERRUPTED_MESSAGE);
            writer.finish();
            writer.done();
          }
          if (!cancelled && !writer.failed) controller.close();
        } catch {
          // Upstream failed mid-turn. Close the upstream reader so the provider
          // connection is released, then send one typed error frame and a clean
          // close. Erroring the controller instead would surface as a transport
          // failure that the client may never report, leaving the turn hanging.
          const code = pdfReadTimedOut
            ? CHAT_PDF_TIMEOUT_CODE
            : budgetExceeded
              ? CHAT_MODEL_TIMEOUT_CODE
              : 'stream_error';
          const message = pdfReadTimedOut
            ? PDF_READ_TIMEOUT_MESSAGE
            : budgetExceeded
              ? MODEL_TIMEOUT_MESSAGE
              : STREAM_INTERRUPTED_MESSAGE;
          // Fixed fields only: which turn ran out of time is diagnosable, the
          // upstream's own text (which may echo the prompt) is not logged.
          console.warn('[chat] upstream stream interrupted', {
            code,
            model: validation.data.modelId,
            extendedThinking: Boolean(validation.data.extendedThinking),
            tier: plan.tier,
            elapsedMs: Date.now() - turnStartedAt,
          });
          try {
            void streamReader?.cancel().catch(() => undefined);
          } catch {
            // Already released or closed.
          }
          if (!cancelled) {
            try {
              flushToolFrames();
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    type: 'error',
                    message,
                    code,
                  })}\n\n`,
                ),
              );
              controller.close();
            } catch {
              cancelled = true;
            }
          }
        } finally {
          if (budgetTimer !== undefined) clearTimeout(budgetTimer);
          clearPdfReadTimer();
          releaseBudgetRace?.();
          clearInterval(keepAliveTimer);
          try {
            streamReader?.releaseLock();
          } catch {
            // Already released by a concurrent cancel.
          }
        }
      })();
    },
    cancel(reason) {
      cancelled = true;
      if (budgetTimer !== undefined) clearTimeout(budgetTimer);
      clearPdfReadTimer();
      clearInterval(keepAliveTimer);
      workAbortController.abort(reason);
      // A client that disconnects (Stop, navigation, a dropped tab) can cancel a
      // stream whose upstream reader has already closed. `cancel()` then throws
      // synchronously instead of rejecting, so an uncaught call would surface as
      // an unhandled rejection on the server for a perfectly normal disconnect.
      if (streamReader) {
        try {
          void streamReader.cancel(reason).catch(() => undefined);
        } catch {
          // Reader already closed or released with the stream.
        }
      }
    },
  });

  return new Response(immediateStream, { status: 200, headers });
}

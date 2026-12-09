import {
  executeServerTool,
  listServerTools,
  SERVER_TOOL_NAMES,
} from '@/server/tools/tool-registry';
import { crossOriginRejectionResponse, isSameOriginRequest } from '@/lib/same-origin';
import {
  contentLengthExceeds,
  createRateLimiter,
  getClientKey,
  isServerProvidersEnabled,
  payloadTooLargeResponse,
  rateLimitResponse,
  rateLimitPolicy,
  readJsonBody,
  withRateLimitHeaders,
  type RateLimiter,
  type RateLimitResult,
} from '@/lib/ai/rate-limit';
import {
  buildCallbackRedirectLocation,
  buildClearOAuthBindingSetCookie,
  buildOAuthBindingSetCookie,
  disconnectConnectionSchema,
  getOptionalVerifiedPluginUser,
  getPluginConnectionService,
  patConnectionSchema,
  PluginConnectionError,
  pluginConnectionsReadLimiter,
  pluginConnectionsWriteLimiter,
  providerIdSchema,
  refreshConnectionSchema,
  requireVerifiedPluginUser,
  resetPluginConnectionGuards,
  startConnectionSchema,
  statusConnectionSchema,
  toPluginErrorResponse,
  type PluginValidationDetail,
} from '@/server/plugins/connections';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const TOOLS_MAX_BODY_BYTES = 128_000;
export const VOICE_TRANSCRIBE_MAX_BYTES = 12 * 1024 * 1024;
const GROQ_WHISPER_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
const GROQ_WHISPER_MODEL = 'whisper-large-v3-turbo';
const GROQ_WHISPER_TIMEOUT_MS = 20_000;

const ALLOWED_AUDIO_MIMES = new Set([
  'audio/wav',
  'audio/wave',
  'audio/x-wav',
  'audio/webm',
  'audio/ogg',
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/x-m4a',
  'audio/flac',
]);

export const toolsRateLimiter = createRateLimiter({
  limit: 30,
  windowMs: 60_000,
  prefix: 'tools',
  ...rateLimitPolicy(),
});

export function resetToolsGuards(): void {
  toolsRateLimiter.reset();
  resetPluginConnectionGuards();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/**
 * Log operational failures without logging request bodies, credentials, OAuth
 * codes, cookies, user IDs, or raw upstream/PostgREST error messages.
 */
function logToolsFailure(scope: string, error: unknown): void {
  if (error instanceof PluginConnectionError && error.status < 500) return;

  console.error('[tools] request failed', {
    scope,
    errorName: errorName(error),
    ...(error instanceof PluginConnectionError
      ? {
          code: error.code,
          status: error.status,
          ...(error.provider ? { provider: error.provider } : {}),
        }
      : { code: 'UNEXPECTED', status: 500 }),
  });
}

function listToolsResponse(): Response {
  const tools = listServerTools();
  return Response.json(
    { status: 'ok', count: tools.length, tools },
    { status: 200, headers: { 'Cache-Control': 'no-store' } },
  );
}

async function checkLimiterSafely(
  limiter: RateLimiter,
  key: string,
  fallbackLimit: number,
  scope: string,
): Promise<RateLimitResult> {
  try {
    return await limiter.checkAsync(key);
  } catch (error) {
    // Fail closed, but make the backend failure visible to operators without
    // exposing the caller key or a Redis URL/token in logs.
    console.error('[rate-limit] limiter check failed', {
      scope,
      errorName: errorName(error),
    });
    return {
      allowed: false,
      limit: fallbackLimit,
      remaining: 0,
      resetAt: Date.now() + 60_000,
      retryAfterMs: 60_000,
      backendUnavailable: true,
    };
  }
}

function prefersJsonCallbackResponse(request: Request): boolean {
  const accept = (request.headers.get('accept') ?? '').toLowerCase();
  return accept.includes('application/json') && !accept.includes('text/html');
}

function mapZodIssues(
  issues: ReadonlyArray<{ path: PropertyKey[]; code: string; message: string }>,
): PluginValidationDetail[] {
  return issues.map((issue) => ({
    path: issue.path.map((segment) => String(segment)).join('.'),
    code: issue.code,
    message: issue.message,
  }));
}

async function handlePluginListGet(request: Request, url: URL): Promise<Response> {
  const action = 'plugin.connections.list';
  try {
    const user = await requireVerifiedPluginUser(request);
    const ownerLimit = await checkLimiterSafely(
      pluginConnectionsReadLimiter,
      user.id,
      60,
      'plugin.connections.list',
    );
    if (!ownerLimit.allowed) {
      const response = rateLimitResponse(
        ownerLimit,
        'Too many plugin connection requests for this account. Please try again later.',
      );
      response.headers.set('Cache-Control', 'no-store');
      return response;
    }

    const rawProvider = url.searchParams.get('provider');
    let providerFilter: ReturnType<typeof providerIdSchema.parse> | undefined;
    if (rawProvider !== null && rawProvider.trim() !== '') {
      const parsed = providerIdSchema.safeParse(rawProvider.trim());
      if (!parsed.success) {
        throw new PluginConnectionError('VALIDATION_ERROR', 'Unsupported provider filter.', {
          status: 400,
          details: mapZodIssues(parsed.error.issues),
        });
      }
      providerFilter = parsed.data;
    }

    const result = await getPluginConnectionService().listConnections(user.id, {
      provider: providerFilter,
      signal: request.signal,
    });
    const headers = new Headers({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    withRateLimitHeaders(headers, ownerLimit);
    return Response.json(result, { status: 200, headers });
  } catch (error) {
    logToolsFailure(action, error);
    return toPluginErrorResponse(action, error);
  }
}

async function handlePluginOAuthCallbackGet(request: Request): Promise<Response> {
  const action = 'plugin.connection.callback';
  const wantsJson = prefersJsonCallbackResponse(request);
  const baseHeaders = new Headers({
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Set-Cookie': buildClearOAuthBindingSetCookie(),
  });

  try {
    // Top-level OAuth browser redirects carry the HttpOnly SameSite=Lax binding
    // cookie rather than an Authorization header. If a Bearer header is ALSO
    // present, verify it and require an exact owner match with stored state.
    const optionalUser = await getOptionalVerifiedPluginUser(request);
    const outcome = await getPluginConnectionService().handleCallback(request, {
      authenticatedUserId: optionalUser?.id ?? null,
      signal: request.signal,
    });

    if (wantsJson) {
      return Response.json(
        {
          ok: true,
          action,
          outcome: 'connected',
          provider: outcome.provider,
          returnTo: outcome.returnTo,
          connection: outcome.connection,
        },
        { status: 200, headers: baseHeaders },
      );
    }

    const location = buildCallbackRedirectLocation(outcome.returnTo, {
      status: 'connected',
      provider: outcome.provider,
      connectionId: outcome.connection.id,
    });
    baseHeaders.set('Location', location);
    return new Response(null, { status: 302, headers: baseHeaders });
  } catch (error) {
    logToolsFailure(action, error);
    if (wantsJson) {
      return toPluginErrorResponse(action, error, baseHeaders);
    }
    const pluginErr = error instanceof PluginConnectionError ? error : null;
    const location = buildCallbackRedirectLocation(pluginErr?.returnTo ?? '/', {
      status: 'error',
      error: pluginErr?.code ?? 'INTERNAL_ERROR',
      provider: pluginErr?.provider,
    });
    baseHeaders.set('Location', location);
    return new Response(null, { status: 302, headers: baseHeaders });
  }
}

async function executeGet(request: Request): Promise<Response> {
  const rateLimit = await checkLimiterSafely(
    toolsRateLimiter,
    getClientKey(request),
    30,
    'tools.get',
  );
  if (!rateLimit.allowed) {
    const response = rateLimitResponse(
      rateLimit,
      'Too many tool requests. Please try again later.',
    );
    response.headers.set('Cache-Control', 'no-store');
    return response;
  }

  let url: URL;
  try {
    url = new URL(request.url);
  } catch (error) {
    logToolsFailure('tools.get.url', error);
    return Response.json(
      { ok: false, error: { code: 'INVALID_REQUEST', message: 'Request URL is invalid.' } },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const action = url.searchParams.get('action');
  if (action === 'plugin.connections.list') {
    return handlePluginListGet(request, url);
  }
  if (action === 'plugin.connection.callback') {
    return handlePluginOAuthCallbackGet(request);
  }
  if (action !== null) {
    return toPluginErrorResponse(
      action,
      new PluginConnectionError('INVALID_ACTION', 'Unknown GET action parameter.', {
        status: 400,
      }),
    );
  }

  // Support query-param-free registered OAuth callback URLs (`<origin>/api/tools`)
  // strictly when the provider returned `state` plus `code` or `error`; exact
  // `redirect_uri` verification still rejects mismatched registrations.
  const hasState = url.searchParams.has('state');
  const hasCallbackSignal = url.searchParams.has('code') || url.searchParams.has('error');
  if (hasState && hasCallbackSignal) {
    return handlePluginOAuthCallbackGet(request);
  }

  return listToolsResponse();
}

// Preserve the legacy no-argument synchronous call used by internal consumers;
// real HTTP requests always take the distributed-aware async IP limiter path.
export function GET(): Response;
export function GET(request: Request): Promise<Response>;
export function GET(request?: Request): Response | Promise<Response> {
  if (!request) return listToolsResponse();
  return executeGet(request).catch((error) => {
    logToolsFailure('tools.get.unhandled', error);
    return Response.json(
      { ok: false, error: { code: 'EXECUTION_ERROR', message: 'Tool request failed.' } },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  });
}

async function executePluginPostAction(
  request: Request,
  payload: Record<string, unknown>,
): Promise<Response> {
  const rawAction = payload.action;
  if (typeof rawAction !== 'string' || !rawAction.trim()) {
    return toPluginErrorResponse(
      'unknown',
      new PluginConnectionError('INVALID_ACTION', 'Action must be a non-empty string.', {
        status: 400,
      }),
    );
  }
  const action = rawAction.trim();

  if (
    action !== 'plugin.connection.start' &&
    action !== 'plugin.connection.pat' &&
    action !== 'plugin.connection.disconnect' &&
    action !== 'plugin.connection.status' &&
    action !== 'plugin.connection.refresh'
  ) {
    return toPluginErrorResponse(
      action,
      new PluginConnectionError('INVALID_ACTION', 'Unsupported plugin connection action.', {
        status: 400,
      }),
    );
  }

  try {
    const user = await requireVerifiedPluginUser(request);
    const ownerLimit = await checkLimiterSafely(pluginConnectionsWriteLimiter, user.id, 20, action);
    if (!ownerLimit.allowed) {
      const response = rateLimitResponse(
        ownerLimit,
        'Too many plugin connection requests for this account. Please try again later.',
      );
      response.headers.set('Cache-Control', 'no-store');
      return response;
    }

    const headers = new Headers({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    withRateLimitHeaders(headers, ownerLimit);
    const service = getPluginConnectionService();

    if (action === 'plugin.connection.start') {
      const parsed = startConnectionSchema.safeParse(payload);
      if (!parsed.success) {
        throw new PluginConnectionError('VALIDATION_ERROR', 'Invalid connection start payload.', {
          status: 400,
          details: mapZodIssues(parsed.error.issues),
        });
      }
      const started = await service.startConnection(user.id, parsed.data, request, {
        signal: request.signal,
      });
      headers.append('Set-Cookie', buildOAuthBindingSetCookie(started.browserBindingToken));
      return Response.json(started.payload, { status: 200, headers });
    }

    if (action === 'plugin.connection.pat') {
      // Personal access tokens are accepted only in a same-origin POST body:
      // never a query parameter, never logged, never echoed back.
      const parsed = patConnectionSchema.safeParse(payload);
      if (!parsed.success) {
        throw new PluginConnectionError('VALIDATION_ERROR', 'Invalid access token payload.', {
          status: 400,
          details: mapZodIssues(parsed.error.issues),
        });
      }
      const result = await service.connectWithAccessToken(
        user.id,
        { provider: parsed.data.provider, accessToken: parsed.data.accessToken },
        { signal: request.signal },
      );
      return Response.json(result, { status: 200, headers });
    }

    if (action === 'plugin.connection.disconnect') {
      const parsed = disconnectConnectionSchema.safeParse(payload);
      if (!parsed.success) {
        throw new PluginConnectionError('VALIDATION_ERROR', 'Invalid disconnect payload.', {
          status: 400,
          details: mapZodIssues(parsed.error.issues),
        });
      }
      const result = await service.disconnectConnection(user.id, parsed.data, {
        signal: request.signal,
      });
      return Response.json(result, { status: 200, headers });
    }

    if (action === 'plugin.connection.status') {
      const parsed = statusConnectionSchema.safeParse(payload);
      if (!parsed.success) {
        throw new PluginConnectionError('VALIDATION_ERROR', 'Invalid status payload.', {
          status: 400,
          details: mapZodIssues(parsed.error.issues),
        });
      }
      const result = await service.getConnectionStatus(user.id, parsed.data, {
        signal: request.signal,
      });
      return Response.json(result, { status: 200, headers });
    }

    const parsed = refreshConnectionSchema.safeParse(payload);
    if (!parsed.success) {
      throw new PluginConnectionError('VALIDATION_ERROR', 'Invalid refresh payload.', {
        status: 400,
        details: mapZodIssues(parsed.error.issues),
      });
    }
    const result = await service.refreshConnection(user.id, parsed.data, {
      signal: request.signal,
    });
    return Response.json(result, { status: 200, headers });
  } catch (error) {
    logToolsFailure(action, error);
    return toPluginErrorResponse(action, error);
  }
}

function normalizeWhisperLanguage(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'auto') return null;
  // Groq Whisper expects ISO-639-1 two-letter language codes (e.g. `en` from `en-US`).
  const base = trimmed.split(/[-_]/)[0]?.toLowerCase() ?? '';
  return /^[a-z]{2,3}$/.test(base) ? base : null;
}

function normalizeAudioMime(rawMime: string): string | null {
  const base = rawMime.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!base) return 'audio/wav';
  return ALLOWED_AUDIO_MIMES.has(base) ? base : null;
}

function audioExtensionForMime(mime: string): string {
  if (mime.includes('webm')) return 'webm';
  if (mime.includes('ogg')) return 'ogg';
  if (mime.includes('mpeg') || mime.includes('mp3')) return 'mp3';
  if (mime.includes('mp4') || mime.includes('m4a')) return 'm4a';
  if (mime.includes('flac')) return 'flac';
  return 'wav';
}

async function handleMultipartVoiceTranscribe(
  request: Request,
  rateLimit: RateLimitResult,
): Promise<Response> {
  const startedAt = Date.now();
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  withRateLimitHeaders(headers, rateLimit);

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return Response.json(
      {
        ok: false,
        error: {
          code: 'INVALID_MULTIPART',
          message: 'Request body must be valid multipart/form-data.',
        },
      },
      { status: 400, headers },
    );
  }

  const rawAction = formData.get('action');
  const action = typeof rawAction === 'string' && rawAction.trim() ? rawAction.trim() : 'voice.transcribe';
  if (action !== 'voice.transcribe') {
    return Response.json(
      {
        ok: false,
        error: {
          code: 'INVALID_ACTION',
          message: 'Unsupported multipart tool action.',
        },
      },
      { status: 400, headers },
    );
  }

  const audioEntry = formData.get('audio') ?? formData.get('file');
  if (!(audioEntry instanceof Blob)) {
    return Response.json(
      {
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Audio payload (`audio` file) is required.',
        },
      },
      { status: 400, headers },
    );
  }

  if (audioEntry.size === 0) {
    return Response.json(
      {
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Audio payload must not be empty.',
        },
      },
      { status: 400, headers },
    );
  }

  if (audioEntry.size > VOICE_TRANSCRIBE_MAX_BYTES) {
    return payloadTooLargeResponse('Audio clip exceeds the 12 MB transcription limit.');
  }

  const normalizedMime = normalizeAudioMime(audioEntry.type);
  if (!normalizedMime) {
    return Response.json(
      {
        ok: false,
        error: {
          code: 'UNSUPPORTED_MEDIA_TYPE',
          message: 'Unsupported audio format for voice transcription.',
        },
      },
      { status: 400, headers },
    );
  }

  const groqKey = process.env.GROQ_API_KEY?.trim();
  if (!isServerProvidersEnabled() || !groqKey) {
    return Response.json(
      {
        ok: false,
        error: {
          code: 'TRANSCRIPTION_UNAVAILABLE',
          message: 'Server voice transcription is currently unavailable.',
        },
      },
      { status: 503, headers },
    );
  }

  const upstreamForm = new FormData();
  const ext = audioExtensionForMime(normalizedMime);
  const uploadBlob =
    audioEntry.type === normalizedMime
      ? audioEntry
      : new Blob([await audioEntry.arrayBuffer()], { type: normalizedMime });
  upstreamForm.set('file', uploadBlob, `speech.${ext}`);
  upstreamForm.set('model', GROQ_WHISPER_MODEL);
  upstreamForm.set('response_format', 'json');
  upstreamForm.set('temperature', '0');

  const languageField = formData.get('language');
  const language = normalizeWhisperLanguage(typeof languageField === 'string' ? languageField : null);
  if (language) upstreamForm.set('language', language);

  const promptField = formData.get('prompt');
  if (typeof promptField === 'string' && promptField.trim()) {
    upstreamForm.set('prompt', promptField.trim().slice(0, 500));
  }

  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(new DOMException('Groq Whisper timed out', 'TimeoutError')),
    GROQ_WHISPER_TIMEOUT_MS,
  );
  const onRequestAbort = () => controller.abort(request.signal.reason);
  request.signal.addEventListener('abort', onRequestAbort, { once: true });

  try {
    const upstreamRes = await fetch(GROQ_WHISPER_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${groqKey}`,
      },
      body: upstreamForm,
      signal: controller.signal,
    });

    if (!upstreamRes.ok) {
      // Never include raw upstream body or credentials in logs or client payloads.
      console.error('[tools] voice.transcribe upstream failed', {
        status: upstreamRes.status,
      });
      const mappedStatus =
        upstreamRes.status === 429 ? 429 : upstreamRes.status >= 500 ? 502 : 502;
      return Response.json(
        {
          ok: false,
          error: {
            code: upstreamRes.status === 429 ? 'RATE_LIMITED' : 'UPSTREAM_ERROR',
            message:
              upstreamRes.status === 429
                ? 'Voice transcription is busy. Please try again in a moment.'
                : 'Voice transcription service failed.',
          },
        },
        { status: mappedStatus, headers },
      );
    }

    const data = (await upstreamRes.json()) as unknown;
    const text =
      isRecord(data) && typeof data.text === 'string' ? data.text.trim() : '';

    return Response.json(
      {
        ok: true,
        action: 'voice.transcribe',
        text,
        model: GROQ_WHISPER_MODEL,
        durationMs: Math.max(0, Date.now() - startedAt),
      },
      { status: 200, headers },
    );
  } catch (error) {
    console.error('[tools] voice.transcribe error', {
      errorName: errorName(error),
    });
    return Response.json(
      {
        ok: false,
        error: {
          code: 'UPSTREAM_ERROR',
          message: 'Voice transcription failed.',
        },
      },
      { status: 502, headers },
    );
  } finally {
    clearTimeout(timeout);
    request.signal.removeEventListener('abort', onRequestAbort);
  }
}

async function executePost(request: Request): Promise<Response> {
  // Refuse cross-site POSTs before any server tool or OAuth handler runs.
  if (!isSameOriginRequest(request)) return crossOriginRejectionResponse();

  const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
  const isMultipart = contentType.startsWith('multipart/form-data');

  if (contentLengthExceeds(request, isMultipart ? VOICE_TRANSCRIBE_MAX_BYTES : TOOLS_MAX_BODY_BYTES)) {
    return payloadTooLargeResponse();
  }

  const rateLimit = await checkLimiterSafely(
    toolsRateLimiter,
    getClientKey(request),
    30,
    'tools.post',
  );
  if (!rateLimit.allowed) {
    const response = rateLimitResponse(
      rateLimit,
      'Too many tool requests. Please try again later.',
    );
    response.headers.set('Cache-Control', 'no-store');
    return response;
  }

  if (isMultipart) {
    return handleMultipartVoiceTranscribe(request, rateLimit);
  }

  const parsed = await readJsonBody(request, TOOLS_MAX_BODY_BYTES);
  if (!parsed.ok) {
    if (parsed.status === 413) return payloadTooLargeResponse();
    return Response.json(
      {
        ok: false,
        error: {
          code: 'INVALID_JSON',
          message: 'Request body must contain valid JSON.',
        },
      },
      {
        status: 400,
        headers: { 'Cache-Control': 'no-store' },
      },
    );
  }
  const payload = parsed.value;

  if (!isRecord(payload)) {
    return Response.json(
      {
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request body must be a JSON object with `tool` and `input` fields.',
          details: [
            {
              path: '',
              code: 'invalid_type',
              message: `Expected { tool: ${SERVER_TOOL_NAMES.join(' | ')}, input: {...} }.`,
            },
          ],
        },
      },
      {
        status: 400,
        headers: { 'Cache-Control': 'no-store' },
      },
    );
  }

  // Discriminated plugin connection action path (when `action` key is present).
  if ('action' in payload) {
    return executePluginPostAction(request, payload);
  }

  // Legacy POST tool execution path preserved verbatim.
  const toolName = payload.tool ?? payload.name;
  const rawInput = payload.input ?? payload.args ?? payload.arguments;

  const result = await executeServerTool(toolName, rawInput, {
    signal: request.signal,
    // The server-provider switch also disables server-initiated live tool
    // network access; deterministic tools remain available in either mode.
    allowNetwork: isServerProvidersEnabled(),
  });

  if (!result.ok) {
    const status = result.error.code === 'EXECUTION_ERROR' ? 500 : 400;
    const safeResult =
      result.error.code === 'EXECUTION_ERROR'
        ? {
            ...result,
            error: { ...result.error, message: 'Tool execution failed.', details: undefined },
          }
        : result;
    return Response.json(safeResult, {
      status,
      headers: { 'Cache-Control': 'no-store' },
    });
  }

  return Response.json(result, {
    status: 200,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export async function POST(request: Request): Promise<Response> {
  try {
    const response = await executePost(request);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } catch (error) {
    logToolsFailure('tools.post.unhandled', error);
    return Response.json(
      { ok: false, error: { code: 'EXECUTION_ERROR', message: 'Tool execution failed.' } },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}

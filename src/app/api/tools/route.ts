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
} from '@/lib/ai/rate-limit';

export const dynamic = 'force-dynamic';

export const TOOLS_MAX_BODY_BYTES = 128_000;
export const toolsRateLimiter = createRateLimiter({
  limit: 30,
  windowMs: 60_000,
  prefix: 'tools',
  ...rateLimitPolicy(),
});

export function resetToolsGuards(): void {
  toolsRateLimiter.reset();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function listToolsResponse(): Response {
  const tools = listServerTools();
  return Response.json(
    { status: 'ok', count: tools.length, tools },
    { status: 200, headers: { 'Cache-Control': 'no-store' } },
  );
}

// Preserve the legacy no-argument synchronous call used by internal consumers;
// real HTTP requests always take the distributed-aware async IP limiter path.
export function GET(): Response;
export function GET(request: Request): Promise<Response>;
export function GET(request?: Request): Response | Promise<Response> {
  if (!request) return listToolsResponse();

  return toolsRateLimiter.checkAsync(getClientKey(request)).then((rateLimit) => {
    if (!rateLimit.allowed) {
      const response = rateLimitResponse(rateLimit, 'Too many tool requests. Please try again later.');
      response.headers.set('Cache-Control', 'no-store');
      return response;
    }
    return listToolsResponse();
  });
}

async function executePost(request: Request): Promise<Response> {
  // Refuse cross-site POSTs before any server tool spends provider quota.
  if (!isSameOriginRequest(request)) return crossOriginRejectionResponse();
  if (contentLengthExceeds(request, TOOLS_MAX_BODY_BYTES)) {
    return payloadTooLargeResponse();
  }

  const rateLimit = await toolsRateLimiter.checkAsync(getClientKey(request));
  if (!rateLimit.allowed) {
    const response = rateLimitResponse(rateLimit, 'Too many tool requests. Please try again later.');
    response.headers.set('Cache-Control', 'no-store');
    return response;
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
    const safeResult = result.error.code === 'EXECUTION_ERROR'
      ? { ...result, error: { ...result.error, message: 'Tool execution failed.', details: undefined } }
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
  } catch {
    return Response.json(
      { ok: false, error: { code: 'EXECUTION_ERROR', message: 'Tool execution failed.' } },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}

import {
  executeServerTool,
  listServerTools,
  SERVER_TOOL_NAMES,
} from '@/server/tools/tool-registry';
import {
  contentLengthExceeds,
  createRateLimiter,
  getClientKey,
  payloadTooLargeResponse,
  rateLimitResponse,
  readJsonBody,
} from '@/lib/ai/rate-limit';

export const dynamic = 'force-dynamic';

export const TOOLS_MAX_BODY_BYTES = 128_000;
export const toolsRateLimiter = createRateLimiter({
  limit: 30,
  windowMs: 60_000,
  prefix: 'tools',
});

export function resetToolsGuards(): void {
  toolsRateLimiter.reset();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function GET(request?: Request): Response {
  // Synchronous signature is kept for backward compatibility; the sync
  // (in-memory) check is used here. POST uses the Upstash-aware async path.
  if (request) {
    const rateLimit = toolsRateLimiter.check(getClientKey(request));
    if (!rateLimit.allowed) {
      return rateLimitResponse(rateLimit, 'Too many tool requests. Please try again later.');
    }
  }
  const tools = listServerTools();
  return Response.json(
    {
      status: 'ok',
      count: tools.length,
      tools,
    },
    {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    },
  );
}

export async function POST(request: Request): Promise<Response> {
  if (contentLengthExceeds(request, TOOLS_MAX_BODY_BYTES)) {
    return payloadTooLargeResponse();
  }

  const rateLimit = await toolsRateLimiter.checkAsync(getClientKey(request));
  if (!rateLimit.allowed) {
    return rateLimitResponse(rateLimit, 'Too many tool requests. Please try again later.');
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
  });

  if (!result.ok) {
    const status = result.error.code === 'EXECUTION_ERROR' ? 500 : 400;
    return Response.json(result, {
      status,
      headers: { 'Cache-Control': 'no-store' },
    });
  }

  return Response.json(result, {
    status: 200,
    headers: { 'Cache-Control': 'no-store' },
  });
}

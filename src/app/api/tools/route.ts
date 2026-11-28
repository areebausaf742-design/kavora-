import {
  executeServerTool,
  listServerTools,
  SERVER_TOOL_NAMES,
} from '@/server/tools/tool-registry';

export const dynamic = 'force-dynamic';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function GET(): Response {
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
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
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

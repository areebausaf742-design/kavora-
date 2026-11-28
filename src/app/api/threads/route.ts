import {
  NO_STORE_HEADERS,
  getDatabase,
  parseCreateThreadInput,
  parseThreadQuery,
  readRequestJson,
  toErrorResponse,
  validationResponse,
} from '@/server/db/repository';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function queryParams(request: Request): URLSearchParams {
  return new URL(request.url).searchParams;
}

/**
 * GET /api/threads
 *
 * Query: `?q=` full-text search across titles, messages and thoughts,
 * `?group=Pinned|Today|Previous 7 Days`, `?limit=` (1-100), and the opaque
 * `?cursor=` returned as `nextCursor` by the previous page.
 */
export async function GET(request: Request): Promise<Response> {
  const parsed = parseThreadQuery(queryParams(request));
  if (!parsed.ok) {
    return validationResponse('Invalid thread query parameters.', parsed.issues);
  }
  try {
    const page = getDatabase().listThreads(parsed.value);
    return Response.json({ ...page, query: parsed.value }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    return toErrorResponse(error);
  }
}

/**
 * POST /api/threads
 *
 * Creates an empty thread, a thread with an initial message turn, or a
 * branched copy of an existing thread. Returns 201 with the stored rows, or
 * 400 with per-field validation details.
 */
export async function POST(request: Request): Promise<Response> {
  const body = await readRequestJson(request);
  if (!body.ok) return validationResponse('Request body must contain valid JSON.', body.issues);
  const parsed = parseCreateThreadInput(body.value);
  if (!parsed.ok) {
    return validationResponse('Invalid thread payload.', parsed.issues);
  }
  try {
    const result = getDatabase().createThread(parsed.value);
    return Response.json(
      {
        thread: result.thread,
        messages: result.messages,
        artifacts: result.artifacts,
      },
      { status: 201, headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    return toErrorResponse(error);
  }
}

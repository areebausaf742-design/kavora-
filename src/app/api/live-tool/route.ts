import { crossOriginRejectionResponse, isCrossOriginBrowserRequest } from '@/lib/same-origin';
import {
  contentLengthExceeds,
  getClientKey,
  isServerProvidersDisabled,
  payloadTooLargeResponse,
  rateLimitResponse,
  readBoundedBody,
} from '@/lib/ai/rate-limit';
import { getOwner, withOwnerCookie } from '@/server/identity/owner';
import { LIVE_WEB_SEARCH_TOOL_NAME } from '@/server/live/gemini-live';
import { readToolQuery, runLiveWebSearch } from '@/server/live/live-tool';
import { LIVE_TOOL_MAX_BODY_BYTES, liveToolRateLimiter } from '@/server/live/rate-limits';

/**
 * POST /api/live-tool
 *
 * Executes the `web_search` function call issued by a Gemini Live session. The
 * browser cannot hold the search provider key, so the voice client forwards
 * `{ name: 'web_search', args: { query } }` here and replies to the model with
 * `sendToolResponse` built from this payload.
 *
 * Every failure that is not the caller's fault — provider outage, missing key,
 * empty results — resolves to a clean empty result with HTTP 200, so the voice
 * session always gets a shape it can answer from and provider details never
 * reach the browser.
 */

export const dynamic = 'force-dynamic';

interface OwnerState {
  setCookie: string | null;
}

function jsonWithOwner(
  body: unknown,
  status: number,
  owner: OwnerState,
  headers: Headers = new Headers(),
): Response {
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  return withOwnerCookie(Response.json(body, { status, headers }), owner);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function POST(request: Request): Promise<Response> {
  if (isCrossOriginBrowserRequest(request)) return crossOriginRejectionResponse();
  let owner: Awaited<ReturnType<typeof getOwner>>;
  try {
    owner = await getOwner(request);
  } catch {
    return jsonWithOwner(
      {
        error: { code: 'LIVE_NOT_CONFIGURED', message: 'Voice is not configured on this server.' },
      },
      503,
      { setCookie: null },
    );
  }

  if (contentLengthExceeds(request, LIVE_TOOL_MAX_BODY_BYTES)) {
    return withOwnerCookie(payloadTooLargeResponse('The tool request body is too large.'), owner);
  }

  const rateLimit = await liveToolRateLimiter.checkAsync(getClientKey(request));
  if (!rateLimit.allowed) {
    const response = rateLimitResponse(rateLimit, 'Too many voice searches. Wait a moment, then try again.');
    response.headers.set('Cache-Control', 'no-store');
    return withOwnerCookie(response, owner);
  }

  if (isServerProvidersDisabled()) {
    return jsonWithOwner(
      { error: { code: 'LIVE_DISABLED', message: 'Voice is disabled on this server.' } },
      503,
      owner,
    );
  }

  const body = await readBoundedBody(request, LIVE_TOOL_MAX_BODY_BYTES);
  if (!body.ok) {
    return withOwnerCookie(payloadTooLargeResponse('The tool request body is too large.'), owner);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(body.text);
  } catch {
    return jsonWithOwner(
      { error: { code: 'INVALID_JSON', message: 'Request body must contain valid JSON.' } },
      400,
      owner,
    );
  }

  if (!isRecord(payload)) {
    return jsonWithOwner(
      { error: { code: 'INVALID_REQUEST', message: 'Request body must be a JSON object.' } },
      400,
      owner,
    );
  }

  const name = typeof payload.name === 'string' ? payload.name.trim() : '';
  if (name && name !== LIVE_WEB_SEARCH_TOOL_NAME) {
    return jsonWithOwner(
      {
        error: {
          code: 'UNKNOWN_TOOL',
          message: `Only \`${LIVE_WEB_SEARCH_TOOL_NAME}\` is available to voice sessions.`,
        },
      },
      400,
      owner,
    );
  }

  const query = readToolQuery(payload);
  if (typeof query !== 'string') {
    return jsonWithOwner(
      { error: { code: 'VALIDATION_ERROR', message: '`query` must be a string.' } },
      400,
      owner,
    );
  }

  const result = await runLiveWebSearch(query, { signal: request.signal });
  return jsonWithOwner(result, 200, owner);
}

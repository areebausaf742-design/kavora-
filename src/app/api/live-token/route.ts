import { crossOriginRejectionResponse, isCrossOriginBrowserRequest } from '@/lib/same-origin';
import {
  contentLengthExceeds,
  getClientKey,
  isServerProvidersDisabled,
  payloadTooLargeResponse,
  rateLimitResponse,
  readBoundedBody,
  withRateLimitHeaders,
} from '@/lib/ai/rate-limit';
import { getOwner, withOwnerCookie } from '@/server/identity/owner';
import {
  LIVE_API_VERSION,
  createEphemeralLiveToken,
  resolveLiveApiKey,
  resolveLiveModel,
} from '@/server/live/gemini-live';
import { LIVE_TOKEN_MAX_BODY_BYTES, liveTokenRateLimiter } from '@/server/live/rate-limits';

/**
 * POST /api/live-token
 *
 * Mints a short-lived, single-use Gemini ephemeral token for one browser voice
 * session. The standing `GEMINI_API_KEY` stays on the server: it is used only as
 * the upstream `x-goog-api-key` header and is never returned, logged, or echoed
 * in an error message. The token is already locked to the Kavora persona,
 * temperature 0.3, audio-only responses, and the `web_search` tool declaration,
 * so a client cannot widen the session it is allowed to open.
 *
 * Access is scoped to the server-issued owner cookie (`src/server/identity`),
 * so a voice session always belongs to one workspace owner, and the per-client
 * rate limit plus the payload cap bound what the browser can spend.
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

export async function POST(request: Request): Promise<Response> {
  if (isCrossOriginBrowserRequest(request)) return crossOriginRejectionResponse();
  let owner: Awaited<ReturnType<typeof getOwner>>;
  try {
    owner = await getOwner(request);
  } catch {
    // Missing KAVORA_OWNER_SECRET in production is a deployment error, not a
    // client error: refuse to mint tokens rather than falling back to a shared
    // identity.
    return jsonWithOwner(
      {
        error: { code: 'LIVE_NOT_CONFIGURED', message: 'Voice is not configured on this server.' },
      },
      503,
      { setCookie: null },
    );
  }

  // The kill switch from #50: voice always spends the server Gemini key, and
  // there is no BYOK or local fallback for audio, so refuse instead of failing
  // mid-conversation.
  if (isServerProvidersDisabled()) {
    return jsonWithOwner(
      { error: { code: 'LIVE_DISABLED', message: 'Voice is disabled on this server.' } },
      503,
      owner,
    );
  }

  if (contentLengthExceeds(request, LIVE_TOKEN_MAX_BODY_BYTES)) {
    return withOwnerCookie(
      payloadTooLargeResponse('The voice session request body is too large.'),
      owner,
    );
  }

  const rateLimit = await liveTokenRateLimiter.checkAsync(getClientKey(request));
  if (!rateLimit.allowed) {
    const response = rateLimitResponse(
      rateLimit,
      'Too many voice session requests. Wait a moment, then try again.',
    );
    response.headers.set('Cache-Control', 'no-store');
    return withOwnerCookie(response, owner);
  }

  const body = await readBoundedBody(request, LIVE_TOKEN_MAX_BODY_BYTES);
  if (!body.ok) {
    return withOwnerCookie(
      payloadTooLargeResponse('The voice session request body is too large.'),
      owner,
    );
  }

  // The body is optional. It is parsed only to reject malformed JSON early: the
  // model, prompt, and tools are always server-owned and never client-supplied.
  if (body.text.trim()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body.text);
    } catch {
      return jsonWithOwner(
        { error: { code: 'INVALID_JSON', message: 'Request body must contain valid JSON.' } },
        400,
        owner,
      );
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return jsonWithOwner(
        { error: { code: 'INVALID_REQUEST', message: 'Request body must be a JSON object.' } },
        400,
        owner,
      );
    }
  }

  const apiKey = resolveLiveApiKey();
  if (!apiKey) {
    return jsonWithOwner(
      {
        error: { code: 'LIVE_NOT_CONFIGURED', message: 'Voice is not configured on this server.' },
      },
      503,
      owner,
    );
  }

  const outcome = await createEphemeralLiveToken({ apiKey, model: resolveLiveModel() });
  if (!outcome.ok) {
    return jsonWithOwner(
      {
        error: {
          code: 'LIVE_UPSTREAM_ERROR',
          message:
            outcome.code === 'timeout'
              ? 'The voice service took too long to respond.'
              : 'The voice service is unavailable right now.',
        },
      },
      502,
      owner,
    );
  }

  const headers = new Headers();
  withRateLimitHeaders(headers, rateLimit);
  return jsonWithOwner(
    {
      status: 'ok',
      apiVersion: LIVE_API_VERSION,
      model: outcome.token.model,
      token: outcome.token.token,
      expiresAt: outcome.token.expiresAt,
      newSessionExpiresAt: outcome.token.newSessionExpiresAt,
      websocketUrl: outcome.token.websocketUrl,
    },
    200,
    owner,
    headers,
  );
}

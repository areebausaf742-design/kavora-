import { SETTINGS_MAX_BODY_BYTES } from '@/features/settings/settings-schema';
import { createRateLimiter, rateLimitResponse, withRateLimitHeaders, readJsonBody } from '@/lib/ai/rate-limit';
import { getOwner, withGuestCookie } from '@/server/settings/owner';
import {
  DEFAULT_EXTENDED_SETTINGS,
  extendedSettingsPatchSchema,
  mergeExtendedSettings,
  parseExtendedSettings,
  validateExtendedSettings,
} from '@/server/settings/schema';
import { readSettings, writeSettings } from '@/server/settings/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 30 requests per minute per owner. */
const settingsRateLimiter = createRateLimiter({
  prefix: 'settings',
  limit: 30,
  windowMs: 60_000,
});

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

function storageErrorResponse(headers: Headers, message: string): Response {
  return Response.json(
    { error: { code: 'STORAGE_UNAVAILABLE', message } },
    { status: 503, headers },
  );
}

/**
 * GET /api/settings
 *
 * Returns the server defaults merged with the owner's saved data. Guests
 * resolve via the signed `kv_guest` cookie; signed-in users via their
 * Supabase session. All data is keyed by owner id.
 */
export async function GET(request: Request): Promise<Response> {
  let owner;
  try {
    owner = await getOwner(request);
  } catch {
    return Response.json(
      { error: { code: 'STORAGE_UNAVAILABLE', message: 'Settings could not be loaded.' } },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const rateLimit = await settingsRateLimiter.checkAsync(owner.id);
  const headers = new Headers(NO_STORE_HEADERS);
  withRateLimitHeaders(headers, rateLimit);
  if (!rateLimit.allowed) {
    const response = rateLimitResponse(
      rateLimit,
      'Too many settings requests. Please try again after the rate-limit window resets.',
    );
    response.headers.set('Cache-Control', 'no-store');
    return withGuestCookie(response, owner);
  }

  let stored;
  try {
    stored = await readSettings(owner.id);
  } catch {
    return withGuestCookie(
      storageErrorResponse(headers, 'Settings could not be loaded.'),
      owner,
    );
  }
  const data = stored
    ? parseExtendedSettings(stored.data)
    : {
        appearance: { ...DEFAULT_EXTENDED_SETTINGS.appearance },
        chat: { ...DEFAULT_EXTENDED_SETTINGS.chat },
        voice: { ...DEFAULT_EXTENDED_SETTINGS.voice },
        artifacts: { ...DEFAULT_EXTENDED_SETTINGS.artifacts },
      };
  return withGuestCookie(
    Response.json(
      { data, version: stored?.version ?? 1, updatedAt: stored?.updatedAt ?? null },
      { headers },
    ),
    owner,
  );
}

/**
 * PATCH /api/settings
 *
 * Accepts a partial settings object, validates it against the strict schema
 * (unknown keys rejected), deep-merges it over the stored data, validates
 * the merged result, and persists it. Bodies over 8KB are rejected before
 * parsing. `customInstructions` is capped at 1500 chars.
 */
export async function PATCH(request: Request): Promise<Response> {
  let owner;
  try {
    owner = await getOwner(request);
  } catch {
    return Response.json(
      { error: { code: 'STORAGE_UNAVAILABLE', message: 'Settings could not be saved right now.' } },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const rateLimit = await settingsRateLimiter.checkAsync(owner.id);
  const headers = new Headers(NO_STORE_HEADERS);
  withRateLimitHeaders(headers, rateLimit);
  if (!rateLimit.allowed) {
    const response = rateLimitResponse(
      rateLimit,
      'Too many settings requests. Please try again after the rate-limit window resets.',
    );
    response.headers.set('Cache-Control', 'no-store');
    return withGuestCookie(response, owner);
  }

  const body = await readJsonBody(request, SETTINGS_MAX_BODY_BYTES);
  if (!body.ok) {
    return withGuestCookie(
      Response.json(
        { error: { code: body.status === 413 ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR', message: body.message } },
        { status: body.status, headers },
      ),
      owner,
    );
  }

  const parsed = extendedSettingsPatchSchema.safeParse(body.value);
  if (!parsed.success) {
    return withGuestCookie(
      Response.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid settings payload.',
            details: parsed.error.issues.map((issue) => ({
              path: issue.path.join('.'),
              code: issue.code,
              message: issue.message,
            })),
          },
        },
        { status: 400, headers },
      ),
      owner,
    );
  }

  let stored;
  try {
    stored = await readSettings(owner.id);
  } catch {
    return withGuestCookie(
      storageErrorResponse(headers, 'Settings could not be loaded.'),
      owner,
    );
  }
  const current = stored ? parseExtendedSettings(stored.data) : DEFAULT_EXTENDED_SETTINGS;
  const merged = mergeExtendedSettings(current, parsed.data);
  if (!validateExtendedSettings(merged)) {
    return withGuestCookie(
      Response.json(
        { error: { code: 'VALIDATION_ERROR', message: 'Invalid settings payload.' } },
        { status: 400, headers },
      ),
      owner,
    );
  }
  const version = (stored?.version ?? 1) + 1;
  const saved = await writeSettings(owner.id, merged, version);
  if (!saved) {
    return withGuestCookie(
      storageErrorResponse(headers, 'Settings could not be saved right now.'),
      owner,
    );
  }
  return withGuestCookie(
    Response.json({ data: merged, version, updatedAt: new Date().toISOString() }, { headers }),
    owner,
  );
}

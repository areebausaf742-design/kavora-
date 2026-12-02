import {
  DEFAULT_SETTINGS,
  SETTINGS_MAX_BODY_BYTES,
  mergeSettings,
  parseStoredSettings,
  settingsPatchSchema,
} from '@/features/settings/settings-schema';
import { createRateLimiter, rateLimitResponse, withRateLimitHeaders, readJsonBody } from '@/lib/ai/rate-limit';
import { getAuthedUser } from '@/server/supabase/user';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 30 requests per minute per signed-in user. */
const settingsRateLimiter = createRateLimiter({
  prefix: 'settings',
  limit: 30,
  windowMs: 60_000,
});

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

function unauthorizedResponse(): Response {
  return Response.json(
    { error: { code: 'UNAUTHORIZED', message: 'Sign in to sync your settings.' } },
    { status: 401, headers: NO_STORE_HEADERS },
  );
}

function persistenceUnavailableResponse(): Response {
  return Response.json(
    { error: { code: 'PERSISTENCE_UNAVAILABLE', message: 'Server persistence is not configured.' } },
    { status: 503, headers: NO_STORE_HEADERS },
  );
}

function supabaseConfig(): { url: string; key: string } | null {
  const url = (
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || process.env.SUPABASE_URL?.trim() || ''
  ).replace(/\/+$/, '');
  // Server-side persistence requires the service_role key. The anon key must
  // never be used here: direct table access is revoked from anon/authenticated
  // by the migrations (service_role-only grants). Missing credentials fail
  // closed: callers return 503 PERSISTENCE_UNAVAILABLE instead of silently
  // degrading or writing to the wrong role.
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  return url && key ? { url, key } : null;
}

interface StoredRow {
  data?: unknown;
  version?: unknown;
  updated_at?: unknown;
}

/**
 * Read the user's settings row through PostgREST, forwarding the user's own
 * access token so Row Level Security applies as that user.
 */
async function readStoredRow(
  userId: string,
  token: string,
): Promise<{ data: unknown; version: number; updatedAt: string | null } | null> {
  const config = supabaseConfig();
  if (!config) return null;
  try {
    const response = await fetch(
      `${config.url}/rest/v1/user_settings?user_id=eq.${encodeURIComponent(userId)}&select=data,version,updated_at`,
      { headers: { apikey: config.key, Authorization: `Bearer ${token}` } },
    );
    if (!response.ok) throw new Error('Settings read failed');
    const rows = (await response.json()) as StoredRow[];
    const row = Array.isArray(rows) ? rows[0] : undefined;
    if (!row) return null;
    return {
      data: row.data ?? {},
      version: typeof row.version === 'number' ? row.version : 1,
      updatedAt: typeof row.updated_at === 'string' ? row.updated_at : null,
    };
  } catch {
    throw new Error('Settings read failed');
  }
}

/** Upsert the merged settings row (first write inserts, later writes merge). */
async function writeStoredRow(
  userId: string,
  token: string,
  data: unknown,
  version: number,
): Promise<boolean> {
  const config = supabaseConfig();
  if (!config) return false;
  try {
    const response = await fetch(`${config.url}/rest/v1/user_settings`, {
      method: 'POST',
      headers: {
        apikey: config.key,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify([{ user_id: userId, data, version }]),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function bearerToken(request: Request): string {
  const header = request.headers.get('authorization') ?? '';
  return header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
}

/**
 * GET /api/settings
 *
 * Returns the server defaults merged with the signed-in user's saved data.
 * Guests receive 401; the client falls back to its local cache.
 */
export async function GET(request: Request): Promise<Response> {
  const user = await getAuthedUser(request);
  if (!user) return unauthorizedResponse();
  if (!supabaseConfig()) return persistenceUnavailableResponse();

  const rateLimit = await settingsRateLimiter.checkAsync(user.id);
  const headers = new Headers(NO_STORE_HEADERS);
  withRateLimitHeaders(headers, rateLimit);
  if (!rateLimit.allowed) {
    const response = rateLimitResponse(
      rateLimit,
      'Too many settings requests. Please try again after the rate-limit window resets.',
    );
    response.headers.set('Cache-Control', 'no-store');
    return response;
  }

  let stored: Awaited<ReturnType<typeof readStoredRow>>;
  try { stored = await readStoredRow(user.id, bearerToken(request)); }
  catch { return Response.json({ error: { code: 'STORAGE_UNAVAILABLE', message: 'Settings could not be loaded.' } }, { status: 503, headers }); }
  const data = stored ? parseStoredSettings(stored.data) : { ...DEFAULT_SETTINGS, appearance: { ...DEFAULT_SETTINGS.appearance }, chat: { ...DEFAULT_SETTINGS.chat } };
  return Response.json(
    { data, version: stored?.version ?? 1, updatedAt: stored?.updatedAt ?? null },
    { headers },
  );
}

/**
 * PATCH /api/settings
 *
 * Accepts a partial settings object, validates it against the strict schema
 * (unknown keys rejected), merges it over the stored data, and persists it.
 * Bodies over 8KB are rejected before parsing.
 */
export async function PATCH(request: Request): Promise<Response> {
  const user = await getAuthedUser(request);
  if (!user) return unauthorizedResponse();
  if (!supabaseConfig()) return persistenceUnavailableResponse();

  const rateLimit = await settingsRateLimiter.checkAsync(user.id);
  const headers = new Headers(NO_STORE_HEADERS);
  withRateLimitHeaders(headers, rateLimit);
  if (!rateLimit.allowed) {
    const response = rateLimitResponse(
      rateLimit,
      'Too many settings requests. Please try again after the rate-limit window resets.',
    );
    response.headers.set('Cache-Control', 'no-store');
    return response;
  }

  const body = await readJsonBody(request, SETTINGS_MAX_BODY_BYTES);
  if (!body.ok) {
    return Response.json(
      { error: { code: body.status === 413 ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR', message: body.message } },
      { status: body.status, headers },
    );
  }

  const parsed = settingsPatchSchema.safeParse(body.value);
  if (!parsed.success) {
    return Response.json(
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
    );
  }

  let stored: Awaited<ReturnType<typeof readStoredRow>>;
  try { stored = await readStoredRow(user.id, bearerToken(request)); }
  catch { return Response.json({ error: { code: 'STORAGE_UNAVAILABLE', message: 'Settings could not be loaded.' } }, { status: 503, headers }); }
  const current = stored ? parseStoredSettings(stored.data) : DEFAULT_SETTINGS;
  const merged = mergeSettings(current, parsed.data);
  const version = (stored?.version ?? 1) + 1;
  const saved = await writeStoredRow(user.id, bearerToken(request), merged, version);
  if (!saved) {
    return Response.json(
      { error: { code: 'STORAGE_UNAVAILABLE', message: 'Settings could not be saved right now.' } },
      { status: 503, headers },
    );
  }
  return Response.json({ data: merged, version, updatedAt: new Date().toISOString() }, { headers });
}

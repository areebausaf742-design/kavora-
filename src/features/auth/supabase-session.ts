'use client';

/**
 * Shared browser-side Supabase Auth session helpers.
 *
 * Kavora has no server-side session cookie for Supabase Auth. The browser
 * stores the Supabase Auth session (written by the sign-in / sign-up forms
 * below, in the same `sb-<project-ref>-auth-token` shape supabase-js uses)
 * in `localStorage`, and every authenticated API request attaches the
 * access token as `Authorization: Bearer …`. The server verifies the JWT
 * against `GET /auth/v1/user` (`src/server/supabase/user.ts`) and never
 * accepts the anonymous `kavora_owner` guest cookie for verified-account
 * operations (plugin connections, settings sync).
 *
 * This module is the single implementation of that browser session logic.
 * `use-settings.ts` (settings sync) and `plugins/ui/api.ts` (plugin
 * connections) both consume it so expiry/refresh behaviour cannot diverge.
 *
 * Security invariants:
 * - Only the public anon key (`NEXT_PUBLIC_SUPABASE_ANON_KEY`) is ever used
 *   from the browser. The service-role key must never reach the browser.
 * - An expired access token is never sent to the server: it is refreshed
 *   first, and if refresh fails the caller gets `null` (safe 401 path).
 * - Guest state (no stored session) is never treated as a verified identity.
 */

export interface SupabaseUser {
  id: string;
  email: string | null;
  displayName: string;
}

export interface StoredSupabaseSession {
  accessToken: string;
  refreshToken: string | null;
  /** Unix seconds, or null when the stored payload omits `expires_at`. */
  expiresAt: number | null;
  user: SupabaseUser;
  /** localStorage key the session was read from (for refresh write-back). */
  storageKey: string;
}

export type StoredSessionStatus = 'none' | 'active' | 'expired';

const SESSION_KEY_PATTERN = /^sb-.+-auth-token$/;
/** Refresh proactively when the token expires within this window. */
const EXPIRY_SKEW_SECONDS = 60;

export function supabasePublicConfig(): { url: string; anonKey: string; ref: string } | null {
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').trim().replace(/\/+$/, '');
  const anonKey = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '').trim();
  if (!url || !anonKey) return null;
  let ref = '';
  try {
    ref = new URL(url).hostname.split('.')[0] ?? '';
  } catch {
    ref = '';
  }
  return { url, anonKey, ref };
}

export function toSupabaseUser(raw: unknown): SupabaseUser | null {
  if (!raw || typeof raw !== 'object') return null;
  const user = raw as {
    id?: unknown;
    email?: unknown;
    user_metadata?: Record<string, unknown>;
  };
  if (typeof user.id !== 'string' || user.id.length === 0) return null;
  const email = typeof user.email === 'string' ? user.email : null;
  const metadata = user.user_metadata ?? {};
  const displayName =
    (typeof metadata.display_name === 'string' && metadata.display_name.trim()) ||
    (typeof metadata.full_name === 'string' && metadata.full_name.trim()) ||
    (typeof metadata.name === 'string' && metadata.name.trim()) ||
    (email ? email.split('@')[0] : '') ||
    'Guest';
  return { id: user.id, email, displayName };
}

function parseStoredSession(raw: string, storageKey: string): StoredSupabaseSession | null {
  let parsed: {
    access_token?: unknown;
    refresh_token?: unknown;
    expires_at?: unknown;
    user?: unknown;
  };
  try {
    parsed = JSON.parse(raw) as typeof parsed;
  } catch {
    return null;
  }
  if (typeof parsed.access_token !== 'string' || !parsed.access_token) return null;
  const user = toSupabaseUser(parsed.user);
  if (!user) return null;
  return {
    accessToken: parsed.access_token,
    refreshToken: typeof parsed.refresh_token === 'string' ? parsed.refresh_token : null,
    expiresAt: typeof parsed.expires_at === 'number' ? parsed.expires_at : null,
    user,
    storageKey,
  };
}

/**
 * Read the first valid Supabase Auth session from `localStorage`.
 * Returns null for guests (no stored session). Malformed entries are
 * skipped rather than aborting the scan.
 */
export function readStoredSession(): StoredSupabaseSession | null {
  if (typeof window === 'undefined') return null;
  try {
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (!key || !SESSION_KEY_PATTERN.test(key)) continue;
      const raw = window.localStorage.getItem(key);
      if (!raw) continue;
      const session = parseStoredSession(raw, key);
      if (session) return session;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Synchronous session presence check for UI messaging (no network).
 * - `none`: no stored session (guest).
 * - `expired`: a session is stored but its access token is expired or
 *   within the refresh skew window.
 * - `active`: a session is stored and not known to be expired.
 */
export function getStoredSessionStatus(): StoredSessionStatus {
  const session = readStoredSession();
  if (!session) return 'none';
  if (session.expiresAt !== null && session.expiresAt <= Date.now() / 1000 + EXPIRY_SKEW_SECONDS) {
    return 'expired';
  }
  return 'active';
}

/**
 * Same-tab session change signal. `localStorage`'s `storage` event only fires in
 * *other* tabs, so sign-in / sign-out in this tab must notify subscribers
 * explicitly. `useSessionSnapshot()` (see `use-session.ts`) re-reads the
 * snapshot when either fires.
 */
const SESSION_CHANGE_EVENT = 'kavora:supabase-session-change';

function emitSessionChange(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new Event(SESSION_CHANGE_EVENT));
  } catch {
    // Notification is best effort; the next read still sees the new state.
  }
}

/** Subscribe to session changes in this tab and in other tabs. */
export function subscribeToSession(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(SESSION_CHANGE_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(SESSION_CHANGE_EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}

/**
 * Stable string snapshot of the stored session for `useSyncExternalStore`:
 * `<status>\0<userId>\0<email>` (or `none\0` when signed out). A string keeps
 * the snapshot referentially stable between renders.
 */
export function getSessionSnapshot(): string {
  const session = readStoredSession();
  if (!session) return 'none\u0000';
  const status =
    session.expiresAt !== null && session.expiresAt <= Date.now() / 1000 + EXPIRY_SKEW_SECONDS
      ? 'expired'
      : 'active';
  return [status, session.user.id, session.user.email ?? session.user.displayName].join('\u0000');
}

export interface SessionSnapshot {
  status: StoredSessionStatus;
  userId: string | null;
  email: string | null;
}

export function parseSessionSnapshot(snapshot: string): SessionSnapshot {
  const [status, userId, email] = snapshot.split('\u0000');
  const normalizedStatus: StoredSessionStatus =
    status === 'active' || status === 'expired' ? status : 'none';
  return {
    status: normalizedStatus,
    userId: userId ? userId : null,
    email: email ? email : null,
  };
}

export function clearStoredSessions(): void {
  if (typeof window === 'undefined') return;
  try {
    const keys: string[] = [];
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (key && SESSION_KEY_PATTERN.test(key)) keys.push(key);
    }
    for (const key of keys) window.localStorage.removeItem(key);
  } catch {
    // Ignore storage failures during sign-out / account switch.
  }
  emitSessionChange();
}

function storageKeyForConfig(config: { ref: string }): string {
  return config.ref ? `sb-${config.ref}-auth-token` : 'sb-kavora-auth-token';
}

function persistSession(config: { ref: string }, payload: unknown): void {
  try {
    window.localStorage.setItem(storageKeyForConfig(config), JSON.stringify(payload));
  } catch {
    // The session still applies to this tab via the returned user/token.
  }
  emitSessionChange();
}

// Deduplicates concurrent refreshes: parallel plugin/settings requests
// share one in-flight refresh instead of racing the same refresh token.
let refreshInFlight: Promise<string | null> | null = null;

async function refreshStoredSession(
  session: StoredSupabaseSession,
  config: { url: string; anonKey: string; ref: string },
): Promise<string | null> {
  if (!session.refreshToken) return null;
  try {
    const response = await fetch(`${config.url}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { apikey: config.anonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: session.refreshToken }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    const next = (await response.json()) as {
      access_token?: unknown;
      user?: unknown;
    };
    if (typeof next.access_token !== 'string' || !next.access_token) return null;
    if (!toSupabaseUser(next.user)) return null;
    try {
      window.localStorage.setItem(session.storageKey, JSON.stringify(next));
    } catch {
      // Return the fresh token for this tab even if persistence failed.
    }
    emitSessionChange();
    return next.access_token;
  } catch {
    return null;
  }
}

/**
 * Return a currently-valid access token, refreshing an expired one first.
 * Returns null when there is no session or the session cannot be refreshed
 * (expired / revoked / network failure). An expired token is never returned:
 * callers must treat null as "not authenticated" and fail closed.
 */
export async function getValidAccessToken(): Promise<string | null> {
  const session = readStoredSession();
  if (!session) return null;
  if (session.expiresAt === null || session.expiresAt > Date.now() / 1000 + EXPIRY_SKEW_SECONDS) {
    return session.accessToken;
  }
  const config = supabasePublicConfig();
  if (!config) return null;
  if (!refreshInFlight) {
    refreshInFlight = refreshStoredSession(session, config).finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

export type SessionAuthState = 'guest' | 'authenticated' | 'refresh-failed';

export interface SessionAuthorization {
  /**
   * - `guest`: no stored session, so the request is anonymous by design.
   * - `authenticated`: a currently-valid token is attached.
   * - `refresh-failed`: a session is stored but could not be turned into a
   *   valid token, so the request degrades to an anonymous one. This must be
   *   surfaced: a silent downgrade is what makes connected plugins look
   *   broken from the chat surface.
   */
  state: SessionAuthState;
  /** Ready-to-send `Authorization` header value, or null when anonymous. */
  header: string | null;
}

/**
 * Resolve the `Authorization` header for one API request without ever
 * throwing and without ever returning a stale token. A stored session that
 * cannot be refreshed is reported as `refresh-failed` rather than being
 * swallowed into an indistinguishable guest state.
 */
export async function sessionAuthorization(): Promise<SessionAuthorization> {
  if (!readStoredSession()) return { state: 'guest', header: null };
  const token = await getValidAccessToken();
  if (!token) return { state: 'refresh-failed', header: null };
  return { state: 'authenticated', header: `Bearer ${token}` };
}

function extractAuthErrorMessage(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const record = body as Record<string, unknown>;
  for (const key of ['msg', 'message', 'error_description']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 200);
  }
  return null;
}

/**
 * True when GoTrue answered with an error object rather than a user or
 * session. Error payloads carry `code` / `error` / `error_code` plus a
 * message; a successful signup carries the user's `id`. The `id` check keeps
 * a created user from ever being classified as an error.
 */
function isAuthErrorBody(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  const record = body as Record<string, unknown>;
  if (typeof record.id === 'string' && record.id) return false;
  const hasCode = typeof record.code === 'string' || typeof record.error_code === 'string';
  const hasError = typeof record.error === 'string';
  return hasCode || hasError;
}

/** Sign in with email + password against Supabase Auth (REST, no SDK). */
export async function signInWithPassword(email: string, password: string): Promise<SupabaseUser> {
  const config = supabasePublicConfig();
  if (!config) throw new Error('Sign-in is not configured for this deployment.');
  const response = await fetch(`${config.url}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: config.anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim(), password }),
  });
  if (!response.ok) throw new Error('Invalid email or password.');
  const session = (await response.json()) as { user?: unknown };
  const user = toSupabaseUser(session.user);
  if (!user) throw new Error('Sign-in failed. Please try again.');
  // Account switch: drop any stale session so it cannot shadow the new one.
  clearStoredSessions();
  persistSession(config, session);
  return user;
}

export interface SignUpResult {
  user: SupabaseUser;
  /** True when email confirmation is required before the account can sign in. */
  needsConfirmation: boolean;
}

/**
 * Create a Supabase Auth account with email + password (REST, no SDK).
 *
 * Response shapes seen from GoTrue `/auth/v1/signup`:
 * - Email confirmation disabled: `{ user, session }` with a live session, so
 *   the account can be signed in immediately.
 * - Email confirmation enabled: the created user object with
 *   `session: null` — the user's fields (`id`, `email`, …) sit at the *top
 *   level*, there is no `user` key and no `session` value.
 * - `{ user, session: null }`, which some SDK versions return.
 *
 * A successful signup that only awaits confirmation is still a success: the
 * account exists. It is reported as `needsConfirmation` with no stored
 * session, never as an error, and the caller must not treat the user as
 * signed in.
 */
export async function signUpWithPassword(email: string, password: string): Promise<SignUpResult> {
  const config = supabasePublicConfig();
  if (!config) throw new Error('Sign-up is not configured for this deployment.');
  const response = await fetch(`${config.url}/auth/v1/signup`, {
    method: 'POST',
    headers: { apikey: config.anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim(), password }),
  });
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;

  // Only a real Supabase error object fails the signup. GoTrue reports
  // failures with `{ code, msg }` / `{ error, error_description }` alongside a
  // non-2xx status, so the status alone is not sufficient.
  if (!response.ok || isAuthErrorBody(body)) {
    throw new Error(
      extractAuthErrorMessage(body) ?? 'Could not create your account. Please try again.',
    );
  }
  if (!body || typeof body !== 'object') {
    throw new Error('Could not create your account. Please try again.');
  }

  // The nested `session` shape is what supabase-js surfaces; the flattened
  // fallback accepts both that and GoTrue's top-level user response.
  const nestedSession =
    body.session && typeof body.session === 'object'
      ? (body.session as Record<string, unknown>)
      : null;
  const sessionPayload: Record<string, unknown> = nestedSession ?? body;
  const user = toSupabaseUser(body.user ?? sessionPayload.user ?? body);
  if (!user) throw new Error('Could not create your account. Please try again.');

  if (typeof sessionPayload.access_token === 'string' && sessionPayload.access_token) {
    const payloadToStore = sessionPayload.user
      ? sessionPayload
      : { ...sessionPayload, user: body.user };
    clearStoredSessions();
    persistSession(config, payloadToStore);
    return { user, needsConfirmation: false };
  }

  // Created successfully, but the account cannot sign in until the emailed
  // confirmation link is used. Not an error.
  return { user, needsConfirmation: true };
}

/** Sign out: drop the local session and end the server session (best effort). */
export async function signOut(): Promise<void> {
  const session = readStoredSession();
  const config = supabasePublicConfig();
  clearStoredSessions();
  if (session && config) {
    try {
      await fetch(`${config.url}/auth/v1/logout?scope=local`, {
        method: 'POST',
        headers: { apikey: config.anonKey, Authorization: `Bearer ${session.accessToken}` },
      });
    } catch {
      // Local sign-out already happened; the server session expires on its own.
    }
  }
}

/**
 * Validate a post-auth `next` redirect target. Mirrors the server-side
 * `returnTo` checks (`validateReturnToPath`): same-origin relative paths
 * only, no protocol-relative URLs, backslashes, or control characters.
 */
export function isSafeReturnPath(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > 256) return false;
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return false;
  if (/[\u0000-\u001f\u007f]/.test(value) || /%0[ad]/i.test(value)) return false;
  try {
    const parsed = new URL(value, 'https://kavora.invalid');
    return parsed.origin === 'https://kavora.invalid' && parsed.pathname.startsWith('/');
  } catch {
    return false;
  }
}

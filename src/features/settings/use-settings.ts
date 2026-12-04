'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTheme } from 'next-themes';
import { toast } from 'sonner';
import {
  DEFAULT_SETTINGS,
  SETTINGS_CACHE_KEY,
  mergeSettings,
  parseStoredSettings,
  type KavoraSettings,
  type SettingsPatch,
} from './settings-schema';

export interface SettingsUser {
  id: string;
  email: string | null;
  displayName: string;
}

interface SupabaseSession {
  accessToken: string;
  user: SettingsUser;
}

interface CacheEntry {
  data: KavoraSettings;
  updatedAt: number;
}

const SESSION_KEY_PATTERN = /^sb-.+-auth-token$/;
const PATCH_DEBOUNCE_MS = 400;
/**
 * How long after a local write the cached copy stays authoritative over a
 * server replica that may not have caught up (the PATCH is debounced and
 * the server read can race it). Cheap and survives remounts/reloads because
 * the cache entry stores its own client-side updatedAt.
 */
const LOCAL_WRITE_GRACE_MS = 10_000;
// Module-level epoch of the last local write in this session. Paired with the
// cache entry's updatedAt so a fresh local write wins even across remounts.
let lastLocalWriteAt = 0;

const TEXT_SIZE_FONT_PX: Record<string, string> = {
  small: '15px',
  default: '16px',
  large: '18px',
};

function readCacheEntry(): CacheEntry | null {
  try {
    const raw = localStorage.getItem(SETTINGS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CacheEntry>;
    if (!parsed || typeof parsed !== 'object' || !('data' in parsed)) return null;
    const updatedAt = typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0;
    return { data: parseStoredSettings(parsed.data), updatedAt };
  } catch {
    return null;
  }
}

function readCache(): KavoraSettings | null {
  return readCacheEntry()?.data ?? null;
}

function writeCache(data: KavoraSettings): void {
  try {
    const entry: CacheEntry = { data, updatedAt: Date.now() };
    localStorage.setItem(SETTINGS_CACHE_KEY, JSON.stringify(entry));
  } catch {
    // Private-mode or quota failures must not break the settings UI.
  }
}

function toSettingsUser(raw: unknown): SettingsUser | null {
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

/**
 * Read the Supabase Auth session written by supabase-js (or by the sign-in
 * form in the profile section, which uses the same storage key). Returns
 * null for guests.
 */
export function readSupabaseSession(): SupabaseSession | null {
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key || !SESSION_KEY_PATTERN.test(key)) continue;
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as { access_token?: unknown; user?: unknown };
      if (typeof parsed.access_token !== 'string' || !parsed.access_token) continue;
      const user = toSettingsUser(parsed.user);
      if (user) return { accessToken: parsed.access_token, user };
    }
  } catch {
    return null;
  }
  return null;
}

/** Refresh expired Supabase sessions before using their access token. */
async function validSession(): Promise<SupabaseSession | null> {
  const session = readSupabaseSession();
  const config = supabasePublicConfig();
  if (!session || !config) return session;
  try {
    const key = `sb-${config.ref}-auth-token`;
    const raw = localStorage.getItem(key);
    if (!raw) return session;
    const stored = JSON.parse(raw) as { expires_at?: number; refresh_token?: string };
    if (!stored.expires_at || stored.expires_at > Date.now() / 1000 + 60) return session;
    if (!stored.refresh_token) return null;
    const response = await fetch(`${config.url}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST', headers: { apikey: config.anonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: stored.refresh_token }),
    });
    if (!response.ok) return null;
    const refreshed = await response.json();
    localStorage.setItem(key, JSON.stringify(refreshed));
    return readSupabaseSession();
  } catch { return null; }
}

function supabasePublicConfig(): { url: string; anonKey: string; ref: string } | null {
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

function clearSupabaseSessions(): void {
  try {
    const keys: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key && SESSION_KEY_PATTERN.test(key)) keys.push(key);
    }
    for (const key of keys) localStorage.removeItem(key);
  } catch {
    // Ignore storage failures during sign-out.
  }
}

/** Sign in with email + password against Supabase Auth (REST, no SDK). */
export async function signInWithPassword(email: string, password: string): Promise<SettingsUser> {
  const config = supabasePublicConfig();
  if (!config) throw new Error('Sign-in is not configured for this deployment.');
  const response = await fetch(`${config.url}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: config.anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim(), password }),
  });
  if (!response.ok) throw new Error('Invalid email or password.');
  const session = (await response.json()) as { user?: unknown };
  const user = toSettingsUser(session.user);
  if (!user) throw new Error('Sign-in failed. Please try again.');
  try {
    const key = config.ref ? `sb-${config.ref}-auth-token` : 'sb-kavora-auth-token';
    localStorage.setItem(key, JSON.stringify(session));
  } catch {
    // The session still applies to this tab via the returned user.
  }
  return user;
}

/** Sign out: drop the local session and end the server session (best effort). */
export async function signOut(): Promise<void> {
  // Account boundary: guest-grade local writes must not shield a freshly
  // signed-in (or signed-out) account from its server copy.
  lastLocalWriteAt = 0;
  const session = readSupabaseSession();
  const config = supabasePublicConfig();
  clearSupabaseSessions();
  try { localStorage.removeItem(SETTINGS_CACHE_KEY); } catch { /* storage unavailable */ }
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

/** Persist the display name in Supabase Auth user metadata. */
export async function updateDisplayName(name: string): Promise<SettingsUser> {
  const session = readSupabaseSession();
  const config = supabasePublicConfig();
  if (!session || !config) throw new Error('Sign in to change your display name.');
  const response = await fetch(`${config.url}/auth/v1/user`, {
    method: 'PUT',
    headers: {
      apikey: config.anonKey,
      Authorization: `Bearer ${session.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ data: { display_name: name.trim() } }),
  });
  if (!response.ok) throw new Error('Could not save your display name.');
  const updated = (await response.json()) as { user?: unknown };
  const user = toSettingsUser(updated.user ?? updated);
  if (!user) throw new Error('Could not save your display name.');
  // Refresh the stored session so the new name is read everywhere.
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key || !SESSION_KEY_PATTERN.test(key)) continue;
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (typeof parsed.access_token === 'string' && parsed.access_token === session.accessToken) {
        localStorage.setItem(key, JSON.stringify({ ...parsed, user: updated.user ?? updated }));
      }
    }
  } catch {
    // The returned user is still authoritative for this tab.
  }
  return user;
}

export interface UseSettingsResult {
  data: KavoraSettings;
  user: SettingsUser | null;
  ready: boolean;
  isHydrated: boolean;
  update: (patch: SettingsPatch) => void;
  refreshUser: () => void;
}

/**
 * Settings store for the /settings area.
 *
 * - Reads the localStorage cache instantly (no flash of defaults).
 * - When signed in, fetches the server copy and merges it over the cache.
 * - Applies optimistic updates, debounces PATCH by 400ms, and rolls back
 *   with a toast when the server rejects a change.
 * - Guests never touch the network: their settings live in localStorage.
 */
export function useSettings(): UseSettingsResult {
  const { setTheme } = useTheme();
  const [data, setData] = useState<KavoraSettings>(DEFAULT_SETTINGS);
  const [user, setUser] = useState<SettingsUser | null>(null);
  const [ready, setReady] = useState(false);
  const [isHydrated, setIsHydrated] = useState(false);
  const dataRef = useRef(data);
  const lastSyncedRef = useRef<KavoraSettings | null>(data);
  const modifiedRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mutationVersionRef = useRef(0);
  const serverVersionRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Hydrate browser-only state after the deterministic server render. This
  // mount-only effect intentionally seeds state from localStorage so the first
  // painted frame matches the persisted cache.
  useEffect(() => {
    const cached = readCache() ?? DEFAULT_SETTINGS;
    dataRef.current = cached;
    lastSyncedRef.current = cached;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setData(cached);
    const session = readSupabaseSession();
    setUser(session?.user ?? null);
    setIsHydrated(true);
  }, []);

  // Fetch the server copy once signed in; preserve guest cache for first-time accounts.
  useEffect(() => {
    if (!isHydrated) return;
    const session = readSupabaseSession();
    if (!session) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setReady(true);
      return;
    }
    let cancelled = false;
    validSession().then((current) => current ? fetch('/api/settings', {
      headers: { Authorization: `Bearer ${current.accessToken}` },
    }) : null)
      .then((response) => (response?.ok ? response.json() : null))
      .then(async (body: { data?: unknown; version?: number; updatedAt?: string | null } | null) => {
        if (cancelled || !body?.data || modifiedRef.current) return;
        serverVersionRef.current = typeof body.version === 'number' ? body.version : 1;
        if (!body.updatedAt) {
          const guest = readCache() ?? dataRef.current;
          const response = await fetch('/api/settings', {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${(await validSession())?.accessToken ?? session.accessToken}`, 'Content-Type': 'application/json', 'If-Match': `"${serverVersionRef.current ?? 1}"`, 'X-Client-Mutation-Id': `migration-${Date.now()}` },
            body: JSON.stringify(guest),
          });
          if (!response.ok) return;
          try { localStorage.removeItem('guest_settings_migrated'); } catch { /* storage unavailable */ }
          const saved = await response.json();
          serverVersionRef.current = typeof saved.version === 'number' ? saved.version : 2;
          body = { data: saved.data ?? guest, version: saved.version, updatedAt: saved.updatedAt ?? new Date().toISOString() };
        }
        const merged = parseStoredSettings(body.data);
        const cacheEntry = readCacheEntry();
        const lastWrite = Math.max(lastLocalWriteAt, cacheEntry?.updatedAt ?? 0);
        if (lastWrite && Date.now() - lastWrite < LOCAL_WRITE_GRACE_MS) {
          // A local write happened moments ago in this session (possibly in
          // another component instance or before a reload); the server copy
          // may predate it. Keep local authoritative — the debounced or
          // unmount-time PATCH converges the server to it.
          const local = cacheEntry?.data ?? dataRef.current;
          lastSyncedRef.current = local;
          dataRef.current = local;
          setData(local);
          return;
        }
        lastSyncedRef.current = merged;
        dataRef.current = merged;
        setData(merged);
        writeCache(merged);
      })
      .catch(() => {
        // Offline or unconfigured backend: the local cache stays authoritative.
      })
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [user?.id, isHydrated]);

  // Apply appearance preferences to the live app. Skips the pre-hydration
  // render so the server default never paints over the cached/stored theme
  // (next-themes' pre-paint script already applied the right one).
  useEffect(() => {
    if (!isHydrated) return;
    setTheme(data.appearance.theme);
    const fontSize = TEXT_SIZE_FONT_PX[data.appearance.textSize];
    if (fontSize) document.documentElement.style.fontSize = fontSize;
  }, [isHydrated, data.appearance.theme, data.appearance.textSize, setTheme]);

  const flush = useCallback(async () => {
    const version = mutationVersionRef.current;
    const session = await validSession();
    if (!session) {
      if (readSupabaseSession()) toast.error('Your session expired. Sign in again to sync settings.');
      return;
    }
    const snapshot = dataRef.current;
    try {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const response = await fetch('/api/settings', {
        method: 'PATCH',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${session.accessToken}`,
          'Content-Type': 'application/json',
          ...(serverVersionRef.current === null ? {} : { 'If-Match': `"${serverVersionRef.current}"` }),
          'X-Client-Mutation-Id': String(version),
        },
        body: JSON.stringify(snapshot),
      });
      if (!response.ok) throw new Error(`Settings save failed (${response.status}).`);
      const body = (await response.json()) as { data?: unknown; version?: number };
      if (typeof body.version === 'number') serverVersionRef.current = body.version;
      if (version === mutationVersionRef.current) lastSyncedRef.current = body?.data ? parseStoredSettings(body.data) : snapshot;
    } catch {
      if (version !== mutationVersionRef.current) return;
      const synced = lastSyncedRef.current ?? readCache() ?? DEFAULT_SETTINGS;
      dataRef.current = synced;
      setData(synced);
      writeCache(synced);
      toast.error('Could not save settings. Your change was reverted.');
    }
  }, []);

  const update = useCallback(
    (patch: SettingsPatch) => {
      modifiedRef.current = true;
      lastLocalWriteAt = Date.now();
      mutationVersionRef.current += 1;
      abortRef.current?.abort();
      const next = mergeSettings(dataRef.current, patch);
      dataRef.current = next;
      setData(next);
      writeCache(next);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        void flush();
      }, PATCH_DEBOUNCE_MS);
    },
    [flush],
  );

  useEffect(() => () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      void flush();
    }
  }, [flush]);

  const refreshUser = useCallback(() => {
    modifiedRef.current = false;
    // Account boundary: let the next server fetch apply unimpeded.
    lastLocalWriteAt = 0;
    const session = readSupabaseSession();
    if (!session) {
      dataRef.current = DEFAULT_SETTINGS;
      lastSyncedRef.current = DEFAULT_SETTINGS;
      setData(DEFAULT_SETTINGS);
    }
    setUser(session?.user ?? null);
  }, []);

  return { data, user, ready, isHydrated, update, refreshUser };
}

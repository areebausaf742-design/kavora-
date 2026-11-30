/**
 * Settings-backend owner identity.
 *
 * Signed-in users resolve from the existing Supabase Auth session
 * (Authorization: Bearer …). Guests resolve from a signed, httpOnly,
 * SameSite=Lax cookie `kv_guest` (minted here and by middleware). All
 * settings-backend data is keyed by the resolved owner id; no route ever
 * accepts an owner id from the client.
 */

import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { getAuthedUser, type AuthedUser } from '@/server/supabase/user';

export const GUEST_COOKIE_NAME = 'kv_guest';
const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;
const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60;
const DEV_OWNER_ID = 'dev-owner-00000000-0000-0000-0000-000000000000';
const DEV_SECRET = 'kavora-dev-owner-secret-not-for-production';

export type OwnerKind = 'user' | 'guest';

export interface SettingsOwner {
  kind: OwnerKind;
  id: string;
  setCookie: string | null;
  user: AuthedUser | null;
}

function getSecret(): string {
  const secret = process.env.KAVORA_OWNER_SECRET?.trim();
  if (secret) return secret;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('KAVORA_OWNER_SECRET is not configured');
  }
  return DEV_SECRET;
}

function isDevMode(): boolean {
  return !process.env.KAVORA_OWNER_SECRET?.trim() && process.env.NODE_ENV !== 'production';
}

function sign(ownerId: string, expiresAt: number, secret: string): string {
  return createHmac('sha256', secret).update(`${ownerId}.${expiresAt}`).digest('hex');
}

export function buildGuestSetCookie(ownerId: string): string {
  const secret = getSecret();
  const expiresAt = Date.now() + ONE_YEAR_MS;
  const sig = sign(ownerId, expiresAt, secret);
  const value = `${ownerId}.${expiresAt}.${sig}`;
  const expires = new Date(expiresAt).toUTCString();
  return `${GUEST_COOKIE_NAME}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${ONE_YEAR_SECONDS}; Expires=${expires}`;
}

function parseCookieHeader(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(`${name}=`)) {
      return trimmed.slice(name.length + 1);
    }
  }
  return null;
}

function verifyValue(value: string, secret: string): string | null {
  const parts = value.split('.');
  if (parts.length !== 3) return null;
  const [ownerId, expiresAtStr, sig] = parts;
  if (!ownerId || !expiresAtStr || !sig) return null;
  const expiresAt = Number(expiresAtStr);
  if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) return null;
  const expected = sign(ownerId, expiresAt, secret);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return null;
  try {
    if (!timingSafeEqual(a, b)) return null;
  } catch {
    return null;
  }
  return ownerId;
}

export function verifyGuestCookieValue(value: string | null): string | null {
  if (!value) return null;
  try {
    return verifyValue(value, getSecret());
  } catch {
    return null;
  }
}

/**
 * Resolve the settings owner for a request. Signed-in users come from the
 * existing session; guests get a random id in the signed `kv_guest` cookie.
 * Falls back to the legacy `kavora_owner` cookie so existing workspace data
 * is claimed under the same guest id.
 */
export async function getOwner(request: Request): Promise<SettingsOwner> {
  const user = await getAuthedUser(request);
  if (user) {
    return { kind: 'user', id: user.id, setCookie: null, user };
  }

  const secret = getSecret();
  const cookieHeader = request.headers.get('cookie');

  const guestRaw = parseCookieHeader(cookieHeader, GUEST_COOKIE_NAME);
  if (guestRaw) {
    const guestId = verifyValue(guestRaw, secret);
    if (guestId) {
      return { kind: 'guest', id: guestId, setCookie: null, user: null };
    }
  }

  const legacyRaw = parseCookieHeader(cookieHeader, 'kavora_owner');
  if (legacyRaw) {
    const legacyId = verifyValue(legacyRaw, secret);
    if (legacyId) {
      // Re-issue as kv_guest so future requests use the new cookie name.
      return { kind: 'guest', id: legacyId, setCookie: buildGuestSetCookie(legacyId), user: null };
    }
  }

  const guestId = isDevMode() ? DEV_OWNER_ID : randomUUID();
  return { kind: 'guest', id: guestId, setCookie: buildGuestSetCookie(guestId), user: null };
}

/** Attach the guest Set-Cookie header to a response when one was minted. */
export function withGuestCookie(
  response: Response,
  owner: { setCookie: string | null },
): Response {
  if (!owner.setCookie) return response;
  const headers = new Headers(response.headers);
  headers.append('Set-Cookie', owner.setCookie);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Move guest data to a newly signed-in user.
 * - settings: the user's existing row wins, else the guest's is copied.
 * - memories: union by exact text.
 * - conversations: reassign guest threads/messages/artifacts to the user.
 * - today's usage: sum.
 * - shares: reassign to the user.
 */
export async function claimGuestData(guestId: string, userId: string): Promise<void> {
  if (!guestId || !userId || guestId === userId) return;
  const store = await import('@/server/settings/store');

  // Settings: user's existing wins, else the guest's.
  try {
    const [guestSettings, userSettings] = await Promise.all([
      store.readSettings(guestId),
      store.readSettings(userId),
    ]);
    if (guestSettings && !userSettings) {
      await store.writeSettings(userId, guestSettings.data, guestSettings.version);
    }
    if (guestSettings) {
      await store.deleteSettings(guestId);
    }
  } catch {
    // Best effort: claim must never block sign-in.
  }

  // Memories: union by exact text.
  try {
    const [guestMemories, userMemories] = await Promise.all([
      store.listMemories(guestId),
      store.listMemories(userId),
    ]);
    const userTexts = new Set(userMemories.map((m) => m.text));
    for (const memory of guestMemories) {
      if (!userTexts.has(memory.text)) {
        await store.createMemory(userId, memory.text, memory.source);
        userTexts.add(memory.text);
      }
    }
    for (const memory of guestMemories) {
      await store.deleteMemory(guestId, memory.id);
    }
  } catch {
    // Best effort.
  }

  // Today's usage: sum.
  try {
    const today = new Date().toISOString().slice(0, 10);
    const [guestCount, userCount] = await Promise.all([
      store.readUsage(guestId, today),
      store.readUsage(userId, today),
    ]);
    if (guestCount > 0) {
      // Set the user's count to the sum via repeated increments is wasteful
      // for large counts; use direct upsert when available.
      const setUsage = (store as unknown as {
        setUsage?: (ownerId: string, day: string, count: number) => Promise<boolean>;
      }).setUsage;
      if (typeof setUsage === 'function') {
        await setUsage(userId, today, userCount + guestCount);
      } else {
        for (let i = 0; i < guestCount; i += 1) {
          await store.incrementUsage(userId, today);
        }
      }
    }
  } catch {
    // Best effort.
  }

  // Shares: reassign to the user.
  try {
    const guestShares = await store.listShares(guestId);
    for (const share of guestShares) {
      // Re-create under the user and revoke the guest copy (no direct
      // owner-update helper; create + revoke keeps ownership checks intact).
      await store.createShare(userId, share.conversationId, share.title);
      await store.revokeShare(guestId, share.id);
    }
  } catch {
    // Best effort.
  }

  // Conversations: reassign guest threads/messages/artifacts to the user.
  try {
    await reassignConversations(guestId, userId);
  } catch {
    // Best effort.
  }
}

async function reassignConversations(guestId: string, userId: string): Promise<void> {
  const { isSettingsSupabaseConfigured } = await import('@/server/settings/store');
  if (isSettingsSupabaseConfigured()) {
    const { loadPostgrestRepositoryRecords, replacePostgrestRepositoryRecords } =
      await import('@/server/db/postgrest');
    const guestSnapshot = await loadPostgrestRepositoryRecords(guestId);
    const userSnapshot = await loadPostgrestRepositoryRecords(userId);
    const movedThreads = (guestSnapshot.threads as Array<Record<string, unknown>>).map(
      (t) => ({ ...t, ownerId: userId }),
    );
    const movedMessages = (guestSnapshot.messages as Array<Record<string, unknown>>).map(
      (m) => ({ ...m, ownerId: userId }),
    );
    const movedArtifacts = (guestSnapshot.artifacts as Array<Record<string, unknown>>).map(
      (a) => ({ ...a, ownerId: userId }),
    );
    const merged = {
      threads: [...(userSnapshot.threads as unknown[]), ...movedThreads],
      messages: [...(userSnapshot.messages as unknown[]), ...movedMessages],
      artifacts: [...(userSnapshot.artifacts as unknown[]), ...movedArtifacts],
    };
    await replacePostgrestRepositoryRecords(merged, userSnapshot.revision, userId);
    await replacePostgrestRepositoryRecords(
      { threads: [], messages: [], artifacts: [] },
      guestSnapshot.revision,
      guestId,
    );
    return;
  }

  // In-memory / file repository: reassign via the database's own method.
  const { getDatabase } = await import('@/server/db/repository');
  const database = getDatabase() as unknown as {
    reassignOwner?: (from: string, to: string) => void;
  };
  if (typeof database.reassignOwner === 'function') {
    database.reassignOwner(guestId, userId);
  }
}

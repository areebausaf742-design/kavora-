/**
 * Persistence for the settings backend (settings, memories, usage, shares).
 *
 * Uses Supabase PostgREST with the service_role key when configured, and
 * falls back to an in-process store in local development / tests so routes
 * work without a database. All reads/writes are owner-scoped; callers must
 * pass the resolved owner id (never a client-supplied id).
 */

import { randomBytes, randomUUID } from 'node:crypto';
import {
  parseExtendedSettings,
  type ExtendedSettings,
} from '@/server/settings/schema';

export interface StoredSettings {
  data: ExtendedSettings;
  version: number;
  updatedAt: string | null;
}

export interface Memory {
  id: string;
  ownerId: string;
  text: string;
  source: string;
  createdAt: string;
}

export interface Share {
  id: string;
  ownerId: string;
  conversationId: string;
  title: string | null;
  token: string;
  createdAt: string;
  revokedAt: string | null;
}

function supabaseConfig(): { url: string; key: string } | null {
  const url = (
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || process.env.SUPABASE_URL?.trim() || ''
  ).replace(/\/+$/, '');
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
    '';
  return url && key ? { url, key } : null;
}

function isSupabaseConfigured(): boolean {
  return supabaseConfig() !== null;
}

function serviceHeaders(key: string): HeadersInit {
  return { apikey: key, Authorization: `Bearer ${key}` };
}

function encodeFilter(value: string): string {
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `eq."${escaped}"`;
}

/* ------------------------------------------------------------------------- */
/* In-memory fallback (dev / tests)                                          */
/* ------------------------------------------------------------------------- */

const memorySettings = new Map<string, StoredSettings>();
const memoryMemories = new Map<string, Memory[]>();
const memoryUsage = new Map<string, Map<string, number>>();
const memoryShares = new Map<string, Share>();

/** Clear the in-memory fallback (tests only). */
export function resetSettingsStoreForTests(): void {
  memorySettings.clear();
  memoryMemories.clear();
  memoryUsage.clear();
  memoryShares.clear();
}

function memList(ownerId: string): Memory[] {
  let list = memoryMemories.get(ownerId);
  if (!list) {
    list = [];
    memoryMemories.set(ownerId, list);
  }
  return list;
}

function memUsageMap(ownerId: string): Map<string, number> {
  let map = memoryUsage.get(ownerId);
  if (!map) {
    map = new Map();
    memoryUsage.set(ownerId, map);
  }
  return map;
}

/* ------------------------------------------------------------------------- */
/* Settings                                                                  */
/* ------------------------------------------------------------------------- */

interface SettingsRow {
  data?: unknown;
  settings?: unknown;
  version?: unknown;
  updated_at?: unknown;
}

export async function readSettings(ownerId: string): Promise<StoredSettings | null> {
  const config = supabaseConfig();
  if (!config) {
    const hit = memorySettings.get(ownerId);
    return hit ? { ...hit, data: parseExtendedSettings(hit.data) } : null;
  }
  try {
    const response = await fetch(
      `${config.url}/rest/v1/user_settings?owner_id=${encodeURIComponent(
        encodeFilter(ownerId),
      )}&select=data,settings,version,updated_at&limit=1`,
      { headers: serviceHeaders(config.key), cache: 'no-store' },
    );
    if (!response.ok) throw new Error('Settings read failed');
    const rows = (await response.json()) as SettingsRow[];
    const row = Array.isArray(rows) ? rows[0] : undefined;
    if (!row) return null;
    const raw = row.data ?? row.settings ?? {};
    return {
      data: parseExtendedSettings(raw),
      version: typeof row.version === 'number' ? row.version : 1,
      updatedAt: typeof row.updated_at === 'string' ? row.updated_at : null,
    };
  } catch {
    throw new Error('Settings read failed');
  }
}

export async function writeSettings(
  ownerId: string,
  data: ExtendedSettings,
  version: number,
): Promise<boolean> {
  const config = supabaseConfig();
  if (!config) {
    memorySettings.set(ownerId, {
      data: parseExtendedSettings(data),
      version,
      updatedAt: new Date().toISOString(),
    });
    return true;
  }
  try {
    // user_id is the legacy pk (uuid). Guest ids are uuids, so they fit.
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      ownerId,
    );
    const row: Record<string, unknown> = {
      owner_id: ownerId,
      data,
      settings: data,
      version,
    };
    if (isUuid) row.user_id = ownerId;
    const response = await fetch(
      `${config.url}/rest/v1/user_settings?on_conflict=owner_id`,
      {
        method: 'POST',
        headers: {
          ...serviceHeaders(config.key),
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify([row]),
      },
    );
    return response.ok;
  } catch {
    return false;
  }
}

export async function deleteSettings(ownerId: string): Promise<boolean> {
  const config = supabaseConfig();
  if (!config) {
    return memorySettings.delete(ownerId);
  }
  try {
    const response = await fetch(
      `${config.url}/rest/v1/user_settings?owner_id=${encodeURIComponent(
        encodeFilter(ownerId),
      )}`,
      { method: 'DELETE', headers: serviceHeaders(config.key) },
    );
    return response.ok;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------------- */
/* Memories                                                                  */
/* ------------------------------------------------------------------------- */

interface MemoryRow {
  id?: unknown;
  owner_id?: unknown;
  text?: unknown;
  source?: unknown;
  created_at?: unknown;
}

function toMemory(row: MemoryRow): Memory | null {
  if (typeof row.id !== 'string' || typeof row.text !== 'string') return null;
  return {
    id: row.id,
    ownerId: typeof row.owner_id === 'string' ? row.owner_id : '',
    text: row.text,
    source: typeof row.source === 'string' ? row.source : 'user',
    createdAt: typeof row.created_at === 'string' ? row.created_at : new Date().toISOString(),
  };
}

export async function listMemories(ownerId: string): Promise<Memory[]> {
  const config = supabaseConfig();
  if (!config) {
    return [...memList(ownerId)].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  try {
    const response = await fetch(
      `${config.url}/rest/v1/memories?owner_id=${encodeURIComponent(
        encodeFilter(ownerId),
      )}&select=id,owner_id,text,source,created_at&order=created_at.asc&limit=500`,
      { headers: serviceHeaders(config.key), cache: 'no-store' },
    );
    if (!response.ok) throw new Error('Memories read failed');
    const rows = (await response.json()) as MemoryRow[];
    if (!Array.isArray(rows)) throw new Error('Memories read failed');
    return rows
      .map(toMemory)
      .filter((m): m is Memory => m !== null && m.ownerId === ownerId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  } catch {
    throw new Error('Memories read failed');
  }
}

export async function createMemory(
  ownerId: string,
  text: string,
  source: string,
): Promise<Memory> {
  const config = supabaseConfig();
  const now = new Date().toISOString();
  if (!config) {
    const memory: Memory = { id: randomUUID(), ownerId, text, source, createdAt: now };
    memList(ownerId).push(memory);
    return memory;
  }
  try {
    const response = await fetch(`${config.url}/rest/v1/memories`, {
      method: 'POST',
      headers: {
        ...serviceHeaders(config.key),
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
      },
      body: JSON.stringify([{ owner_id: ownerId, text, source }]),
    });
    if (!response.ok) throw new Error('Memory write failed');
    const rows = (await response.json()) as MemoryRow[];
    const created = Array.isArray(rows) ? toMemory(rows[0] ?? {}) : null;
    if (!created) throw new Error('Memory write failed');
    return created;
  } catch {
    throw new Error('Memory write failed');
  }
}

export async function deleteMemory(ownerId: string, id: string): Promise<boolean> {
  const config = supabaseConfig();
  if (!config) {
    const list = memList(ownerId);
    const index = list.findIndex((m) => m.id === id);
    if (index === -1) return false;
    list.splice(index, 1);
    return true;
  }
  try {
    const response = await fetch(
      `${config.url}/rest/v1/memories?id=${encodeURIComponent(
        encodeFilter(id),
      )}&owner_id=${encodeURIComponent(encodeFilter(ownerId))}`,
      { method: 'DELETE', headers: serviceHeaders(config.key) },
    );
    return response.ok;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------------- */
/* Usage                                                                     */
/* ------------------------------------------------------------------------- */

interface UsageRow {
  owner_id?: unknown;
  day?: unknown;
  count?: unknown;
}

export async function readUsage(ownerId: string, day: string): Promise<number> {
  const config = supabaseConfig();
  if (!config) {
    return memUsageMap(ownerId).get(day) ?? 0;
  }
  try {
    const response = await fetch(
      `${config.url}/rest/v1/usage_daily?owner_id=${encodeURIComponent(
        encodeFilter(ownerId),
      )}&day=eq.${encodeURIComponent(day)}&select=count&limit=1`,
      { headers: serviceHeaders(config.key), cache: 'no-store' },
    );
    if (!response.ok) throw new Error('Usage read failed');
    const rows = (await response.json()) as UsageRow[];
    const row = Array.isArray(rows) ? rows[0] : undefined;
    return typeof row?.count === 'number' ? row.count : 0;
  } catch {
    throw new Error('Usage read failed');
  }
}

/** Set an exact daily count (used by guest claim to sum usage). */
export async function setUsage(
  ownerId: string,
  day: string,
  count: number,
): Promise<boolean> {
  const config = supabaseConfig();
  if (!config) {
    memUsageMap(ownerId).set(day, count);
    return true;
  }
  try {
    const response = await fetch(
      `${config.url}/rest/v1/usage_daily?on_conflict=owner_id,day`,
      {
        method: 'POST',
        headers: {
          ...serviceHeaders(config.key),
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify([{ owner_id: ownerId, day, count }]),
      },
    );
    return response.ok;
  } catch {
    return false;
  }
}

export async function incrementUsage(ownerId: string, day: string): Promise<number> {
  const config = supabaseConfig();
  if (!config) {
    const map = memUsageMap(ownerId);
    const next = (map.get(day) ?? 0) + 1;
    map.set(day, next);
    return next;
  }
  try {
    const current = await readUsage(ownerId, day);
    const next = current + 1;
    const response = await fetch(
      `${config.url}/rest/v1/usage_daily?on_conflict=owner_id,day`,
      {
        method: 'POST',
        headers: {
          ...serviceHeaders(config.key),
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify([{ owner_id: ownerId, day, count: next }]),
      },
    );
    if (!response.ok) throw new Error('Usage write failed');
    return next;
  } catch {
    throw new Error('Usage write failed');
  }
}

/* ------------------------------------------------------------------------- */
/* Shares                                                                    */
/* ------------------------------------------------------------------------- */

interface ShareRow {
  id?: unknown;
  owner_id?: unknown;
  conversation_id?: unknown;
  title?: unknown;
  token?: unknown;
  created_at?: unknown;
  revoked_at?: unknown;
}

function toShare(row: ShareRow): Share | null {
  if (
    typeof row.id !== 'string' ||
    typeof row.owner_id !== 'string' ||
    typeof row.conversation_id !== 'string' ||
    typeof row.token !== 'string'
  ) {
    return null;
  }
  return {
    id: row.id,
    ownerId: row.owner_id,
    conversationId: row.conversation_id,
    title: typeof row.title === 'string' ? row.title : null,
    token: row.token,
    createdAt: typeof row.created_at === 'string' ? row.created_at : new Date().toISOString(),
    revokedAt: typeof row.revoked_at === 'string' ? row.revoked_at : null,
  };
}

function newToken(): string {
  return randomBytes(32).toString('base64url');
}

export async function createShare(
  ownerId: string,
  conversationId: string,
  title: string | null,
): Promise<Share> {
  const config = supabaseConfig();
  const token = newToken();
  const now = new Date().toISOString();
  if (!config) {
    const share: Share = {
      id: randomUUID(),
      ownerId,
      conversationId,
      title,
      token,
      createdAt: now,
      revokedAt: null,
    };
    memoryShares.set(token, share);
    return share;
  }
  try {
    const response = await fetch(`${config.url}/rest/v1/shared_links`, {
      method: 'POST',
      headers: {
        ...serviceHeaders(config.key),
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
      },
      body: JSON.stringify([
        { owner_id: ownerId, conversation_id: conversationId, title, token },
      ]),
    });
    if (!response.ok) throw new Error('Share write failed');
    const rows = (await response.json()) as ShareRow[];
    const created = Array.isArray(rows) ? toShare(rows[0] ?? {}) : null;
    if (!created) throw new Error('Share write failed');
    return created;
  } catch {
    throw new Error('Share write failed');
  }
}

export async function getShareByToken(token: string): Promise<Share | null> {
  const config = supabaseConfig();
  if (!config) {
    const hit = memoryShares.get(token);
    return hit ? { ...hit } : null;
  }
  try {
    const response = await fetch(
      `${config.url}/rest/v1/shared_links?token=eq.${encodeURIComponent(
        token,
      )}&select=id,owner_id,conversation_id,title,token,created_at,revoked_at&limit=1`,
      { headers: serviceHeaders(config.key), cache: 'no-store' },
    );
    if (!response.ok) throw new Error('Share read failed');
    const rows = (await response.json()) as ShareRow[];
    const row = Array.isArray(rows) ? rows[0] : undefined;
    return row ? toShare(row) : null;
  } catch {
    throw new Error('Share read failed');
  }
}

export async function listShares(ownerId: string): Promise<Share[]> {
  const config = supabaseConfig();
  if (!config) {
    return [...memoryShares.values()]
      .filter((s) => s.ownerId === ownerId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  try {
    const response = await fetch(
      `${config.url}/rest/v1/shared_links?owner_id=${encodeURIComponent(
        encodeFilter(ownerId),
      )}&select=id,owner_id,conversation_id,title,token,created_at,revoked_at&order=created_at.asc&limit=500`,
      { headers: serviceHeaders(config.key), cache: 'no-store' },
    );
    if (!response.ok) throw new Error('Share read failed');
    const rows = (await response.json()) as ShareRow[];
    if (!Array.isArray(rows)) throw new Error('Share read failed');
    return rows
      .map(toShare)
      .filter((s): s is Share => s !== null && s.ownerId === ownerId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  } catch {
    throw new Error('Share read failed');
  }
}

export async function revokeShare(ownerId: string, id: string): Promise<boolean> {
  const config = supabaseConfig();
  const now = new Date().toISOString();
  if (!config) {
    for (const share of memoryShares.values()) {
      if (share.id === id && share.ownerId === ownerId) {
        share.revokedAt = now;
        return true;
      }
    }
    return false;
  }
  try {
    const response = await fetch(
      `${config.url}/rest/v1/shared_links?id=${encodeURIComponent(
        encodeFilter(id),
      )}&owner_id=${encodeURIComponent(encodeFilter(ownerId))}`,
      {
        method: 'PATCH',
        headers: { ...serviceHeaders(config.key), 'Content-Type': 'application/json' },
        body: JSON.stringify({ revoked_at: now }),
      },
    );
    return response.ok;
  } catch {
    return false;
  }
}

export async function revokeAllShares(ownerId: string): Promise<number> {
  const config = supabaseConfig();
  const now = new Date().toISOString();
  if (!config) {
    let count = 0;
    for (const share of memoryShares.values()) {
      if (share.ownerId === ownerId && !share.revokedAt) {
        share.revokedAt = now;
        count += 1;
      }
    }
    return count;
  }
  try {
    const existing = await listShares(ownerId);
    const active = existing.filter((s) => !s.revokedAt);
    for (const share of active) {
      await revokeShare(ownerId, share.id);
    }
    return active.length;
  } catch {
    return 0;
  }
}

export function isSettingsSupabaseConfigured(): boolean {
  return isSupabaseConfigured();
}

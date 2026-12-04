/**
 * Mid-flight steering storage for Deep Research runs.
 *
 * Steering signals (banDomain / addHint / skipBranch / stopEarly) are written by
 * `/api/research/[runId]/steer` and polled by the running engine between hops.
 * Because serverless instances are ephemeral, the store is Redis-backed (Upstash
 * REST, same credentials as the rate limiter) when `UPSTASH_REDIS_REST_URL` and
 * `UPSTASH_REDIS_REST_TOKEN` are configured, and falls back to a per-process
 * in-memory map in local development and tests.
 *
 * Every run record carries its owner id so steering is strictly scoped to the
 * request owner, and every key carries a TTL so abandoned runs clean themselves
 * up without a sweeper process.
 */
import { getUpstashConfig, type UpstashConfig } from '@/lib/ai/rate-limit';
import type { SteeringAction, SteeringSignal } from '@/types/deep-research';
import { randomUUID } from 'node:crypto';

/** Runs live at most this long; every Redis key and memory entry expires after it. */
export const STEERING_RUN_TTL_MS = 15 * 60_000;
/** Hard cap on queued signals per run so a client cannot bloat the record. */
export const STEERING_SIGNAL_CAP = 50;
const KEY_PREFIX = 'kavora:steer:';

export interface SteeringRunRecord {
  runId: string;
  ownerId: string;
  query: string;
  createdAt: string;
  /** Epoch milliseconds after which the record is considered expired. */
  expiresAt: number;
  /** Signals queued by the user, not yet consumed by the engine. */
  signals: SteeringSignal[];
}

export interface CreateSteeringRunInput {
  runId: string;
  ownerId: string;
  query: string;
}

export interface SteeringStore {
  create(input: CreateSteeringRunInput): Promise<SteeringRunRecord>;
  get(runId: string): Promise<SteeringRunRecord | null>;
  /** Append a signal. Returns null when the run does not exist (or expired). */
  push(runId: string, signal: SteeringAction): Promise<SteeringRunRecord | null>;
  /** Atomically drain pending signals (returned and cleared). Null when the run is gone. */
  take(runId: string): Promise<SteeringSignal[] | null>;
  delete(runId: string): Promise<void>;
}

function isSteeringSignal(value: unknown): value is SteeringSignal {
  if (typeof value !== 'object' || value === null) return false;
  const signal = value as Record<string, unknown>;
  if (typeof signal.id !== 'string' || typeof signal.receivedAt !== 'string') return false;
  switch (signal.action) {
    case 'banDomain':
      return typeof signal.domain === 'string' && signal.domain.length > 0 && signal.domain.length <= 253;
    case 'addHint':
      return typeof signal.hint === 'string' && signal.hint.length > 0 && signal.hint.length <= 280;
    case 'skipBranch':
      return typeof signal.subQueryId === 'string' && signal.subQueryId.length > 0 && signal.subQueryId.length <= 64;
    case 'stopEarly':
      return true;
    default:
      return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseRunRecord(raw: unknown): SteeringRunRecord | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.runId !== 'string' || typeof raw.ownerId !== 'string') return null;
  if (typeof raw.query !== 'string' || typeof raw.createdAt !== 'string') return null;
  if (typeof raw.expiresAt !== 'number' || !Number.isFinite(raw.expiresAt)) return null;
  const signals = Array.isArray(raw.signals) ? raw.signals.filter(isSteeringSignal) : [];
  return {
    runId: raw.runId,
    ownerId: raw.ownerId,
    query: raw.query,
    createdAt: raw.createdAt,
    expiresAt: raw.expiresAt,
    signals: signals.slice(-STEERING_SIGNAL_CAP),
  };
}

function newSignal(input: SteeringAction, now: () => number): SteeringSignal {
  return {
    ...input,
    id: randomUUID(),
    receivedAt: new Date(now()).toISOString(),
  };
}

/** In-memory fallback for local dev and tests. Entries expire lazily on access. */
export function createMemorySteeringStore(deps: { now?: () => number } = {}): SteeringStore {
  const now = deps.now ?? Date.now;
  const records = new Map<string, SteeringRunRecord>();

  const purgeExpired = () => {
    const cutoff = now();
    for (const [key, record] of records) {
      if (record.expiresAt <= cutoff) records.delete(key);
    }
  };

  return {
    async create(input) {
      purgeExpired();
      const record: SteeringRunRecord = {
        ...input,
        createdAt: new Date(now()).toISOString(),
        expiresAt: now() + STEERING_RUN_TTL_MS,
        signals: [],
      };
      records.set(record.runId, record);
      return { ...record, signals: [] };
    },
    async get(runId) {
      purgeExpired();
      const record = records.get(runId);
      return record ? { ...record, signals: [...record.signals] } : null;
    },
    async push(runId, signal) {
      purgeExpired();
      const record = records.get(runId);
      if (!record) return null;
      const queued = newSignal(signal, now);
      record.signals = [...record.signals, queued].slice(-STEERING_SIGNAL_CAP);
      return { ...record, signals: [...record.signals] };
    },
    async take(runId) {
      purgeExpired();
      const record = records.get(runId);
      if (!record) return null;
      const signals = record.signals;
      record.signals = [];
      return signals;
    },
    async delete(runId) {
      records.delete(runId);
    },
  };
}

/** Redis (Upstash REST) adapter. Every record is stored under a TTL'd key. */
export function createRedisSteeringStore(
  config: UpstashConfig,
  deps: { now?: () => number; fetchImpl?: typeof fetch } = {},
): SteeringStore {
  const now = deps.now ?? Date.now;
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const keyFor = (runId: string) => `${KEY_PREFIX}${encodeURIComponent(runId)}`;

  const command = async (args: string[]): Promise<unknown> => {
    const response = await fetchImpl(config.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
      cache: 'no-store',
    });
    if (!response.ok) {
      throw new Error(`Upstash steering store request failed (HTTP ${response.status}).`);
    }
    const payload: unknown = await response.json();
    const single = Array.isArray(payload) ? (payload[0] as { result?: unknown } | undefined) : (payload as { result?: unknown });
    return single && typeof single === 'object' ? single.result : undefined;
  };

  const read = async (runId: string): Promise<SteeringRunRecord | null> => {
    const result = await command(['GET', keyFor(runId)]);
    if (typeof result !== 'string' || result.length === 0) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(result);
    } catch {
      return null;
    }
    const record = parseRunRecord(parsed);
    if (!record) return null;
    if (record.expiresAt <= now()) {
      // Lazily drop expired runs even if Redis has not evicted the key yet.
      await command(['DEL', keyFor(runId)]).catch(() => undefined);
      return null;
    }
    return record;
  };

  const write = async (record: SteeringRunRecord): Promise<void> => {
    const ttl = Math.max(1_000, record.expiresAt - now());
    await command(['SET', keyFor(record.runId), JSON.stringify(record), 'PX', String(ttl)]);
  };

  // Both mutations run entirely inside Redis. The expiry check, queue update,
  // bounded cap, and TTL-preserving write therefore share one atomic script.
  const pushScript = `
    -- KAVORA_ATOMIC_PUSH
    local raw = redis.call('GET', KEYS[1])
    if not raw then return nil end
    local record = cjson.decode(raw)
    local now = tonumber(ARGV[3])
    if record.expiresAt <= now then redis.call('DEL', KEYS[1]); return nil end
    table.insert(record.signals, cjson.decode(ARGV[1]))
    local cap = tonumber(ARGV[2])
    while #record.signals > cap do table.remove(record.signals, 1) end
    local encoded = cjson.encode(record)
    redis.call('SET', KEYS[1], encoded, 'PX', math.max(1000, record.expiresAt - now))
    return encoded
  `;
  const takeScript = `
    -- KAVORA_ATOMIC_TAKE
    local raw = redis.call('GET', KEYS[1])
    if not raw then return nil end
    local record = cjson.decode(raw)
    local now = tonumber(ARGV[1])
    if record.expiresAt <= now then redis.call('DEL', KEYS[1]); return nil end
    local signals = record.signals
    record.signals = {}
    local encoded = cjson.encode(record)
    redis.call('SET', KEYS[1], encoded, 'PX', math.max(1000, record.expiresAt - now))
    return cjson.encode(signals)
  `;

  return {
    async create(input) {
      const record: SteeringRunRecord = {
        ...input,
        createdAt: new Date(now()).toISOString(),
        expiresAt: now() + STEERING_RUN_TTL_MS,
        signals: [],
      };
      await write(record);
      return { ...record, signals: [] };
    },
    get: read,
    async push(runId, signal) {
      const result = await command([
        'EVAL', pushScript, '1', keyFor(runId), JSON.stringify(newSignal(signal, now)),
        String(STEERING_SIGNAL_CAP), String(now()),
      ]);
      if (result === null || result === undefined) return null;
      if (typeof result !== 'string') throw new Error('Malformed atomic steering response.');
      let parsed: unknown;
      try { parsed = JSON.parse(result); } catch { throw new Error('Malformed atomic steering response.'); }
      const record = parseRunRecord(parsed);
      if (!record || record.runId !== runId) throw new Error('Malformed atomic steering record.');
      return record;
    },
    async take(runId) {
      const result = await command(['EVAL', takeScript, '1', keyFor(runId), String(now())]);
      if (result === null || result === undefined) return null;
      if (typeof result !== 'string') throw new Error('Malformed atomic steering response.');
      let parsed: unknown;
      try { parsed = JSON.parse(result); } catch { throw new Error('Malformed atomic steering response.'); }
      if (!Array.isArray(parsed) || parsed.length > STEERING_SIGNAL_CAP || !parsed.every(isSteeringSignal)) {
        throw new Error('Malformed atomic steering signals.');
      }
      return parsed;
    },
    async delete(runId) {
      await command(['DEL', keyFor(runId)]).catch(() => undefined);
    },
  };
}

let cachedStore: SteeringStore | null = null;

/**
 * Resolve the process-wide store: Redis when UPSTASH_REDIS_REST_URL/TOKEN are
 * configured, otherwise the in-memory fallback.
 */
export function getSteeringStore(): SteeringStore {
  if (cachedStore) return cachedStore;
  const config = getUpstashConfig();
  cachedStore = config ? createRedisSteeringStore(config) : createMemorySteeringStore();
  return cachedStore;
}

/** Override or clear the cached store (tests). Pass null to restore the env-based default. */
export function setSteeringStoreForTests(store: SteeringStore | null): void {
  cachedStore = store;
}

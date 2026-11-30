import {
  normalizeUXFrictionEvent,
  sanitizeUXRoutePath,
  sanitizeUXSelector,
  type UXFrictionEvent,
  type UXFrictionEventType,
  type UXFrictionSelector,
  type UXViewportBucket,
} from '@/lib/telemetry/ux-friction';

const TABLE_NAME = 'kavora_ux_friction_hotspots';
const RECORD_RPC = 'kavora_record_ux_friction';
const PAGE_SIZE = 500;
const MAX_STORAGE_ROWS = 5_000;
const MAX_REPORT_HOTSPOTS = 25;
const MAX_COUNTER = Number.MAX_SAFE_INTEGER;

interface UXFrictionAggregate {
  type: UXFrictionEventType;
  routePath: string;
  selector: UXFrictionSelector;
  viewport: UXViewportBucket;
  eventCount: number;
  interactionCount: number;
  totalLatencyMs: number;
  maxLatencyMs: number;
}

export interface UXFrictionHotspot extends UXFrictionAggregate {
  severityScore: number;
}

interface SupabaseConfig {
  url: string;
  serviceRoleKey: string;
}

const inMemoryAggregates = new Map<string, UXFrictionAggregate>();

function getSupabaseConfig(): SupabaseConfig | null {
  const url = (
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || process.env.SUPABASE_URL?.trim() || ''
  ).replace(/\/+$/, '');
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? '';
  return url && serviceRoleKey ? { url, serviceRoleKey } : null;
}

function aggregateKey(event: Pick<UXFrictionEvent, 'type' | 'routePath' | 'selector' | 'viewport'>): string {
  return JSON.stringify([event.type, event.routePath, event.selector, event.viewport]);
}

function boundedAdd(left: number, right: number): number {
  return Math.min(MAX_COUNTER, left + right);
}

function addToMemory(event: UXFrictionEvent): void {
  const key = aggregateKey(event);
  const current = inMemoryAggregates.get(key);
  if (current) {
    current.eventCount = boundedAdd(current.eventCount, 1);
    current.interactionCount = boundedAdd(current.interactionCount, event.count);
    const latency = event.latencyMs ?? 0;
    current.totalLatencyMs = boundedAdd(current.totalLatencyMs, latency);
    current.maxLatencyMs = Math.max(current.maxLatencyMs, latency);
    return;
  }

  // All dimensions are allowlisted, but retain a hard bound as defense in
  // depth if the schema is expanded in the future.
  if (inMemoryAggregates.size >= MAX_STORAGE_ROWS) {
    const oldestKey = inMemoryAggregates.keys().next().value;
    if (oldestKey !== undefined) inMemoryAggregates.delete(oldestKey);
  }
  inMemoryAggregates.set(key, {
    type: event.type,
    routePath: event.routePath,
    selector: event.selector,
    viewport: event.viewport,
    eventCount: 1,
    interactionCount: event.count,
    totalLatencyMs: event.latencyMs ?? 0,
    maxLatencyMs: event.latencyMs ?? 0,
  });
}

function authHeaders(config: SupabaseConfig): HeadersInit {
  return {
    apikey: config.serviceRoleKey,
    Authorization: `Bearer ${config.serviceRoleKey}`,
    'Content-Type': 'application/json',
  };
}

async function databaseFetch(url: URL | string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, {
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
      ...init,
    });
  } catch {
    throw new Error('UX friction storage is unavailable.');
  }
}

function storageUnavailable(): Error {
  return new Error('UX friction storage is unavailable.');
}

/** Store aggregates only; raw events and any unrecognized fields are discarded. */
export async function recordUXFrictionEvents(events: readonly UXFrictionEvent[]): Promise<void> {
  if (events.length === 0) return;
  const config = getSupabaseConfig();
  if (!config) {
    if (process.env.NODE_ENV === 'production') throw storageUnavailable();
    for (const event of events) addToMemory(event);
    return;
  }

  const url = `${config.url}/rest/v1/rpc/${RECORD_RPC}`;
  const response = await databaseFetch(url, {
    method: 'POST',
    headers: authHeaders(config),
    body: JSON.stringify({
      p_events: events.map((event) => ({
        event_type: event.type,
        route_path: event.routePath,
        selector: event.selector,
        viewport_bucket: event.viewport,
        event_count: 1,
        interaction_count: event.count,
        latency_ms: event.latencyMs ?? 0,
      })),
    }),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw storageUnavailable();
  }
  await response.body?.cancel().catch(() => undefined);
}

function parseCounter(value: unknown, minimum: number): number | null {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isSafeInteger(parsed) && parsed >= minimum && parsed <= MAX_COUNTER ? parsed : null;
}

function parseDatabaseAggregate(value: unknown): UXFrictionAggregate | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const normalized = normalizeUXFrictionEvent({
    type: row.event_type,
    routePath: row.route_path,
    selector: row.selector,
    viewport: row.viewport_bucket,
    count: 1,
    ...(row.event_type === 'latency_spike' ? { latencyMs: Number(row.max_latency_ms) } : {}),
  });
  if (!normalized) return null;
  const eventCount = parseCounter(row.event_count, 1);
  const interactionCount = parseCounter(row.interaction_count, 1);
  const totalLatencyMs = parseCounter(row.total_latency_ms, 0);
  const maxLatencyMs = parseCounter(row.max_latency_ms, 0);
  if (
    eventCount === null ||
    interactionCount === null ||
    totalLatencyMs === null ||
    maxLatencyMs === null ||
    maxLatencyMs > 120_000
  ) {
    return null;
  }
  return {
    type: normalized.type,
    routePath: sanitizeUXRoutePath(normalized.routePath),
    selector: sanitizeUXSelector(normalized.selector),
    viewport: normalized.viewport,
    eventCount,
    interactionCount,
    totalLatencyMs,
    maxLatencyMs,
  };
}

async function readDatabaseAggregates(config: SupabaseConfig): Promise<UXFrictionAggregate[]> {
  const aggregates: UXFrictionAggregate[] = [];
  for (let offset = 0; offset < MAX_STORAGE_ROWS; offset += PAGE_SIZE) {
    const url = new URL(`${config.url}/rest/v1/${TABLE_NAME}`);
    url.searchParams.set(
      'select',
      'event_type,route_path,selector,viewport_bucket,event_count,interaction_count,total_latency_ms,max_latency_ms',
    );
    url.searchParams.set('order', 'event_type.asc,route_path.asc,selector.asc,viewport_bucket.asc');
    url.searchParams.set('limit', String(PAGE_SIZE));
    url.searchParams.set('offset', String(offset));
    const response = await databaseFetch(url, { headers: authHeaders(config) });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw storageUnavailable();
    }

    let rows: unknown;
    try {
      rows = await response.json();
    } catch {
      throw storageUnavailable();
    }
    if (!Array.isArray(rows)) throw storageUnavailable();
    for (const row of rows) {
      const aggregate = parseDatabaseAggregate(row);
      if (aggregate) aggregates.push(aggregate);
    }
    if (rows.length < PAGE_SIZE) break;
  }
  return aggregates;
}

function severityScore(aggregate: UXFrictionAggregate): number {
  const weights: Record<UXFrictionEventType, number> = {
    rage_click: 5,
    dead_click: 4,
    latency_spike: 3,
    prompt_retry: 3,
  };
  const repeatedInteractionBonus = Math.min(
    20,
    Math.max(0, aggregate.interactionCount - aggregate.eventCount),
  );
  const latencyBonus = Math.min(20, Math.floor(aggregate.maxLatencyMs / 150));
  return Math.min(MAX_COUNTER, aggregate.eventCount * weights[aggregate.type] + repeatedInteractionBonus + latencyBonus);
}

function rankHotspots(aggregates: readonly UXFrictionAggregate[]): UXFrictionHotspot[] {
  return aggregates
    .map((aggregate) => ({ ...aggregate, severityScore: severityScore(aggregate) }))
    .sort(
      (left, right) =>
        right.severityScore - left.severityScore ||
        right.eventCount - left.eventCount ||
        left.routePath.localeCompare(right.routePath) ||
        left.selector.localeCompare(right.selector) ||
        left.type.localeCompare(right.type) ||
        left.viewport.localeCompare(right.viewport),
    )
    .slice(0, MAX_REPORT_HOTSPOTS);
}

/** Read a stable, privacy-safe ranked summary for diagnostics and automation. */
export async function getUXFrictionHotspots(): Promise<UXFrictionHotspot[]> {
  const config = getSupabaseConfig();
  if (!config && process.env.NODE_ENV === 'production') throw storageUnavailable();
  const aggregates = config
    ? await readDatabaseAggregates(config)
    : Array.from(inMemoryAggregates.values(), (aggregate) => ({ ...aggregate }));
  return rankHotspots(aggregates);
}

/** Test-only reset for the process-local fallback store. */
export function resetUXFrictionStore(): void {
  inMemoryAggregates.clear();
}

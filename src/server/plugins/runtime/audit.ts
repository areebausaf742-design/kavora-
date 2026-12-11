/**
 * Tool-execution audit log.
 *
 * Every step the DAG executor runs — success or failure (timeout, 401/403,
 * provider 5xx, cancellation, oversized output) — is written to
 * `public.kavora_plugin_connection_events` (append-only, credential-free
 * table created in `supabase/migrations/20261206120000_plugin_connections.sql`,
 * extended for tool events by `20261211003216_plugin_tool_execution_audit.sql`).
 *
 * Invariants:
 *  - Best-effort: a failed or hanging audit insert never fails the tool call,
 *    never throws out of the sink, and is bounded by `timeoutMs` (default 2 s)
 *    so audit persistence can never hang a chat turn.
 *  - Credential-free rows: only owner id, provider, connection id, event type,
 *    error code, tool name, duration and trace id. No tokens, no response
 *    bodies, no free-text upstream messages.
 *  - Credential-free logs: any diagnostic the insert emits is passed through
 *    `scrubLogFields`; the service-role key and any token-like value are
 *    masked even if a hostile error object tries to smuggle them.
 *  - Fails closed when Supabase is unconfigured: the sink becomes a no-op
 *    instead of guessing with an anon key.
 */
import type { ProviderId } from '@/server/plugins/contracts';
import { resolveSecureSupabaseUrl } from '@/server/supabase/url-policy';
import { scrubLogFields } from './redact';

const EVENTS_TABLE = 'kavora_plugin_connection_events';
const DEFAULT_TIMEOUT_MS = 2_000;

/** Providers allowed by the table's CHECK constraint. */
const ALLOWED_PROVIDERS: ReadonlySet<string> = new Set([
  'github',
  'supabase',
  'vercel',
  'linear',
  'figma',
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Matches the table's `error_code` CHECK (`^[A-Z0-9_]{1,64}$`). */
const ERROR_CODE_RE = /^[A-Z0-9_]{1,64}$/;
/** Matches the append-only table's `event_type` CHECK after the tool-audit migration. */
const EVENT_TYPES: ReadonlySet<string> = new Set(['tool_executed', 'tool_failed']);

export interface ToolExecutionAuditEvent {
  ownerId: string;
  providerId: ProviderId;
  connectionId?: string;
  stepId: string;
  toolName: string;
  traceId: string;
  ok: boolean;
  durationMs: number;
  attempts: number;
  /** Structured error code (e.g. TIMEOUT, PROVIDER_AUTH, INSUFFICIENT_SCOPE). */
  errorCode?: string;
}

export type ToolExecutionAuditSink = (event: ToolExecutionAuditEvent) => void | Promise<void>;

/** Bound a string to a column CHECK without ever storing raw upstream text. */
function boundText(value: string | undefined, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[^\w.:/-]/g, '').slice(0, maxLength);
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Project an event onto the table's columns, or return `null` when the event
 * cannot be represented safely (non-UUID owner, unknown provider). Silently
 * dropping is intentional: a malformed identity must never reach Postgres,
 * and it must never be echoed into logs either.
 */
export function buildToolExecutionAuditRow(
  event: ToolExecutionAuditEvent,
): Record<string, unknown> | null {
  if (!UUID_RE.test(event.ownerId)) return null;
  if (!ALLOWED_PROVIDERS.has(event.providerId)) return null;

  const eventType = event.ok ? 'tool_executed' : 'tool_failed';
  if (!EVENT_TYPES.has(eventType)) return null;

  const errorCode = event.ok
    ? null
    : ERROR_CODE_RE.test(event.errorCode ?? '')
      ? (event.errorCode as string)
      : 'TOOL_EXECUTION_FAILED';

  const durationMs =
    Number.isFinite(event.durationMs) && event.durationMs >= 0
      ? Math.min(Math.floor(event.durationMs), 3_600_000)
      : null;

  return {
    owner_id: event.ownerId,
    provider: event.providerId,
    connection_id:
      typeof event.connectionId === 'string' && UUID_RE.test(event.connectionId)
        ? event.connectionId
        : null,
    event_type: eventType,
    ...(errorCode ? { error_code: errorCode } : {}),
    tool_name: boundText(event.toolName, 128),
    duration_ms: durationMs,
    trace_id: boundText(event.traceId, 64),
  };
}

export interface ToolExecutionAuditorOptions {
  /** Environment source; defaults to `process.env` (read per call, live). */
  env?: Record<string, string | undefined>;
  /** Injectable fetch for tests. */
  fetchImpl?: typeof fetch;
  /** Per-insert deadline. Must stay well below one chat turn's budget. */
  timeoutMs?: number;
  /** In-flight insert cap; excess best-effort events are dropped, never queued. */
  maxConcurrent?: number;
}

/**
 * Build the default audit sink: a bounded, best-effort PostgREST insert with
 * the service-role key (the table has zero anon/authenticated grants).
 */
export function createToolExecutionAuditor(
  options: ToolExecutionAuditorOptions = {},
): ToolExecutionAuditSink {
  const env = options.env ?? process.env;
  const fetchImpl: typeof fetch =
    options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : DEFAULT_TIMEOUT_MS;

  const maxConcurrent =
    typeof options.maxConcurrent === 'number' && Number.isFinite(options.maxConcurrent)
      ? Math.max(1, Math.min(64, Math.floor(options.maxConcurrent)))
      : 8;
  let active = 0;
  let capacityReported = false;

  return async (event) => {
    const row = buildToolExecutionAuditRow(event);
    const url = resolveSecureSupabaseUrl(env);
    const key = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
    if (!row || !url || !key) return;
    if (active >= maxConcurrent) {
      if (!capacityReported) console.error('[plugins.audit] capacity_reached');
      capacityReported = true;
      return;
    }
    active++;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A non-cooperative injected client may ignore AbortSignal. Bound the
    // producer separately, but retain its admission slot until the network
    // operation really settles, so repeated timeouts cannot grow zombie work.
    const delivery = (async () => {
      try {
        const response = await fetchImpl(`${url}/rest/v1/${EVENTS_TABLE}`, {
          method: 'POST',
          headers: {
            apikey: key,
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json',
            Prefer: 'return=minimal',
          },
          body: JSON.stringify([row]),
          cache: 'no-store',
          redirect: 'error',
          signal: controller.signal,
        });
        void response.body?.cancel().catch(() => {});
        if (!response.ok)
          console.error(
            '[plugins.audit] tool_execution_event_rejected',
            scrubLogFields({ httpStatus: response.status }),
          );
      } catch {
        // Even Error.name can be provider-controlled/contain opaque secrets.
        console.error('[plugins.audit] tool_execution_event_failed', {
          timedOut: controller.signal.aborted,
        });
      } finally {
        active--;
        capacityReported = false;
      }
    })();
    try {
      await Promise.race([
        delivery,
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            controller.abort();
            resolve();
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}

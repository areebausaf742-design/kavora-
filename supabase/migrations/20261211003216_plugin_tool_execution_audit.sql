-- Additive migration: extend the append-only, credential-free plugin audit log
-- (public.kavora_plugin_connection_events) with per-tool-execution outcomes
-- written by the runtime DAG executor (src/server/plugins/runtime/audit.ts).
--
-- Security posture (unchanged from 20261206120000_plugin_connections.sql):
--   * Zero plaintext secrets: rows carry only owner/provider/connection ids,
--     event type, structured error code, tool name, duration and trace id.
--     No token, response body, or free-text upstream message is ever stored.
--   * Enabled AND FORCED Row Level Security stays in force; this migration
--     adds no grants of any kind (service_role already holds
--     select/insert/delete; UPDATE remains withheld — append-only).
--   * Zero PUBLIC / anon / authenticated grants; no SECURITY DEFINER.
--   * Strictly additive: no tables dropped, no existing rows rewritten.

begin;

-- 1. Allow the two tool-execution event types alongside the existing
--    connection-lifecycle types. Existing rows remain valid (the constraint
--    only widens).
alter table public.kavora_plugin_connection_events
  drop constraint if exists kavora_plugin_connection_events_type_chk;

alter table public.kavora_plugin_connection_events
  add constraint kavora_plugin_connection_events_type_chk check (
    event_type in (
      'oauth_started',
      'connected',
      'reconnected',
      'refreshed',
      'refresh_failed',
      'expired',
      'revoked',
      'disconnected',
      'oauth_failed',
      'oauth_replayed',
      'tool_executed',
      'tool_failed'
    )
  );

-- 2. Bounded, nullable execution columns (null for all pre-existing rows and
--    for connection-lifecycle rows).
alter table public.kavora_plugin_connection_events
  add column if not exists tool_name text,
  add column if not exists duration_ms integer,
  add column if not exists trace_id text;

alter table public.kavora_plugin_connection_events
  add constraint kavora_plugin_connection_events_tool_name_chk check (
    tool_name is null or char_length(tool_name) between 1 and 128
  );

alter table public.kavora_plugin_connection_events
  add constraint kavora_plugin_connection_events_duration_chk check (
    duration_ms is null or (duration_ms >= 0 and duration_ms <= 3600000)
  );

alter table public.kavora_plugin_connection_events
  add constraint kavora_plugin_connection_events_trace_id_chk check (
    trace_id is null or char_length(trace_id) between 1 and 64
  );

-- 3. Lookup index for per-provider execution audits (owner_id index already
--    exists from the base migration).
create index if not exists kavora_plugin_connection_events_provider_created_idx
  on public.kavora_plugin_connection_events (provider, created_at desc);

comment on column public.kavora_plugin_connection_events.tool_name is
  'Tool that executed (e.g. repos.get). Structured identifier only, never upstream text.';
comment on column public.kavora_plugin_connection_events.duration_ms is
  'Observed wall-clock duration of the tool execution attempt.';
comment on column public.kavora_plugin_connection_events.trace_id is
  'Runtime trace id (plg_...) correlating the row with execution events.';

comment on table public.kavora_plugin_connection_events is
  'Append-only, credential-free audit log of plugin connection lifecycle and tool execution events.';

commit;

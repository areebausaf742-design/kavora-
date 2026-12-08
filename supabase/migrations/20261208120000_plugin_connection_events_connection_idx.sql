-- Support the connection_id foreign key's ON DELETE SET NULL lookup without
-- scanning all audit events when a connection is deleted. This is additive;
-- no rows, grants, policies, or existing indexes are changed.
-- A regular index build blocks writes to this table while it runs. Bound both
-- lock acquisition and build time so a busy or large table fails safely;
-- deploy during a quiet window and retry if either timeout is reached.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create index if not exists kavora_plugin_connection_events_connection_id_idx
  on public.kavora_plugin_connection_events (connection_id);

commit;

-- Mirror the production reliability hardening applied on 2026-12-05.
-- This migration restores an existing telemetry route, tightens privileges and
-- policies, and bounds existing RPC execution. It adds no product feature.

begin;

-- Event-trigger and trigger helpers are database internals, not API RPCs.
-- Only projects that installed Supabase's optional event-trigger helper have
-- this function. Its absence must not block clean migration replay.
do $$ begin
  if to_regprocedure('public.rls_auto_enable()') is not null then
    revoke all on function public.rls_auto_enable() from public, anon, authenticated, service_role;
    grant execute on function public.rls_auto_enable() to postgres;
  end if;
end $$;
revoke all on function public.set_user_settings_updated_at() from public, anon, authenticated, service_role;
grant execute on function public.set_user_settings_updated_at() to postgres;

-- Remove the permissive policy left by the original public MVP schema.
drop policy if exists kavora_public_access on public.kavora_rag_documents;

-- Evaluate auth.uid() once per statement rather than once per row.
alter policy memories_select_own on public.memories
  using ((select auth.uid())::text = owner_id);
alter policy memories_insert_own on public.memories
  with check ((select auth.uid())::text = owner_id);
alter policy memories_update_own on public.memories
  using ((select auth.uid())::text = owner_id)
  with check ((select auth.uid())::text = owner_id);
alter policy memories_delete_own on public.memories
  using ((select auth.uid())::text = owner_id);

alter policy shared_links_select_own on public.shared_links
  using ((select auth.uid())::text = owner_id);
alter policy shared_links_insert_own on public.shared_links
  with check ((select auth.uid())::text = owner_id);
alter policy shared_links_update_own on public.shared_links
  using ((select auth.uid())::text = owner_id)
  with check ((select auth.uid())::text = owner_id);
alter policy shared_links_delete_own on public.shared_links
  using ((select auth.uid())::text = owner_id);

alter policy usage_daily_select_own on public.usage_daily
  using ((select auth.uid())::text = owner_id);
alter policy usage_daily_insert_own on public.usage_daily
  with check ((select auth.uid())::text = owner_id);
alter policy usage_daily_update_own on public.usage_daily
  using ((select auth.uid())::text = owner_id)
  with check ((select auth.uid())::text = owner_id);
alter policy usage_daily_delete_own on public.usage_daily
  using ((select auth.uid())::text = owner_id);

alter policy user_settings_select_owner on public.user_settings
  using ((select auth.uid())::text = owner_id);
alter policy user_settings_insert_owner on public.user_settings
  with check ((select auth.uid())::text = owner_id);
alter policy user_settings_update_owner on public.user_settings
  using ((select auth.uid())::text = owner_id)
  with check ((select auth.uid())::text = owner_id);
alter policy user_settings_delete_owner on public.user_settings
  using ((select auth.uid())::text = owner_id);

-- Authenticated callers keep only the operations used by current routes.
-- RLS remains the row-ownership boundary.
revoke all on table public.memories, public.shared_links, public.usage_daily from anon;
revoke all on table public.memories, public.shared_links, public.usage_daily from authenticated;
grant select, insert, update, delete on table public.memories, public.shared_links, public.usage_daily to authenticated;

-- Restore the existing aggregate telemetry route's database dependency.
create table if not exists public.kavora_ux_friction_hotspots (
  event_type text not null,
  route_path text not null,
  selector text not null,
  viewport_bucket text not null,
  event_count bigint not null default 0 check (event_count >= 0),
  interaction_count bigint not null default 0 check (interaction_count >= 0),
  total_latency_ms bigint not null default 0 check (total_latency_ms >= 0),
  max_latency_ms integer not null default 0 check (max_latency_ms >= 0),
  primary key (event_type, route_path, selector, viewport_bucket)
);
alter table public.kavora_ux_friction_hotspots enable row level security;
alter table public.kavora_ux_friction_hotspots force row level security;
revoke all on table public.kavora_ux_friction_hotspots from public, anon, authenticated;
grant select, insert, update on table public.kavora_ux_friction_hotspots to service_role;

create or replace function public.kavora_record_ux_friction(p_events jsonb)
returns void
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
begin
  if jsonb_typeof(p_events) <> 'array' then
    raise exception 'events must be an array' using errcode = '22023';
  end if;
  if jsonb_array_length(p_events) > 100 then
    raise exception 'too many events' using errcode = '22023';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(p_events) as e(value)
    where jsonb_typeof(value) <> 'object'
       or coalesce(value->>'event_type', '') = ''
       or coalesce(value->>'route_path', '') = ''
       or coalesce(value->>'selector', '') = ''
       or coalesce(value->>'viewport_bucket', '') = ''
       or char_length(value->>'event_type') > 64
       or char_length(value->>'route_path') > 512
       or char_length(value->>'selector') > 512
       or char_length(value->>'viewport_bucket') > 32
       or coalesce(value->>'interaction_count', '') !~ '^[0-9]{1,9}$'
       or coalesce(value->>'latency_ms', '') !~ '^[0-9]{1,9}$'
  ) then
    raise exception 'invalid event payload' using errcode = '22023';
  end if;

  insert into public.kavora_ux_friction_hotspots
    (event_type, route_path, selector, viewport_bucket, event_count, interaction_count, total_latency_ms, max_latency_ms)
  select
    e.value->>'event_type',
    e.value->>'route_path',
    e.value->>'selector',
    e.value->>'viewport_bucket',
    count(*)::bigint,
    sum((e.value->>'interaction_count')::bigint),
    sum((e.value->>'latency_ms')::bigint),
    max((e.value->>'latency_ms')::integer)
  from jsonb_array_elements(p_events) as e(value)
  group by 1, 2, 3, 4
  on conflict (event_type, route_path, selector, viewport_bucket) do update set
    event_count = least(9007199254740991::bigint, public.kavora_ux_friction_hotspots.event_count + excluded.event_count),
    interaction_count = least(9007199254740991::bigint, public.kavora_ux_friction_hotspots.interaction_count + excluded.interaction_count),
    total_latency_ms = least(9007199254740991::bigint, public.kavora_ux_friction_hotspots.total_latency_ms + excluded.total_latency_ms),
    max_latency_ms = greatest(public.kavora_ux_friction_hotspots.max_latency_ms, excluded.max_latency_ms);
end;
$$;
revoke all on function public.kavora_record_ux_friction(jsonb) from public, anon, authenticated;
grant execute on function public.kavora_record_ux_friction(jsonb) to service_role;

-- Fail predictably under contention rather than occupying a connection forever.
alter function public.kavora_replace_thread_records(text, text, bigint, jsonb, jsonb, jsonb)
  set statement_timeout = '8s';
alter function public.kavora_replace_thread_records(text, text, bigint, jsonb, jsonb, jsonb)
  set lock_timeout = '3s';
alter function public.kavora_replace_rag_documents(text, jsonb)
  set statement_timeout = '8s';
alter function public.kavora_replace_rag_documents(text, jsonb)
  set lock_timeout = '3s';
alter function public.kavora_delete_rag_documents(text, jsonb)
  set statement_timeout = '8s';
alter function public.kavora_delete_rag_documents(text, jsonb)
  set lock_timeout = '3s';
alter function public.kavora_delete_owner_data(text, text, uuid)
  set statement_timeout = '8s';
alter function public.kavora_delete_owner_data(text, text, uuid)
  set lock_timeout = '3s';
alter function public.kavora_record_ux_friction(jsonb)
  set statement_timeout = '3s';
alter function public.kavora_record_ux_friction(jsonb)
  set lock_timeout = '1s';

commit;

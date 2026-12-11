-- Security & performance audit remediation (2026-12-08).
-- Addresses audit findings 1-4 without changing any API route:
--   1. B-tree index on kavora_plugin_connection_events(connection_id).
--   2. user_settings RLS policies strictly check auth.uid() = user_id;
--      the dual-ownership owner_id check is removed from every policy.
--   3. Foreign key user_settings.user_id -> auth.users(id) ON DELETE CASCADE,
--      NOT VALID: retain orphaned rows for explicit operator review.
--   4. Automatic cleanup of expired/consumed kavora_plugin_oauth_states rows
--      via pg_cron (the purge function already exists; this schedules it).
-- Every statement is idempotent and safe to re-run.

begin;
set local lock_timeout = '2s';
set local statement_timeout = '30s';

-- ---------------------------------------------------------------------------
-- 1. Missing index: kavora_plugin_connection_events(connection_id)
-- ---------------------------------------------------------------------------
-- Already created by 20261208120000_plugin_connection_events_connection_idx.sql;
-- re-asserted here idempotently so the audit requirement holds even if that
-- migration is ever skipped. Supports the connection_id foreign key's
-- ON DELETE SET NULL lookup without scanning all audit events.
create index if not exists kavora_plugin_connection_events_connection_id_idx
  on public.kavora_plugin_connection_events (connection_id);

-- ---------------------------------------------------------------------------
-- 2. user_settings RLS: strict auth.uid() = user_id only
-- ---------------------------------------------------------------------------
-- The previous policies allowed access when EITHER the UUID user_id matched
-- OR the text owner_id matched (auth.uid()::text = owner_id). A second,
-- text-typed identity column is a security risk: any row whose owner_id text
-- happens to equal a caller's uid string becomes reachable through it.
-- Collapse every policy to the single UUID identity column. The owner_id
-- column itself is retained (API routes still write it) but no longer
-- participates in access control. auth.uid() is wrapped in a scalar subquery
-- so it is evaluated once per statement instead of once per row.
alter table public.user_settings force row level security;

drop policy if exists user_settings_select_own on public.user_settings;
drop policy if exists user_settings_insert_own on public.user_settings;
drop policy if exists user_settings_update_own on public.user_settings;
drop policy if exists user_settings_delete_own on public.user_settings;
-- Defensive drops for the pre-cleanup policy names.
drop policy if exists user_settings_select_owner on public.user_settings;
drop policy if exists user_settings_insert_owner on public.user_settings;
drop policy if exists user_settings_update_owner on public.user_settings;
drop policy if exists user_settings_delete_owner on public.user_settings;

create policy user_settings_select_own
  on public.user_settings
  as permissive
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy user_settings_insert_own
  on public.user_settings
  as permissive
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy user_settings_update_own
  on public.user_settings
  as permissive
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy user_settings_delete_own
  on public.user_settings
  as permissive
  for delete
  to authenticated
  using ((select auth.uid()) = user_id);

-- ---------------------------------------------------------------------------
-- 3. user_settings.user_id -> auth.users(id) ON DELETE CASCADE
-- ---------------------------------------------------------------------------
-- The foreign key was dropped by 20261130073309_settings_backend.sql. Retain
-- ALL existing rows. NOT VALID immediately rejects new dangling references
-- without scanning/erasing history. Operators review the read-only preflight,
-- export/remediate under their retention policy, then validate separately; see
-- docs/PRODUCTION_RUNBOOK.md and supabase/operations/validate_user_settings.sql.
do $$
declare
  v_orphans bigint;
begin
  if to_regclass('auth.users') is not null then
    select count(*) into v_orphans
      from public.user_settings as us
      where not exists (select 1 from auth.users as u where u.id = us.user_id);
    raise notice 'user_settings orphan rows retained for operator review: %', v_orphans;
    if not exists (
      select 1 from pg_constraint
      where conname = 'user_settings_user_id_fkey'
        and conrelid = 'public.user_settings'::regclass
    ) then
      alter table public.user_settings
        add constraint user_settings_user_id_fkey
        foreign key (user_id) references auth.users (id) on delete cascade not valid;
    end if;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Automatic OAuth state cleanup via pg_cron
-- ---------------------------------------------------------------------------
-- kavora_purge_expired_plugin_oauth_states already exists
-- (20261206120000_plugin_connections.sql); re-assert it idempotently so the
-- scheduled job never references a missing function, then schedule it to run
-- every 15 minutes with a 1-hour retention window. The schedule is only
-- created when pg_cron is available in the cluster, so Postgres instances
-- without pg_cron still apply this migration cleanly.
create or replace function public.kavora_purge_expired_plugin_oauth_states(
  p_retention interval default interval '1 hour'
)
returns integer
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_deleted integer;
begin
  delete from public.kavora_plugin_oauth_states
   where (consumed_at is not null and consumed_at < now() - p_retention)
      or (consumed_at is null and expires_at < now() - p_retention);
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.kavora_purge_expired_plugin_oauth_states(interval)
  from public, anon, authenticated;
grant execute on function public.kavora_purge_expired_plugin_oauth_states(interval)
  to service_role;
alter function public.kavora_purge_expired_plugin_oauth_states(interval)
  set statement_timeout = '5s';
alter function public.kavora_purge_expired_plugin_oauth_states(interval)
  set lock_timeout = '2s';

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;
    -- Replace any prior schedule with the same name, then (re)schedule.
    -- pg_cron versions differ on behaviour for a missing job name, so
    -- swallow errors and always proceed to schedule.
    begin
      perform cron.unschedule('kavora-purge-expired-plugin-oauth-states');
    exception when others then
      null;
    end;
    perform cron.schedule(
      'kavora-purge-expired-plugin-oauth-states',
      '*/15 * * * *',
      $cron$select public.kavora_purge_expired_plugin_oauth_states(interval '1 hour')$cron$
    );
  end if;
end;
$$;

commit;

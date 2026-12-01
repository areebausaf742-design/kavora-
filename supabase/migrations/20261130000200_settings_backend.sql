-- Kavora settings backend: owner-keyed settings, memories, usage, shared links.
-- Safe to run multiple times (idempotent). Existing user_settings rows are
-- preserved; new owner_id/settings columns are backfilled from user_id/data.

-- ---------------------------------------------------------------------------
-- user_settings: add owner_id (guest + user) and settings (alias of data)
-- ---------------------------------------------------------------------------
alter table public.user_settings
  add column if not exists owner_id text;

alter table public.user_settings
  add column if not exists settings jsonb;

-- Backfill new columns from legacy columns for existing rows.
update public.user_settings
  set owner_id = user_id::text
  where owner_id is null;

update public.user_settings
  set settings = data
  where settings is null;

create unique index if not exists user_settings_owner_id_uidx
  on public.user_settings (owner_id)
  where owner_id is not null;

create index if not exists user_settings_owner_id_idx
  on public.user_settings (owner_id);

-- Allow guest owner ids (random uuids not present in auth.users) to be stored
-- in user_id. The FK to auth.users is dropped idempotently; ownership is
-- enforced by RLS + application checks on owner_id.
do $$
begin
  if exists (
    select 1
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'public'
       and t.relname = 'user_settings'
       and c.conname = 'user_settings_user_id_fkey'
  ) then
    alter table public.user_settings drop constraint user_settings_user_id_fkey;
  end if;
end;
$$;

alter table if exists public.user_settings enable row level security;

grant select, insert, update, delete on table public.user_settings to authenticated;
grant all on table public.user_settings to service_role, postgres;

-- Owner-only policies for the new owner_id column (mirrors user_id policies).
drop policy if exists user_settings_select_owner on public.user_settings;
create policy user_settings_select_owner
  on public.user_settings
  as permissive
  for select
  to authenticated
  using (auth.uid()::text = owner_id);

drop policy if exists user_settings_insert_owner on public.user_settings;
create policy user_settings_insert_owner
  on public.user_settings
  as permissive
  for insert
  to authenticated
  with check (auth.uid()::text = owner_id);

drop policy if exists user_settings_update_owner on public.user_settings;
create policy user_settings_update_owner
  on public.user_settings
  as permissive
  for update
  to authenticated
  using (auth.uid()::text = owner_id)
  with check (auth.uid()::text = owner_id);

drop policy if exists user_settings_delete_owner on public.user_settings;
create policy user_settings_delete_owner
  on public.user_settings
  as permissive
  for delete
  to authenticated
  using (auth.uid()::text = owner_id);

-- ---------------------------------------------------------------------------
-- memories: per-owner short text memories
-- ---------------------------------------------------------------------------
create table if not exists public.memories (
  id uuid primary key default gen_random_uuid(),
  owner_id text not null,
  text text not null,
  source text not null default 'user',
  created_at timestamptz not null default now()
);

create index if not exists memories_owner_id_idx
  on public.memories (owner_id);

create index if not exists memories_owner_created_idx
  on public.memories (owner_id, created_at);

alter table if exists public.memories enable row level security;

grant select, insert, update, delete on table public.memories to authenticated;
grant all on table public.memories to service_role, postgres;

drop policy if exists memories_select_own on public.memories;
create policy memories_select_own
  on public.memories
  as permissive
  for select
  to authenticated
  using (auth.uid()::text = owner_id);

drop policy if exists memories_insert_own on public.memories;
create policy memories_insert_own
  on public.memories
  as permissive
  for insert
  to authenticated
  with check (auth.uid()::text = owner_id);

drop policy if exists memories_update_own on public.memories;
create policy memories_update_own
  on public.memories
  as permissive
  for update
  to authenticated
  using (auth.uid()::text = owner_id)
  with check (auth.uid()::text = owner_id);

drop policy if exists memories_delete_own on public.memories;
create policy memories_delete_own
  on public.memories
  as permissive
  for delete
  to authenticated
  using (auth.uid()::text = owner_id);

-- ---------------------------------------------------------------------------
-- usage_daily: per-owner daily user-message counts (UTC day)
-- ---------------------------------------------------------------------------
create table if not exists public.usage_daily (
  owner_id text not null,
  day date not null,
  count integer not null default 0,
  primary key (owner_id, day)
);

create index if not exists usage_daily_owner_id_idx
  on public.usage_daily (owner_id);

alter table if exists public.usage_daily enable row level security;

grant select, insert, update, delete on table public.usage_daily to authenticated;
grant all on table public.usage_daily to service_role, postgres;

drop policy if exists usage_daily_select_own on public.usage_daily;
create policy usage_daily_select_own
  on public.usage_daily
  as permissive
  for select
  to authenticated
  using (auth.uid()::text = owner_id);

drop policy if exists usage_daily_insert_own on public.usage_daily;
create policy usage_daily_insert_own
  on public.usage_daily
  as permissive
  for insert
  to authenticated
  with check (auth.uid()::text = owner_id);

drop policy if exists usage_daily_update_own on public.usage_daily;
create policy usage_daily_update_own
  on public.usage_daily
  as permissive
  for update
  to authenticated
  using (auth.uid()::text = owner_id)
  with check (auth.uid()::text = owner_id);

drop policy if exists usage_daily_delete_own on public.usage_daily;
create policy usage_daily_delete_own
  on public.usage_daily
  as permissive
  for delete
  to authenticated
  using (auth.uid()::text = owner_id);

-- ---------------------------------------------------------------------------
-- shared_links: owner-scoped share tokens for conversations
-- ---------------------------------------------------------------------------
create table if not exists public.shared_links (
  id uuid primary key default gen_random_uuid(),
  owner_id text not null,
  conversation_id text not null,
  title text,
  token text not null unique,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

create index if not exists shared_links_owner_id_idx
  on public.shared_links (owner_id);

create index if not exists shared_links_conversation_idx
  on public.shared_links (conversation_id);

alter table if exists public.shared_links enable row level security;

grant select, insert, update, delete on table public.shared_links to authenticated;
grant all on table public.shared_links to service_role, postgres;

drop policy if exists shared_links_select_own on public.shared_links;
create policy shared_links_select_own
  on public.shared_links
  as permissive
  for select
  to authenticated
  using (auth.uid()::text = owner_id);

drop policy if exists shared_links_insert_own on public.shared_links;
create policy shared_links_insert_own
  on public.shared_links
  as permissive
  for insert
  to authenticated
  with check (auth.uid()::text = owner_id);

drop policy if exists shared_links_update_own on public.shared_links;
create policy shared_links_update_own
  on public.shared_links
  as permissive
  for update
  to authenticated
  using (auth.uid()::text = owner_id)
  with check (auth.uid()::text = owner_id);

drop policy if exists shared_links_delete_own on public.shared_links;
create policy shared_links_delete_own
  on public.shared_links
  as permissive
  for delete
  to authenticated
  using (auth.uid()::text = owner_id);

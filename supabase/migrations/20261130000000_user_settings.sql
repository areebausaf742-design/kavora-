-- Per-user Kavora settings (appearance + chat preferences).
-- One row per Supabase Auth user; the row is deleted with the user.
-- Safe to run multiple times (idempotent).

create table if not exists public.user_settings (
  user_id uuid primary key references auth.users (id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  version int not null default 1,
  updated_at timestamptz not null default now()
);

comment on table public.user_settings is
  'Per-user Kavora settings payload (appearance + chat preferences), merged over server defaults by /api/settings.';

-- 1. Row Level Security: users can only touch their own row.
alter table if exists public.user_settings enable row level security;

-- 2. Table privileges: authenticated users get DML on their own rows via RLS;
--    service_role keeps full access for server-side maintenance.
grant select, insert, update, delete on table public.user_settings to authenticated;
grant all on table public.user_settings to service_role, postgres;

-- 3. Policies scoped strictly to the owning user.
drop policy if exists user_settings_select_own on public.user_settings;
create policy user_settings_select_own
  on public.user_settings
  as permissive
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists user_settings_insert_own on public.user_settings;
create policy user_settings_insert_own
  on public.user_settings
  as permissive
  for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists user_settings_update_own on public.user_settings;
create policy user_settings_update_own
  on public.user_settings
  as permissive
  for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 4. Keep updated_at fresh on every write.
create or replace function public.set_user_settings_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists user_settings_set_updated_at on public.user_settings;
create trigger user_settings_set_updated_at
  before update on public.user_settings
  for each row
  execute function public.set_user_settings_updated_at();

-- Mirror the production cleanup applied immediately after reliability hardening.

begin;

-- Collapse duplicate settings policies into one policy per command while
-- preserving both supported identity columns.
drop policy if exists user_settings_select_own on public.user_settings;
drop policy if exists user_settings_insert_own on public.user_settings;
drop policy if exists user_settings_update_own on public.user_settings;
drop policy if exists user_settings_select_owner on public.user_settings;
drop policy if exists user_settings_insert_owner on public.user_settings;
drop policy if exists user_settings_update_owner on public.user_settings;
drop policy if exists user_settings_delete_owner on public.user_settings;

create policy user_settings_select_own on public.user_settings
  for select to authenticated
  using (
    (select auth.uid()) = user_id
    or (select auth.uid())::text = owner_id
  );
create policy user_settings_insert_own on public.user_settings
  for insert to authenticated
  with check (
    (select auth.uid()) = user_id
    or (select auth.uid())::text = owner_id
  );
create policy user_settings_update_own on public.user_settings
  for update to authenticated
  using (
    (select auth.uid()) = user_id
    or (select auth.uid())::text = owner_id
  )
  with check (
    (select auth.uid()) = user_id
    or (select auth.uid())::text = owner_id
  );
create policy user_settings_delete_own on public.user_settings
  for delete to authenticated
  using (
    (select auth.uid()) = user_id
    or (select auth.uid())::text = owner_id
  );

-- Historical unowned documents are retained. The NOT VALID check still
-- enforces every new write. Only an operator may remediate legacy data and
-- run supabase/operations/validate_rag_owner.sql after backup/approval.

-- Internal migration handoff scratchpad, never an application API table.
do $$ begin
  if to_regclass('public._kavora_handoff') is not null then
    revoke all on table public._kavora_handoff from public, anon, authenticated;
  end if;
end $$;

commit;

-- Retire the Artifact parameters from the portable thread/message persistence RPC.
--
-- The Artifact feature was removed from the application. This migration replaces
-- `kavora_replace_thread_records` with a signature that no longer accepts (or
-- writes) artifact records, so the portable write path matches the application
-- contract exactly. The earlier migrations are deliberately left untouched:
-- historical migrations describe the schema as it was applied and must remain
-- immutable.
--
-- This migration does NOT drop `kavora_artifacts` and does NOT delete any stored
-- artifact rows. Destructive cleanup of that table is tracked separately and
-- requires explicit approval (see the removal PR body). Unattended rows keep
-- their RLS/least-privilege grants from the original migrations and stay
-- owner-scoped and service-role-only.
--
-- Overload note: PostgreSQL resolves `kavora_replace_thread_records(text, text,
-- bigint, jsonb, jsonb)` to the six-argument function with its last parameter
-- defaulted, so the old six-argument caller shape would still resolve to this
-- new body. Dropping the old signature first prevents that ambiguity and makes
-- the artifact-free contract the only reachable implementation.

begin;

drop function if exists public.kavora_replace_thread_records(text, text, bigint, jsonb, jsonb, jsonb);

create or replace function public.kavora_replace_thread_records(
  p_owner_id text,
  p_scope_key text,
  p_expected_revision bigint,
  p_threads jsonb,
  p_messages jsonb
)
returns bigint
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_revision bigint;
  v_stored_owner_id text;
begin
  if p_owner_id is null or btrim(p_owner_id) = '' then
    raise exception 'repository owner is required' using errcode = '22023';
  end if;
  if p_scope_key is distinct from ('owner:' || p_owner_id) then
    raise exception 'invalid repository scope' using errcode = '22023';
  end if;

  if jsonb_typeof(coalesce(p_threads, '[]'::jsonb)) <> 'array'
     or jsonb_typeof(coalesce(p_messages, '[]'::jsonb)) <> 'array' then
    raise exception 'repository records must be JSON arrays' using errcode = '22023';
  end if;

  insert into public.kavora_repository_versions (scope_key, owner_id, revision)
  values (p_scope_key, p_owner_id, 0)
  on conflict (scope_key) do nothing;

  select revision, owner_id
    into v_revision, v_stored_owner_id
    from public.kavora_repository_versions
    where scope_key = p_scope_key
    for update;

  if v_stored_owner_id is distinct from p_owner_id then
    raise exception 'repository owner scope mismatch' using errcode = '22023';
  end if;
  if v_revision is distinct from p_expected_revision then
    raise exception 'repository revision mismatch' using errcode = '40001';
  end if;

  -- Threads and messages are replaced atomically with the revision increment.
  -- `kavora_artifacts` rows are intentionally left as-is (detached from nothing,
  -- never read by the application); they are not deleted here.
  delete from public.kavora_messages where owner_id is not distinct from p_owner_id;
  delete from public.kavora_threads where owner_id is not distinct from p_owner_id;

  insert into public.kavora_threads (id, owner_id, created_at, updated_at, payload)
  select
    row_data.value ->> 'id',
    p_owner_id,
    (row_data.value ->> 'createdAt')::timestamptz,
    (row_data.value ->> 'updatedAt')::timestamptz,
    row_data.value
  from jsonb_array_elements(coalesce(p_threads, '[]'::jsonb)) as row_data(value);

  insert into public.kavora_messages (id, owner_id, thread_id, sequence, created_at, payload)
  select
    row_data.value ->> 'id',
    p_owner_id,
    row_data.value ->> 'threadId',
    (row_data.value ->> 'sequence')::integer,
    (row_data.value ->> 'createdAt')::timestamptz,
    row_data.value
  from jsonb_array_elements(coalesce(p_messages, '[]'::jsonb)) as row_data(value);

  update public.kavora_repository_versions
    set revision = v_revision + 1,
        updated_at = now()
    where scope_key = p_scope_key;

  return v_revision + 1;
end;
$$;

revoke all on function public.kavora_replace_thread_records(text, text, bigint, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.kavora_replace_thread_records(text, text, bigint, jsonb, jsonb)
  to service_role;

commit;

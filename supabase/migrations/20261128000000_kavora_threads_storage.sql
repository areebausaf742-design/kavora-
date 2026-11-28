-- Durable Postgres storage for the thread, message, and artifact APIs.
-- Legacy NULL-owner rows remain inaccessible and are never auto-assigned; all
-- new writes through the replacement RPC require a non-empty request owner.

create table if not exists public.kavora_threads (
  id text primary key,
  owner_id text,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  payload jsonb not null check (jsonb_typeof(payload) = 'object')
);

create table if not exists public.kavora_messages (
  id text primary key,
  owner_id text,
  thread_id text not null,
  sequence integer not null check (sequence > 0),
  created_at timestamptz not null,
  payload jsonb not null check (jsonb_typeof(payload) = 'object')
);

create table if not exists public.kavora_artifacts (
  id text primary key,
  owner_id text,
  lineage_id text not null,
  previous_artifact_id text,
  thread_id text,
  message_id text,
  revision integer not null check (revision > 0),
  created_at timestamptz not null,
  updated_at timestamptz not null,
  payload jsonb not null check (jsonb_typeof(payload) = 'object')
);

create table if not exists public.kavora_repository_versions (
  scope_key text primary key,
  owner_id text,
  revision bigint not null default 0 check (revision >= 0),
  updated_at timestamptz not null default now()
);

create index if not exists kavora_threads_owner_id_idx
  on public.kavora_threads (owner_id);
create index if not exists kavora_threads_owner_updated_idx
  on public.kavora_threads (owner_id, updated_at desc, id);
create index if not exists kavora_messages_owner_id_idx
  on public.kavora_messages (owner_id);
create index if not exists kavora_messages_owner_thread_sequence_idx
  on public.kavora_messages (owner_id, thread_id, sequence);
create index if not exists kavora_artifacts_owner_id_idx
  on public.kavora_artifacts (owner_id);
create index if not exists kavora_artifacts_owner_lineage_revision_idx
  on public.kavora_artifacts (owner_id, lineage_id, revision);
create index if not exists kavora_artifacts_owner_updated_idx
  on public.kavora_artifacts (owner_id, updated_at desc, id);
create index if not exists kavora_repository_versions_owner_id_idx
  on public.kavora_repository_versions (owner_id);

comment on column public.kavora_threads.owner_id is
  'NULL marks legacy/unowned data. Application reads must keep these rows inaccessible and must not auto-assign an owner.';
comment on column public.kavora_messages.owner_id is
  'NULL marks legacy/unowned data. Application reads must keep these rows inaccessible and must not auto-assign an owner.';
comment on column public.kavora_artifacts.owner_id is
  'NULL marks legacy/unowned data. Application reads must keep these rows inaccessible and must not auto-assign an owner.';

alter table public.kavora_threads enable row level security;
alter table public.kavora_messages enable row level security;
alter table public.kavora_artifacts enable row level security;
alter table public.kavora_repository_versions enable row level security;

revoke all on table public.kavora_threads from anon, authenticated;
revoke all on table public.kavora_messages from anon, authenticated;
revoke all on table public.kavora_artifacts from anon, authenticated;
revoke all on table public.kavora_repository_versions from anon, authenticated;
grant all on table public.kavora_threads to service_role;
grant all on table public.kavora_messages to service_role;
grant all on table public.kavora_artifacts to service_role;
grant all on table public.kavora_repository_versions to service_role;

create or replace function public.kavora_replace_thread_records(
  p_owner_id text,
  p_scope_key text,
  p_expected_revision bigint,
  p_threads jsonb,
  p_messages jsonb,
  p_artifacts jsonb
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
     or jsonb_typeof(coalesce(p_messages, '[]'::jsonb)) <> 'array'
     or jsonb_typeof(coalesce(p_artifacts, '[]'::jsonb)) <> 'array' then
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

  -- All three replacement sets and the revision increment share this function
  -- transaction, so clients never observe a partial mutation.
  delete from public.kavora_artifacts where owner_id is not distinct from p_owner_id;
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

  insert into public.kavora_artifacts (
    id,
    owner_id,
    lineage_id,
    previous_artifact_id,
    thread_id,
    message_id,
    revision,
    created_at,
    updated_at,
    payload
  )
  select
    row_data.value ->> 'id',
    p_owner_id,
    row_data.value ->> 'lineageId',
    row_data.value ->> 'previousArtifactId',
    row_data.value ->> 'threadId',
    row_data.value ->> 'messageId',
    (row_data.value ->> 'revision')::integer,
    (row_data.value ->> 'createdAt')::timestamptz,
    (row_data.value ->> 'updatedAt')::timestamptz,
    row_data.value
  from jsonb_array_elements(coalesce(p_artifacts, '[]'::jsonb)) as row_data(value);

  update public.kavora_repository_versions
    set revision = v_revision + 1,
        updated_at = now()
    where scope_key = p_scope_key;

  return v_revision + 1;
end;
$$;

revoke all on function public.kavora_replace_thread_records(text, text, bigint, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.kavora_replace_thread_records(text, text, bigint, jsonb, jsonb, jsonb)
  to service_role;

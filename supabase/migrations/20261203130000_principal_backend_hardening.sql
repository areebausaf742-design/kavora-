-- Atomic, owner-scoped mutations and defense-in-depth RLS.
-- Apply only after every application environment uses the corresponding RPCs.

begin;

alter table public.kavora_threads force row level security;
alter table public.kavora_messages force row level security;
alter table public.kavora_artifacts force row level security;
alter table public.kavora_repository_versions force row level security;

-- FORCE RLS also applies to a table owner. The existing replacement function
-- must therefore execute as the service-role caller rather than its owner.
alter function public.kavora_replace_thread_records(text, text, bigint, jsonb, jsonb, jsonb)
  security invoker;

create or replace function public.kavora_replace_rag_documents(
  p_owner_id text,
  p_documents jsonb
)
returns jsonb
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  v_deleted integer;
begin
  if p_owner_id is null or btrim(p_owner_id) = '' then
    raise exception 'owner is required' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_documents, '[]'::jsonb)) <> 'array' then
    raise exception 'documents must be an array' using errcode = '22023';
  end if;
  if jsonb_array_length(coalesce(p_documents, '[]'::jsonb)) > 500 then
    raise exception 'document quota exceeded' using errcode = '22023';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(coalesce(p_documents, '[]'::jsonb)) as document(value)
    where jsonb_typeof(document.value) <> 'object'
       or document.value ->> 'owner_id' is distinct from p_owner_id
       or document.value ->> 'id' not like (p_owner_id || ':%')
  ) then
    raise exception 'document owner mismatch' using errcode = '22023';
  end if;

  delete from public.kavora_rag_documents where owner_id = p_owner_id;
  get diagnostics v_deleted = row_count;

  insert into public.kavora_rag_documents (id, title, content, tags, owner_id)
  select
    document.value ->> 'id',
    document.value ->> 'title',
    document.value ->> 'content',
    coalesce(document.value -> 'tags', '[]'::jsonb),
    p_owner_id
  from jsonb_array_elements(coalesce(p_documents, '[]'::jsonb)) as document(value);

  return jsonb_build_object(
    'deleted', v_deleted,
    'documentsIndexed', jsonb_array_length(coalesce(p_documents, '[]'::jsonb))
  );
end;
$$;

create or replace function public.kavora_delete_rag_documents(
  p_owner_id text,
  p_document_ids jsonb
)
returns integer
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  v_deleted integer;
begin
  if p_owner_id is null or btrim(p_owner_id) = '' then
    raise exception 'owner is required' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_document_ids, '[]'::jsonb)) <> 'array' then
    raise exception 'document ids must be an array' using errcode = '22023';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(coalesce(p_document_ids, '[]'::jsonb)) as document(value)
    where jsonb_typeof(document.value) <> 'string'
       or document.value #>> '{}' not like (p_owner_id || ':%')
  ) then
    raise exception 'document owner mismatch' using errcode = '22023';
  end if;

  delete from public.kavora_rag_documents
  where owner_id = p_owner_id
    and id in (
      select document.value #>> '{}'
      from jsonb_array_elements(coalesce(p_document_ids, '[]'::jsonb)) as document(value)
    );
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

create or replace function public.kavora_delete_owner_data(
  p_owner_id text,
  p_scope text,
  p_settings_user_id uuid
)
returns jsonb
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  v_threads integer := 0;
  v_messages integer := 0;
  v_artifacts integer := 0;
  v_detached integer := 0;
  v_memory integer := 0;
  v_settings boolean := false;
begin
  if p_owner_id is null or btrim(p_owner_id) = '' then
    raise exception 'owner is required' using errcode = '22023';
  end if;
  if p_scope is null or p_scope not in ('chats', 'memory', 'all') then
    raise exception 'invalid deletion scope' using errcode = '22023';
  end if;

  if p_scope in ('chats', 'all') then
    select count(*) into v_threads from public.kavora_threads where owner_id = p_owner_id;
    select count(*) into v_messages from public.kavora_messages where owner_id = p_owner_id;
    if p_scope = 'all' then
      select count(*) into v_artifacts from public.kavora_artifacts where owner_id = p_owner_id;
    end if;

    -- Preserve artifacts that the owner may still list independently, while
    -- making sure their deleted thread cannot be reconstructed by the join.
    update public.kavora_artifacts
      set thread_id = null,
          message_id = null,
          payload = payload - 'threadId' - 'messageId'
      where owner_id = p_owner_id
        and (thread_id is not null or message_id is not null);
    get diagnostics v_detached = row_count;

    delete from public.kavora_messages where owner_id = p_owner_id;
    delete from public.kavora_threads where owner_id = p_owner_id;
    if p_scope = 'all' then
      delete from public.kavora_artifacts where owner_id = p_owner_id;
    end if;
    delete from public.kavora_repository_versions
      where owner_id = p_owner_id and scope_key = ('owner:' || p_owner_id);
  end if;

  if p_scope in ('memory', 'all') then
    delete from public.kavora_rag_documents where owner_id = p_owner_id;
    get diagnostics v_memory = row_count;
  end if;

  if p_scope = 'all' and p_settings_user_id is not null then
    delete from public.user_settings where user_id = p_settings_user_id;
    v_settings := found;
  end if;

  return jsonb_build_object(
    'threads', v_threads,
    'messages', v_messages,
    'artifacts', v_artifacts,
    'artifactsDetached', v_detached,
    'memoryDocuments', v_memory,
    'settings', v_settings
  );
end;
$$;

revoke all on function public.kavora_replace_rag_documents(text, jsonb) from public, anon, authenticated;
revoke all on function public.kavora_delete_rag_documents(text, jsonb) from public, anon, authenticated;
revoke all on function public.kavora_delete_owner_data(text, text, uuid) from public, anon, authenticated;
grant execute on function public.kavora_replace_rag_documents(text, jsonb) to service_role;
grant execute on function public.kavora_delete_rag_documents(text, jsonb) to service_role;
grant execute on function public.kavora_delete_owner_data(text, text, uuid) to service_role;

commit;

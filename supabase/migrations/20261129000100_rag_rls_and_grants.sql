-- Enforces Row Level Security, revokes non-service grants, and blocks unowned
-- inserts on public.kavora_rag_documents.
-- Safe to run multiple times (idempotent).

-- Ensure the table and owner_id column exist before applying RLS, grants, and
-- constraints so fresh environments and existing deployments both succeed.
create table if not exists public.kavora_rag_documents (
  id text primary key,
  title text not null,
  content text not null,
  tags jsonb not null default '[]'::jsonb,
  owner_id text,
  updated_at timestamptz not null default now()
);

alter table if exists public.kavora_rag_documents
  add column if not exists owner_id text;

create index if not exists kavora_rag_documents_owner_id_idx
  on public.kavora_rag_documents (owner_id);

comment on column public.kavora_rag_documents.owner_id is
  'NULL marks legacy/unowned data prior to owner isolation. New writes must supply a non-empty owner_id.';

-- 1. Explicitly enable and force Row Level Security.
alter table if exists public.kavora_rag_documents enable row level security;
alter table if exists public.kavora_rag_documents force row level security;

-- 2. Revoke all direct table access from PUBLIC, anon, and authenticated roles.
revoke all on table public.kavora_rag_documents from public, anon, authenticated;

-- 3. Grant required table privileges only to service_role and postgres, and
--    enforce an idempotent RLS policy restricted strictly to service_role.
grant all on table public.kavora_rag_documents to service_role, postgres;

drop policy if exists kavora_rag_documents_service_role_only
  on public.kavora_rag_documents;

create policy kavora_rag_documents_service_role_only
  on public.kavora_rag_documents
  as permissive
  for all
  to service_role
  using (true)
  with check (owner_id is not null and length(btrim(owner_id)) > 0);

-- 4. Prevent any future row from being inserted or updated without a valid
--    owner_id. Added NOT VALID so existing legacy NULL rows do not abort the
--    migration before an operator runs 20261128000200_rag_purge_legacy.sql.
do $$
begin
  if not exists (
    select 1
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'public'
       and t.relname = 'kavora_rag_documents'
       and c.conname = 'kavora_rag_documents_owner_id_required_chk'
  ) then
    alter table public.kavora_rag_documents
      add constraint kavora_rag_documents_owner_id_required_chk
      check (owner_id is not null and length(btrim(owner_id)) > 0) not valid;
  end if;
end;
$$;

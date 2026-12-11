-- Adds per-owner isolation to the RAG document store.
-- Safe to run multiple times (idempotent). Legacy rows keep owner_id = NULL
-- until an operator explicitly runs the separately reviewed operations script.

-- The MVP table used to be provisioned outside migration history. Bootstrap
-- it here so replaying this first RAG migration does not depend on that drift.
create table if not exists public.kavora_rag_documents (
  id text primary key,
  title text not null,
  content text not null,
  tags jsonb not null default '[]'::jsonb,
  owner_id text,
  updated_at timestamptz not null default now()
);
alter table public.kavora_rag_documents enable row level security;
alter table public.kavora_rag_documents force row level security;
revoke all on table public.kavora_rag_documents from public, anon, authenticated;
grant all on table public.kavora_rag_documents to service_role, postgres;

alter table public.kavora_rag_documents
  add column if not exists owner_id text;

create index if not exists kavora_rag_documents_owner_id_idx
  on public.kavora_rag_documents (owner_id);

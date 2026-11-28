-- Adds per-owner isolation to the RAG document store.
-- Safe to run multiple times (idempotent). Legacy rows keep owner_id = NULL
-- until the separate purge migration is applied.

alter table public.kavora_rag_documents
  add column if not exists owner_id text;

create index if not exists kavora_rag_documents_owner_id_idx
  on public.kavora_rag_documents (owner_id);

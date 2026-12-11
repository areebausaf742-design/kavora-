-- OPERATOR-ONLY after backup and approved remediation of unowned documents.
-- Fails without deleting or guessing an owner when any invalid row remains.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '60s';
alter table public.kavora_rag_documents
  validate constraint kavora_rag_documents_owner_id_required_chk;
commit;

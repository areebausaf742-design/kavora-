-- MANUAL / DESTRUCTIVE. Never run automatically with migrations or deployment.
-- Inspect/export legacy rows, verify a restorable backup, deploy owner isolation,
-- and obtain retention approval first. No automatic owner assignment is safe.
-- In a reviewed operator session explicitly SET kavora.confirm_legacy_rag_purge
-- to 'on' before executing this file. Requiring confirmation is not a backup.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '30s';
do $$ begin
  if current_setting('kavora.confirm_legacy_rag_purge', true) is distinct from 'on' then
    raise exception 'Legacy RAG purge requires explicit operator confirmation';
  end if;
end $$;
delete from public.kavora_rag_documents
where owner_id is null or length(btrim(owner_id)) = 0;
commit;

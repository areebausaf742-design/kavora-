-- DESTRUCTIVE: deletes all legacy RAG rows that have no owner_id.
-- Do NOT run until the application enforcing owner isolation is fully deployed
-- and anonymous-owner migration of any data you wish to keep has been handled.
-- Run manually, after review:
--   psql "$DATABASE_URL" -f supabase/migrations/20261128000200_rag_purge_legacy.sql

delete from public.kavora_rag_documents
where owner_id is null;

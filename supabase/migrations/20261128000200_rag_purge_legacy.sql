-- Intentionally a no-op. Preserve this recorded migration version, but never
-- run a destructive manual maintenance task during an ordinary db push/reset.
-- Reviewed, backed-up operator cleanup now lives OUTSIDE automatic migrations:
--   supabase/operations/purge_legacy_rag.sql
-- Already-deleted production records require backup recovery; this cannot
-- reconstruct them. See docs/PRODUCTION_RUNBOOK.md.
select 1;

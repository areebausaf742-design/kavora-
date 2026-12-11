-- OPERATOR-ONLY, after backup, preflight and approved orphan remediation.
-- No automatic cleanup. Validation fails atomically if ANY orphan remains.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '60s';
alter table public.user_settings validate constraint user_settings_user_id_fkey;
commit;

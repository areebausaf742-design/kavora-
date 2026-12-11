-- Read-only; run before applying the audit migration and again before validating.
-- A nonzero count is NOT permission to delete data. Export and review with the
-- data owner under the retention policy in docs/PRODUCTION_RUNBOOK.md.
select count(*) as orphan_count
from public.user_settings as settings
where not exists (select 1 from auth.users as users where users.id = settings.user_id);

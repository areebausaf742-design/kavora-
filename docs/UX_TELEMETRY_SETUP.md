# UX telemetry production setup

No deployment or database changes are made by the audit. An authorized operator must:

1. Apply `supabase/migrations/20261130000100_ux_friction.sql` through the project's normal migration process and verify it appears in the Supabase migration history. The table has RLS enabled and is accessible only to the server service role. The repository contains the migration; its production application is not verified here.
2. Configure Vercel server environment variables `NEXT_PUBLIC_SUPABASE_URL` (or `SUPABASE_URL`), `SUPABASE_SERVICE_ROLE_KEY`, and a long random `UX_TELEMETRY_REPORT_TOKEN`. Never use a `NEXT_PUBLIC_` prefix for either secret. Redeploy after configuration.
3. Set GitHub Actions repository secret `UX_TELEMETRY_REPORT_TOKEN` to the same token and repository variable `UX_TELEMETRY_REPORT_URL` to `https://kavora-lyart.vercel.app/api/telemetry/ux`. Limit repository access to trusted operators.
4. Verify a same-origin POST accepts a sanitized batch, and GET without credentials returns 401. Use an authenticated GET with the token passed securely in an Authorization bearer header; never paste it into issue logs or screenshots. Confirm aggregates appear and do not include raw text, IDs or URLs. Verify the scheduled workflow's report artifact and check its status.

Without durable storage, production ingestion and diagnostics return 503, not a misleading process-local summary. Development/test fallback is ephemeral and instance-local. The database stores aggregate counts only. Inference is approximate: dead clicks are limited to observed control or aria-controls mutations; controls whose effects occur elsewhere or after 500ms can still be falsely flagged. Inputs, forms, links and disabled controls are excluded. A background request alone is never treated as success. Long tasks and route timing are estimates, not proof of a defect.

The runner's source warnings are not browser measurements. Generic control and route attribution is insufficient to safely identify a specific component; the current runner reports review candidates and does not automatically patch them. No browser infrastructure is configured, so mobile overflow, touch targets, keyboard behavior, duplicate submissions, accessible names, and layout shifts require separate real-browser verification.

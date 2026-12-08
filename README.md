# Kavora

Kavora is a professional AI workspace for live chat, web search, and side-by-side model comparisons.

## Requirements

- Node.js 24 LTS (see `.nvmrc`)
- npm

## Setup

```bash
npm install
npm run dev
```

## Live chat and models

Chat uses the server's live `/api/chat` stream. Pick a model from the composer: **Kavora**
(everyday answers), **Kavora Pro** (deeper reasoning), or **Kavora Light** (lowest latency).
Each one routes server-side to a configured provider; if none is configured, Kavora tries a
built-in keyless cloud model. See [Architecture](docs/ARCHITECTURE.md) for what chat and
search send to upstream services, including how `/api/chat` still accepts an optional
per-request provider key for API clients.

The staged background worker design and its current deployment limitations are documented
in [Kavora Autopilot](docs/AUTOPILOT.md).

## Voice dictation (type by voice)

The composer's microphone button (or `⌘⇧M` / `Ctrl+Shift+M` from anywhere) starts precise
dictation: words stream live into a caption bar with a microphone-level waveform, and
finalized segments commit straight into the draft. Dictation is **faithful by design** —
Kavora never rewrites what you said. It only converts spoken commands ("new line", "full
stop", "delete that", plus Hindi equivalents), minimally strips fillers (um, uh, hmm),
corrects near-miss spellings of your custom vocabulary, and capitalizes sentences.
Chrome ends recognition sessions on its own, so the engine auto-restarts them and guards
against dead-mic loops; low-confidence segments are flagged for proofreading before you
send. Language (Auto, en-US/GB/IN/AU, hi-IN, es, fr, de, pt, ja, ko, zh, ru), commands,
filler removal, smart punctuation, confidence alerts, and the 50-term dictionary are
configured in Settings → Voice. Audio is processed by the browser's own recognition
service and never touches Kavora servers. Details: [Voice Dictation](docs/VOICE-DICTATION.md).

## Professional long-form answers

Kavora answers in two depth tiers. Everyday questions stay short and direct. When a turn
genuinely needs depth — an explicit request ("detailed", "comprehensive", "report",
"essay"), multi-part questions, Think mode, or the Detailed response style — the engine
attaches a deep-answer writing contract distilled from published style guidance at the
major labs: answer-first structure, plain-text section labels, precise figures, honest
trade-offs with a recommendation, and a hard anti-slop blocklist (no "delve", no "it's
worth noting", no "not just X but Y", no recap summaries). Contract and detection are
documented in [AI response engineering](docs/AI-RESPONSE-ENGINEERING.md) and pinned by
`tests/ai-longform-writing.test.ts`.

## Web Search (optional)

The composer's **Web Search** toggle answers from current web results using the Tavily
Search API. It needs a free Tavily key on the server: sign up at https://app.tavily.com
(no credit card; the free plan includes 1,000 API credits a month, and a basic search uses
one credit). Copy `.env.example` to `.env.local` and set `TAVILY_SEARCH_API_KEY`. Without
it, Web Search reports that it is not configured and ordinary chat is unaffected. When the
monthly quota runs out, Web Search reports that the quota is used up until it resets.

## Production Environment & Deployment Security

> **CRITICAL SECURITY WARNING**
> Never expose `SUPABASE_SERVICE_ROLE_KEY`, `KAVORA_OWNER_SECRET`, `UPSTASH_REDIS_REST_TOKEN`, `TAVILY_SEARCH_API_KEY`, or any LLM `*_API_KEY` in `NEXT_PUBLIC_*` environment variables. Next.js inlines every `NEXT_PUBLIC_*` variable into client JavaScript bundles, which would leak full administrative database access (`service_role` bypasses non-forced RLS) or allow anyone to forge signed `kavora_owner` cookies for arbitrary workspace owners.

### Environment Variable Reference

| Variable Name                                                                                           | Scope                                    | Required in Production?             | Failure Mode if Missing / Unset                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `KAVORA_OWNER_SECRET`                                                                                   | `Server-Only`                            | **Yes**                             | `getOwner()` throws `'KAVORA_OWNER_SECRET is not configured'` in `NODE_ENV=production`; owner-scoped endpoints (`/api/threads`, `/api/artifacts`, `/api/rag/*`, `/api/live-token`) fail closed (`503`) rather than falling back to the development secret.                                                                                                                                                            |
| `NEXT_PUBLIC_SUPABASE_URL` _(or `SUPABASE_URL`)_                                                        | `Browser/Public` _(URL)_ / `Server-Only` | **Yes** _(for durable persistence)_ | Server PostgREST adapters treat persistence as unconfigured: `/api/threads` and `/api/artifacts` fail closed with `503 PERSISTENCE_UNAVAILABLE` in production; RAG persistence fails closed.                                                                                                                                                                                                                          |
| `SUPABASE_SERVICE_ROLE_KEY`                                                                             | `Server-Only`                            | **Yes** _(for durable persistence)_ | PostgREST calls lack `service_role` credentials, causing `/api/threads`, `/api/artifacts`, and `/api/rag/*` persistence to fail closed (`503 PERSISTENCE_UNAVAILABLE` / `500` on RAG write). Settings sync needs this server-only key to verify users, but forwards their JWT so own-row RLS applies.                                                                                                                 |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY`                                                                         | `Browser/Public` _(publishable)_         | **Yes** _(for verified accounts)_   | `/sign-in` and Settings > Profile report that accounts are not configured, and plugin connection actions are rejected with `401 UNAUTHENTICATED` (no verified Bearer token can be minted or refreshed). The anon key alone has no table access: `anon` has no grants, and verified `authenticated` sessions can access only their own `user_settings` row under RLS; other protected tables remain service_role-only. |
| `UPSTASH_REDIS_REST_URL`                                                                                | `Server-Only`                            | Recommended _(Multi-instance)_      | Logs a one-time production warning and falls back to per-instance in-memory sliding-window rate limiting (limits are not shared across serverless instances).                                                                                                                                                                                                                                                         |
| `UPSTASH_REDIS_REST_TOKEN`                                                                              | `Server-Only`                            | Recommended _(Multi-instance)_      | Same as `UPSTASH_REDIS_REST_URL`: disables distributed atomic Lua rate limiting and falls back to per-process memory rate limiting.                                                                                                                                                                                                                                                                                   |
| `KAVORA_RATE_LIMIT_FAIL_CLOSED`                                                                         | `Server-Only`                            | No _(Default: `off` / fail-open)_   | When unset, Redis problems keep the documented in-memory fallback. When `'on'` **and** `NODE_ENV=production`, limited endpoints never downgrade to per-process accounting: a missing/unreachable Upstash returns `503 RATE_LIMIT_BACKEND_UNAVAILABLE` instead of `429`. Enable only after verifying the Upstash credentials; `/api/health` reports `RATE_LIMIT_FAIL_CLOSED_WITHOUT_REDIS` when enabled without Redis. |
| `KAVORA_MEMORY_SERVER_SYNC`                                                                             | `Server-Only`                            | No _(Default: `false` / off)_       | When unset or not `'on'`, server-side RAG memory synchronization is disabled and `/api/rag/*` routes are blocked (`403`) by the server kill switch; local browser Memory Vault continues to work normally.                                                                                                                                                                                                            |
| `NEXT_PUBLIC_KAVORA_MEMORY_SERVER_SYNC`                                                                 | `Browser/Public`                         | No _(Default: `false` / off)_       | When unset or not `'on'`, client-side Memory Vault server sync UI/auto-sync remains disabled and memories stay strictly in local browser storage.                                                                                                                                                                                                                                                                     |
| `KAVORA_SERVER_PROVIDERS`                                                                               | `Server-Only`                            | No _(Default: `on`)_                | Defaults to enabled when unset. When set to `'off'`, blocks all server-side LLM provider keys and disables `/api/live-token` (`503 LIVE_DISABLED`), while BYOK headers and the keyless fallback lane remain available.                                                                                                                                                                                                |
| `TAVILY_SEARCH_API_KEY` _(note: sometimes referenced as `TAVILY_API_KEY`; set `TAVILY_SEARCH_API_KEY`)_ | `Server-Only`                            | No _(Optional feature)_             | Web Search toggle reports `"not configured"` and refuses grounded search turns without affecting standard chat.                                                                                                                                                                                                                                                                                                       |
| `OPENAI_API_KEY`                                                                                        | `Server-Only`                            | No _(Optional provider)_            | Server-side OpenAI models unavailable unless caller supplies a BYOK key; chat falls back to other configured providers or the keyless cloud lane.                                                                                                                                                                                                                                                                     |
| `ANTHROPIC_API_KEY`                                                                                     | `Server-Only`                            | No _(Optional provider)_            | Server-side Anthropic models unavailable unless caller supplies a BYOK key.                                                                                                                                                                                                                                                                                                                                           |
| `GEMINI_API_KEY`                                                                                        | `Server-Only`                            | No _(Required for Live Voice)_      | Server-side Gemini chat models unavailable without BYOK, and `/api/live-token` returns `503 LIVE_NOT_CONFIGURED` (ephemeral Gemini Live voice sessions cannot be minted).                                                                                                                                                                                                                                             |
| `GROQ_API_KEY`                                                                                          | `Server-Only`                            | No _(Optional provider)_            | Server-side Groq models unavailable unless caller supplies a BYOK key.                                                                                                                                                                                                                                                                                                                                                |
| `POLLINATIONS_API_KEY`                                                                                  | `Server-Only`                            | No _(Built-in lane)_                | The built-in keyless live lane (chat and Deep Research synthesis) sends anonymous requests when unset; upstream rejections surface as safe errors and Kavora falls back to its local synthesizer.                                                                                                                                                                                                                     |
| `OPENROUTER_API_KEY`                                                                                    | `Server-Only`                            | No _(Optional provider)_            | Server-side OpenRouter models unavailable unless caller supplies a BYOK key.                                                                                                                                                                                                                                                                                                                                          |
| `KAVORA_LIVE_MODEL`                                                                                     | `Server-Only`                            | No _(Default: `gemini-3.8-live`)_   | Uses default `gemini-3.8-live` model for ephemeral voice sessions.                                                                                                                                                                                                                                                                                                                                                    |
| `KAVORA_INPUT_TOKEN_BUDGET`                                                                             | `Server-Only`                            | No _(Optional cap)_                 | Uses the model profile's computed context-window token budget.                                                                                                                                                                                                                                                                                                                                                        |
| `KAVORA_WORKFLOW_PROVIDER` / `KAVORA_WORKFLOW_MODEL`                                                    | `Server-Only`                            | No _(Optional override)_            | Workflow orchestrator selects the first configured server provider and its default model.                                                                                                                                                                                                                                                                                                                             |
| `KAVORA_DEEP_RESEARCH_PROVIDER`                                                                         | `Server-Only`                            | No _(Optional override)_            | Deep Research synthesis starts on this provider with its server key and default model; unset means the user's chat provider, then the keyless built-in lane.                                                                                                                                                                                                                                                          |
| `KAVORA_DB_PATH` / `KAVORA_DB_DISABLE_PERSISTENCE`                                                      | `Server-Only` _(Dev only)_               | No _(Ignored in prod)_              | Ignored when `NODE_ENV=production`; in development, uses in-memory storage when unset.                                                                                                                                                                                                                                                                                                                                |

### Vercel production parity

The production deployment (`kavora-lyart.vercel.app`, Vercel project `kavora`) is configured with exactly these Production variables (names only; values live in Vercel, never in git):

`TAVILY_SEARCH_API_KEY` · `GEMINI_API_KEY` · `SUPABASE_URL` · `SUPABASE_SERVICE_ROLE_KEY` · `GROQ_API_KEY` · `KAVORA_OWNER_SECRET` · `POLLINATIONS_API_KEY` · `UPSTASH_REDIS_REST_URL` · `UPSTASH_REDIS_REST_TOKEN` · `KAVORA_RATE_LIMIT_FAIL_CLOSED` · `KAVORA_DEEP_RESEARCH_PROVIDER` · `NEXT_PUBLIC_SUPABASE_URL` · `NEXT_PUBLIC_SUPABASE_ANON_KEY`

`.env.example` documents the same names with placeholder values. When rotating or adding a variable, change it in Vercel **and** in `.env.example`/this section in the same change so the two never drift. Note that git pushes do **not** trigger deployments on this project (`createDeployments` is disabled in Vercel); a deployment must be created explicitly from the merged `main` commit, and `/api/health` should be checked afterwards.

### Verified accounts, plugin connections, and guest chat

Kavora's browser session model has two independent identities:

1. **Guest** — the signed `kavora_owner` cookie (`src/server/identity/owner.ts`) scopes local thread/artifact storage so anonymous chat works without an account. It is **never** treated as a verified identity: it is an HMAC-signed owner id, not an authenticated user.
2. **Verified account** — a Supabase Auth session stored in the browser under `sb-<project-ref>-auth-token` and sent as `Authorization: Bearer <access-token>`. The server verifies that JWT against `GET /auth/v1/user` using the server-only `SUPABASE_SERVICE_ROLE_KEY` (`getAuthedUser`, `src/server/supabase/user.ts`) and uses the verified UUID for per-user isolation. The service-role key and provider OAuth secrets never reach the browser.

`/sign-in` (and Settings > Profile) perform sign-in, sign-up, and sign-out against Supabase Auth over REST with the public anon key — there is no SDK and no server-side auth cookie. Both surfaces share `src/features/auth/supabase-session.ts`, which reads the stored session, refreshes it before it expires (deduplicated in-flight refresh), and returns `null` rather than ever sending an expired token. Settings sync and the Plugins marketplace (`src/features/plugins/ui/api.ts`) use that same helper, so session state cannot diverge between them. The `/api/settings` handler verifies the Bearer token, scopes reads and compare-and-swap writes to that verified UUID, and forwards the user's token so the authenticated own-row RLS policy applies; writes keep `user_id` / `owner_id` and `data` / `settings` compatibility columns synchronized.

Plugin connection operations (`plugin.connections.list`, `plugin.connection.start/status/refresh/disconnect`, and the OAuth callback) all require a verified account. With no valid session they fail closed as `503 AUTH_UNAVAILABLE` (Supabase Auth or the service-role key is unconfigured) or `401 UNAUTHENTICATED` (guest, expired, or revoked session). The Plugins page turns a `401`/`403` into a sign-in call to action instead of a retry loop; an unauthenticated visitor is never shown a "connected" provider and cannot start OAuth. Guest chat, web search, and local settings keep working unchanged.

### Supabase connections on Vercel

The backend uses HTTPS `fetch` calls to Supabase Auth and PostgREST, including plugin persistence RPCs; it does **not** open PostgreSQL connections. Set `NEXT_PUBLIC_SUPABASE_URL` (preferred) or `SUPABASE_URL` to the Supabase **project HTTPS API URL**, and keep `SUPABASE_SERVICE_ROLE_KEY` server-only. Do not put a PostgreSQL pooler URI or port 6543 in either API URL variable. Changing a database pooler setting cannot change the connections that Supabase's HTTP services manage.

If a future serverless component or separate tool connects directly to Postgres, configure the connection-string variable used by that specific client with the project's **transaction pooler** URI from Supabase's Connect dialog (port `6543`), and keep it server-only. Transaction pooling has session-feature limitations, including session-level prepared statements; configure the client accordingly. `DATABASE_URL` in the migration examples below is a shell variable for `psql`, not an environment variable read by this application. No pooler environment variable needs to be changed for the current HTTP backend. Check the deployment's actual environment separately; do not assume an unused `DATABASE_URL` controls it.

### Database Migrations & Supabase Deployment

Apply tracked SQL migrations in lexical order before routing production traffic (note: `20261128000200_rag_purge_legacy.sql` is an intentional **manual** destructive runbook script — review the legacy row section below before running it):

1. `supabase/migrations/20261128000000_kavora_threads_storage.sql` — Creates `kavora_threads`, `kavora_messages`, `kavora_artifacts`, `kavora_repository_versions`, and `kavora_replace_thread_records` RPC; enables RLS and restricts access to `service_role`.
2. `supabase/migrations/20261128000100_rag_owner_id.sql` — Adds `owner_id` and `kavora_rag_documents_owner_id_idx` to `public.kavora_rag_documents`.
3. `supabase/migrations/20261129000100_rag_rls_and_grants.sql` — Enables and **forces** RLS on `public.kavora_rag_documents`, revokes all privileges from `PUBLIC`, `anon`, and `authenticated`, restricts policy/grants to `service_role`, and adds the `NOT VALID` non-empty `owner_id` check constraint (`kavora_rag_documents_owner_id_required_chk`).
4. `supabase/migrations/20261130000000_user_settings.sql` — Creates per-user settings storage with authenticated-user RLS policies and an `updated_at` trigger. Apply the tracked settings migrations in order before deploying settings sync; `20261130073309_settings_backend.sql` adds the production-compatible `owner_id` / `settings` columns, and `20261205110929_backend_reliability_cleanup.sql` makes each policy accept either the authenticated `user_id` or matching text `owner_id`.

### User Settings Migration Verification

After applying the tracked settings migrations, run this read-only check in the Supabase SQL Editor (or `psql "$DATABASE_URL" -c '…'`) to verify RLS, all four owner-scoped policies, the required grants, and the timestamp trigger:

```sql
SELECT c.relrowsecurity AS rls_enabled
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relname = 'user_settings';
SELECT polname, polcmd, polqual, polwithcheck FROM pg_policy
WHERE polrelid = 'public.user_settings'::regclass;
SELECT grantee, privilege_type FROM information_schema.role_table_grants
WHERE table_schema = 'public' AND table_name = 'user_settings'
  AND grantee IN ('anon', 'authenticated', 'service_role');
SELECT tgname FROM pg_trigger
WHERE tgrelid = 'public.user_settings'::regclass AND NOT tgisinternal;
```

Expected: `rls_enabled = true`; authenticated SELECT/INSERT/UPDATE/DELETE policies require `auth.uid()` to match `user_id` or `owner_id`; `authenticated` has the DML grants those policies govern, `anon` has no table grants, and trigger `user_settings_set_updated_at` exists.

### Live Supabase RLS & Grants Verification SQL

After applying migrations, run the following read-only verification query in the **Supabase SQL Editor** to confirm that Row Level Security is enabled and forced (`relrowsecurity = true` and `relforcerowsecurity = true`), that `anon` and `authenticated` hold **zero** table privileges on `public.kavora_rag_documents`, and that the `service_role` policy and `owner_id` check constraint are installed:

```sql
-- 1. Verify RLS is both ENABLED and FORCED on public.kavora_rag_documents
SELECT
  n.nspname AS schema_name,
  c.relname AS table_name,
  c.relrowsecurity AS rls_enabled,
  c.relforcerowsecurity AS rls_forced
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname = 'kavora_rag_documents';
-- Expected: rls_enabled = true, rls_forced = true

-- 2. Verify anon and authenticated have ZERO privileges on kavora_rag_documents
SELECT
  grantee,
  privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name = 'kavora_rag_documents'
  AND grantee IN ('PUBLIC', 'anon', 'authenticated');
-- Expected: 0 rows returned

-- 3. Verify active RLS policies and CHECK constraint status
SELECT
  pol.polname AS policy_name,
  pol.polcmd AS command,
  ARRAY(
    SELECT rolname FROM pg_roles WHERE oid = ANY(pol.polroles)
  ) AS allowed_roles
FROM pg_policy pol
JOIN pg_class c ON c.oid = pol.polrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname = 'kavora_rag_documents';
-- Expected: kavora_rag_documents_service_role_only -> {service_role}
```

### Legacy Unowned RAG Rows (`owner_id IS NULL`) Runbook

Rows written to `public.kavora_rag_documents` prior to per-owner RAG isolation have `owner_id IS NULL`. Application queries strictly scope reads and mutations by authenticated cookie `owner_id`, so `NULL`-owner rows are never returned or auto-claimed, and `20261129000100_rag_rls_and_grants.sql` blocks any new `NULL` or blank `owner_id` writes via `kavora_rag_documents_owner_id_required_chk` (`NOT VALID`).

Follow these steps to inspect, purge, and finalize constraint validation once your deployment is live:

1. **Inspect legacy unowned rows** in the Supabase SQL Editor (or `psql`) to see whether any historical rows exist and back up anything you need to retain:
   ```sql
   SELECT count(*) AS legacy_unowned_rows
   FROM public.kavora_rag_documents
   WHERE owner_id IS NULL OR length(btrim(owner_id)) = 0;
   ```
2. **When to run the manual purge**: Only execute the purge **after** the updated Kavora server enforcing `KAVORA_OWNER_SECRET` and per-owner RAG isolation is deployed across all production instances and any desired legacy documents have been exported or re-indexed by their owners. Run `supabase/migrations/20261128000200_rag_purge_legacy.sql` manually:
   ```bash
   psql "$DATABASE_URL" -f supabase/migrations/20261128000200_rag_purge_legacy.sql
   ```
   _(Or run `DELETE FROM public.kavora_rag_documents WHERE owner_id IS NULL OR length(btrim(owner_id)) = 0;` directly in the Supabase SQL Editor.)_
3. **Validate the `CHECK` constraint**: Once `SELECT count(*) FROM public.kavora_rag_documents WHERE owner_id IS NULL;` returns `0`, promote `kavora_rag_documents_owner_id_required_chk` from `NOT VALID` to fully validated (`convalidated = true` without requiring a table rewrite):
   ```sql
   ALTER TABLE public.kavora_rag_documents
     VALIDATE CONSTRAINT kavora_rag_documents_owner_id_required_chk;

   -- Confirm convalidated = true:
   SELECT conname, convalidated
   FROM pg_constraint
   WHERE conname = 'kavora_rag_documents_owner_id_required_chk';
   ```

## Scripts

- `npm run dev` — start the development server
- `npm run build` — build for production
- `npm run start` — start the production server
- `npm run lint` — run ESLint
- `npm run typecheck` — run TypeScript checks (`tsc --noEmit`)
- `npm run test` — run tests with Vitest
- `npm run format` — format code with Prettier
- `npm run format:check` — check formatting with Prettier
- `npm run check` — run typecheck, lint, test, and build in order
- `npm run ux:voice-audit` — Playwright voice-dictation UX audit (needs `npx playwright install chromium`; drives the live composer with a stubbed recognizer and writes screenshots + a JSON report to `artifacts/voice-ux-audit/`)

### UX friction diagnostics

The invisible UX collector sends only allowlisted route categories, generic control types,
viewport buckets and numeric metrics. It does not send text, element IDs, URLs or user
identifiers. Run the UX migration to persist aggregates in Supabase; without Supabase,
aggregates are ephemeral and process-local (not suitable for serverless diagnostics).
Set the server-only `UX_TELEMETRY_REPORT_TOKEN` to protect GET `/api/telemetry/ux`.
For the scheduled audit configure repository secrets `UX_TELEMETRY_REPORT_TOKEN` and
variable `UX_TELEMETRY_REPORT_URL` (the HTTPS URL of that endpoint). The runner audits
source statically; findings are review hints, not proof of browser layout or UX defects.

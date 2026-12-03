# Principal Backend & Security Hardening — implementation spec and plan

Date: 2026-12-03  
Branch: `arena/ce4c2cd0-kavora`  
Baseline: `291541680d20cf0e14ae593ebfb5ce5e19c00996`

## Binding constraints

- Keep exactly the 22 existing `src/app/api/**/route.ts` files; add no endpoints.
- Spec first, then a failing regression test, then the smallest production change, then refactor.
- Production owner-scoped persistence never falls back to a shared owner or memory. Development/test memory fallback is explicit and never represented as durable.
- Secrets stay server-side and are never included in response bodies, SSE, logs, cache keys returned to clients, or browser environment variables.
- Use the installed Next.js 16 route-handler documentation and platform type declarations. Supabase, Upstash, and Gemini are called through their documented HTTP contracts; no SDK for them is installed.
- Do not weaken existing tests to make a redesign pass. Update a test only when this spec intentionally changes its public contract, and retain equivalent security coverage.

## Shared HTTP contract

- JSON request bodies are decoded with both declared-length and streamed-byte ceilings. Invalid JSON/shape/types/bounds: `400`; oversized body/field quota: `413`; unsupported media type where enforced: `415`.
- Missing production owner signing configuration: `503 OWNER_IDENTITY_UNAVAILABLE`. Missing durable production persistence: `503 PERSISTENCE_UNAVAILABLE`.
- A supplied invalid/expired owner credential: `401 OWNER_UNAUTHORIZED`; an absent credential in development/test may mint the documented development identity, and in production may mint a new signed identity. Cross-site mutation: `403 CROSS_ORIGIN_REJECTED`.
- Rate-limit backend unavailable in fail-closed production: `503 RATE_LIMIT_BACKEND_UNAVAILABLE`, never an accidental `500` or fail-open request. Exhausted quota: `429` with `Retry-After` and bounded rate headers.
- Concurrency conflict: `409`; owner-hidden missing row: `404`; upstream rejection: `502`/sanitized coded response; unexpected exception: fixed `500` response without upstream text.
- Owner, credential, provider, telemetry, settings, research, and tool responses are `Cache-Control: no-store`. Only deterministic public favicon/visual responses retain explicit public caching.
- Request cancellation is composed with upstream deadlines. Cleanup (`reader.releaseLock`, abort listener removal, timers, stream close) runs on success, malformed input, cancellation, and exceptions.

## Existing route inventory and acceptance specs

| Existing route | Methods | Required behavior and hardening scope |
|---|---|---|
| `/api/artifacts` | GET, POST | Owner + distributed limits; bounded strict artifact input; quotas before RPC; preserve 201 create/200 revise and owner isolation. |
| `/api/artifacts/[id]` | GET, DELETE | Same owner/origin policy as other DB routes; bounded ID; fail-closed limiter and persistence; single atomic lineage write. |
| `/api/chat` | POST | Strict chat schema; bounded body; BYOK/server/keyless-cloud lane selection; request signal reaches every provider/tool call; watchdogs emit coded errors rather than hanging or fabricating completion. |
| `/api/chat/speculate` | POST | Owner-scoped speculative cache only; production owner failure returns 503 (no IP-shared fallback); bounded body; deadline and disconnect abort all provider work; no credentials cached. |
| `/api/favicon` | GET | Strict hostname normalization and XML escaping; deterministic SVG only; no outbound fetch/open redirect; public cache remains bounded. |
| `/api/health` | GET | IP limit; readiness reflects actual configuration; optional probe requires constant-time owner-secret authorization, no-store, bounded abortable upstream call, and never returns key material. |
| `/api/live-token` | POST | Same-origin + IP/owner limits before mint; no body or `{}` only; constrained single-use Gemini token; server-only standing key; actionable disabled/unconfigured/rate/upstream codes; cancellation and cleanup. |
| `/api/live-tool` | POST | Owner + same-origin + limits; strict tool name/query bounds; provider failures become bounded safe tool results; abort upstream on disconnect. |
| `/api/providers/verify` | POST | Strict provider/model/key schema and body cap; rate limit; BYOK probe bounded by request + timeout; sanitized results; kill switch only affects server keys. |
| `/api/rag/index` | POST, DELETE | Verified owner + same-origin + limits; strict bounded documents/IDs; atomic whole-owner replace and atomic ID deletion via reviewed Postgres RPCs; memory only outside production. |
| `/api/rag/query` | POST | Verified owner + limits; streamed body cap; bounded query/category/options; owner-filtered hydration/results; no owner namespace leakage. |
| `/api/research` | POST | Same-origin; strict fast/deep schemas; separate limits; search/synthesis/provider cancellation; deep SSE has terminal error semantics, bounded duration, owner run record, cleanup. |
| `/api/research/[runId]/steer` | POST | Owner + origin + limits; strict UUID/action schema; hidden foreign run = 404; queued signals are atomically appended/drained in Redis. |
| `/api/settings` | GET, PATCH | Supabase Auth required; validated strict patch; user RLS token; no service-role impersonation; conditional write prevents lost updates; unavailable storage = 503. |
| `/api/telemetry` | GET | Metadata-only, bounded aggregate output, no-store; no prompts/completions/provider errors/secrets. |
| `/api/telemetry/ux` | GET, POST | Origin + IP limit + 16 KiB streamed cap for ingest; strict normalized aggregates; constant-time report token; storage failures = 503; no raw client content. |
| `/api/threads` | GET, POST, DELETE | Owner + origin + limits; strict query/body/version; bounded quotas; bulk delete is one repository transaction/RPC rather than per-thread N+1 work. |
| `/api/threads/[id]` | GET, PATCH, DELETE | Same owner contract; bounded ID/body; ETag/If-Match conflicts; one CAS RPC for each multi-table mutation. |
| `/api/tools` | GET, POST | Same-origin execution; strict tool registry validation; per-IP limit; network kill switch; abortable execution; sanitized upstream/execution errors. |
| `/api/user/delete-data` | POST, DELETE | Explicit validated scope (bare request retains documented `all`); owner + auth verification; one reviewed transaction RPC across requested thread/artifact/RAG/settings rows; no partial success; local indexes invalidated after commit. |
| `/api/user/export` | GET | Owner + limits; complete deterministic export with accurate incomplete-data warnings; bounded paged upstream reads and cancellation; attachment no-store; never exports another owner. |
| `/api/visuals` | GET | Bounded query and IP limit; Wikimedia/Wikimedia-only HTTPS cards; outbound request has deadline + caller cancellation; malformed upstream data yields safe empty results. |

## Voice end-to-end findings to pin with tests

1. **Disproved during RED:** an independent test showed the browser already sends `generationConfig.responseModalities: ['AUDIO']`. No audio-setup production change is needed. `gemini-3.8-live` also remains unchanged because current Google documentation confirms it is a valid stable Live model.
2. **Confirmed error-contract loss:** `defaultFetchToken` collapses every non-2xx/malformed response into a generic error and the React hook narrows all configuration, disabled, owner-auth, rate-limit, and upstream failures to `unavailable`. Preserve a small allowlisted failure code and map it to an actionable fixed message.
3. **Startup robustness:** the existing active guard already deduplicates overlapping starts (passing control test). A socket that never completes setup has no timeout, however; add a bounded setup timeout that releases audio/socket resources.
4. **Preserve existing controls:** constrained endpoint, single use, one-minute new-session expiry, 30-minute message expiry, standing key only in `x-goog-api-key`, owner cookie, no-store, body cap, and per-client throttles.

## Chat/provider and concurrency findings to pin with tests

- Preserve the already-present `request.signal` propagation into `createChatStream` and provider watchdogs. Add cancellation/failover tests at the public route rather than duplicating implementation details.
- Reject malformed upstream SSE/upstream non-2xx without exposing bodies; keyless-cloud failures must use the same failover path as BYOK/server-provider failures.
- Rate-limit backend exceptions must become explicit fail-open development or fail-closed production responses according to `KAVORA_RATE_LIMIT_FAIL_CLOSED`.
- Redis steering currently acknowledges non-atomic read/modify/write races. Replace with bounded Redis Lua operations for push/take, with validated JSON and TTL preservation; memory remains synchronous/atomic per operation.
- Settings read/upsert currently permits lost updates. Use a user-token conditional update (and conflict-safe initial insert) with `409` on a stale version.
- Repository CAS RPC already makes thread/message/artifact writes atomic. Bulk deletion should use one in-memory transaction before that RPC, not repeated clones/reindexes.
- RAG whole-owner replacement currently upserts then deletes one row at a time. Delete-data currently commits three domains independently. Add reviewed transaction functions with `FORCE RLS`, service-role-only execution, fixed `search_path`, owner checks, bounded JSON shapes, and no `PUBLIC`/`anon`/`authenticated` grants.

## Red-green-refactor batches

1. **Voice contract:** add independent audio-setup, token-response, actionable-error, duplicate-start, and setup-timeout tests; run and observe intended failures; implement; rerun voice/live-token suites.
2. **Shared request/rate-limit hardening:** add owner invalid-credential, fail-closed limiter, streamed cap, cancellation, and sanitization tests; implement shared helpers with the smallest route diffs; rerun security/rate-limit/route suites.
3. **Atomic persistence:** add SQL static-security assertions and behavior tests proving one atomic RPC for RAG replace/delete and owner wipe, settings stale-write conflict, and one repository bulk mutation; add migration; implement adapters/routes; rerun repository/RAG/settings/export/delete tests.
4. **Research/tools/providers/remaining routes:** add cancellation, malformed upstream, Redis concurrency, bounds, and failure-status tests; implement only demonstrated gaps; rerun their suites and audit all 22 rows above.
5. **Final verification:** check exact route-file inventory against baseline, inspect final diff for secrets/new endpoints/grants, run `npm run typecheck`, `npm run lint`, `npm run test`, `npm run build` separately for diagnosis, then a fresh `npm run check` in the required order. Do not claim success from partial or historical runs.

## Verification notes / ledger

- Baseline `npm run check` initially stopped at TypeScript because the skill installer generated a duplicate `agent/skills/systematic-debugging/condition-based-waiting-example.ts` with unresolved example imports. The required `.agents/skills` installation is retained; duplicate `agent/` and `.claude/` installer outputs were removed. Re-run after this correction before attributing later failures to production changes.
- The first provisional suspicion that `gemini-3.8-live` was invalid was disproved by current Google model documentation; it remains unchanged.
- No live Supabase/Gemini credentials are required or used by tests. All network behavior is tested with explicit fakes.

### Implemented and verified batches

- **Voice:** allowlisted actionable token failures, centralized fixed UI messages, strict token/WebSocket validation, and a 15-second setup timeout are implemented. Independent controls proved the existing AUDIO setup and duplicate-start guard were already correct. Focused Voice suites: 28 tests passed.
- **Shared failure boundaries:** speculation no longer falls back to an IP-shared private cache; owner rate-limit exceptions map to the safe 503 contract; owner-associated errors consistently receive `Cache-Control: no-store`; RAG owner configuration errors use the typed 503 envelope.
- **Atomic persistence:** migration `20261203130000_principal_backend_hardening.sql` adds owner-checked RAG replace/delete RPCs and a full owner-data deletion RPC, forces RLS on repository tables, and keeps function execution service-role-only. RAG replacement is one RPC; full deletion preserves chat detachment, full-wipe artifact deletion, verified-Auth settings deletion, POST/DELETE scope behavior, and `deletedAt`.
- **Concurrency:** Redis steering push/take use atomic Lua scripts with signal caps and TTL preservation. Settings uses `If-Match` plus a conditional PostgREST update or conflict-safe first insert, returning `409 VERSION_CONFLICT` instead of overwriting a newer row.
- **Cancellation and bounds:** Wikimedia, Supabase Auth, PostgREST repository reads/writes, settings/export, and deletion calls compose request cancellation with bounded deadlines. Repository table reads and memory export pagination have explicit row ceilings. Existing chat/provider watchdogs and route-signal propagation were retained.
- **Regression evidence:** a fresh final `npm run check` passed TypeScript, ESLint, all 115 test files / 1,180 tests, and the Next.js 16.4.6 production build. The sandbox ran Node 22.22.3 despite the package declaring Node 24.x; this environment distinction does not replace deployment verification on the declared runtime.

### Deployment order

Apply `supabase/migrations/20261203130000_principal_backend_hardening.sql` before or atomically with deployment of the corresponding application changes. The new RAG and deletion adapters intentionally do not fall back to the old non-atomic multi-request writes: if the functions are absent, they return sanitized persistence failures. Existing repository thread writes continue using `kavora_replace_thread_records`; the migration changes that function to security-invoker execution so forced RLS does not break service-role access.

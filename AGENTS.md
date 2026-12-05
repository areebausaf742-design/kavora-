<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Principal Backend & Security Architecture (Strict Rules)

1. **Zero New Routes**: NEVER create new files or endpoints under `src/app/api/**`. Only harden, optimize, and fix existing routes.

2. **Spec-First + Red-Green-Refactor TDD (`superpowers`)**: Before modifying any route, write a concise spec and add/update Vitest tests in `tests/` covering normal flow, malformed inputs, auth failures, rate limits, and upstream provider failures. Watch each new regression test fail for the intended reason before changing production code, then make the smallest fix and refactor with tests green.

3. **Version-Exact Knowledge**: Inspect `node_modules/next/dist/docs/` and installed TypeScript `.d.ts` definitions before calling Next.js 16, Supabase, Upstash Redis, or Gemini/AI SDK APIs. Do not rely on remembered APIs or model names.

4. **Zero Secret Leakage (`trailofbits`)**: Never expose `SUPABASE_SERVICE_ROLE_KEY`, `KAVORA_OWNER_SECRET`, `UPSTASH_REDIS_REST_TOKEN`, `TAVILY_SEARCH_API_KEY`, or any `*_API_KEY` in client bundles (`NEXT_PUBLIC_*`) or error logs. Sanitize all upstream error messages before returning JSON/SSE; log only fixed, credential-free diagnostics.

5. **Fail-Closed Auth & Persistence**: All owner-scoped routes (`/api/threads`, `/api/artifacts`, `/api/rag/*`, `/api/live-token`) must verify the signed `kavora_owner` cookie via `getOwner()` and fail closed (`401`/`503`) in production if `KAVORA_OWNER_SECRET` or Supabase persistence is unconfigured. Never fall back to a shared owner or anonymous persistence in production.

6. **Atomic Postgres & Forced RLS (`supabase-postgres-best-practices`)**: All multi-table writes must run atomically through the `kavora_replace_thread_records` Postgres RPC (or another explicitly reviewed transaction-scoped RPC) with forced RLS and zero `anon`/`authenticated` grants. Never emulate a multi-table transaction with independent PostgREST writes.

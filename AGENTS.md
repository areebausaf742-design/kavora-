# Kavora agent rules

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Superpowers workflow

- Before starting a task, read `.agents/skills/using-superpowers/SKILL.md` and load the applicable Superpowers skill(s) from `.agents/skills/`. Follow the parts that fit this Arena environment and repository; do not claim unavailable tools (such as subagents) or override higher-priority instructions.
- For a task with an existing implementation plan, use `.agents/skills/executing-plans/SKILL.md`; for implementation, use the relevant TDD/debugging and verification skills.

## Truth and quality

- Do not invent APIs, behavior, sources, or test results. Inspect the current code and installed-version documentation before making claims or changes; state uncertainty when it remains.
- Avoid generic UI templates, filler, fake metrics, and decorative AI slop. Make product-specific, accessible, responsive choices and use the `ui-ux-pro-max` skill as the primary UI reference.
- Before UI changes, inspect Kavora's existing design tokens and components. Keep visual and interaction patterns coherent with the product; verify important screens in a browser when available.

## Backend and security

- Do not add API routes under `src/app/api/**` unless the user explicitly authorizes a new route.
- Keep secrets server-side. Never place service-role keys, owner secrets, provider keys, or other credentials in client bundles, URLs, or logs. Sanitize upstream errors.
- Enforce owner-scoped authorization and fail closed when required auth or persistence configuration is missing. Preserve Supabase RLS and least-privilege grants.
- Keep multi-table writes atomic through the existing reviewed Postgres RPC/transaction pattern; do not split them into independent PostgREST writes.
- Read the installed Next.js/Supabase documentation before using version-sensitive APIs. Use the Supabase skills in `.agents/skills/` for Supabase and Postgres work.

## Changes and verification

- For route, auth, database, or provider changes, write/update focused tests first, then implement the smallest safe change.
- Run the relevant tests and checks before saying work is complete. Report exactly what was run and any failures; never claim unrun checks passed.
- Do not change production data, secrets, or deployment configuration without explicit user authorization.

## Audit and operations verification

- See `docs/TESTING.md` for exact test-layer boundaries and focused commands. `npm test` does not run PostgreSQL integration: run `npm run test:db` against a dedicated disposable loopback cluster for migration/RLS/RPC/connection-store changes. Never point `TEST_DATABASE_URL` at a shared or production cluster; the harness creates roles and databases.
- MCP transport/security changes require `npm run test:mcp` (real TLS + official SDK), not just injected fetch mocks. OAuth/runtime changes require `npm run test:oauth` / `npm run test:runtime` plus relevant PostgreSQL tests.
- Use `npm run validate:env` for offline configuration diagnostics; it never proves service connectivity. Do not log environment values. Use synthetic configuration in CI, never production credentials.
- Follow `docs/PRODUCTION_RUNBOOK.md` for migration history reconciliation, preflight, backup and separate constraint validation. Destructive maintenance belongs in `supabase/operations/`, never an automatic migration. Do not automatically repair migration history, assign orphan ownership, or delete rows.
- Before requesting/merging a PR: run typecheck, lint, the full Vitest suite, relevant database and browser checks, and a production build. Verify the actual PR head's CI results and conflict status; do not substitute local tests for pending/failed CI. Keep the Arena-managed branch/workspace intact.

# Kavora Autopilot

## Stage 1: durable worker foundation

The Stage 1 migration adds a private Postgres job queue, schedules, worker heartbeats,
lease-based claims, idempotency keys, capped retries, and retained job results. Concurrent
workers claim rows with `FOR UPDATE SKIP LOCKED`; a crashed worker's job becomes eligible
again after its lease expires. Job handlers must remain idempotent because a worker can
finish an external side effect and crash before acknowledging the job.

The only enabled job type is `worker_heartbeat`. This validates the queue lifecycle; it
does not yet run product analytics, backend diagnostics, AI research, code changes, Gmail
notifications, or GitHub PR creation. Those belong to later stages and must add reviewed,
allowlisted handlers rather than executing arbitrary queued payloads.

The worker is a separate Node.js 24 process, not a Next.js route, browser timer, or
Vercel function. It uses the existing Supabase URL and server-only service role key. The
worker is disabled unless `AUTOPILOT_WORKER_ENABLED=on`; it validates HTTPS URLs, bounds
poll/lease settings, uses request timeouts, emits structured logs without provider response
bodies, and exits cleanly on `SIGINT`/`SIGTERM`.

## Running and deployment state

Run the worker with `npm run autopilot:worker` after applying the tracked Supabase
migrations and configuring the worker's server-only environment. Never set these values
with a `NEXT_PUBLIC_` prefix. Each process receives a unique worker ID, even when replicas
share the same configured ID prefix.

This repository change does not apply the migration, create a Fly.io app, configure
credentials, or start a cloud worker. The selected monthly budget is $0, so no billable
worker has been provisioned. Continuous operation, production recovery, and queue
behavior remain unverified until the migration is applied and a funded remote worker is
deployed and observed.

The heartbeat schedule runs every 15 minutes. Job attempts are capped at 3 for this
schedule, with exponential retry delay capped at one hour. Completed and dead jobs are
retained for audit; no cleanup job is installed. There is no model/API spend in this
stage, but later AI, search, email, or GitHub execution must add explicit budget accounting,
concurrency caps, alerting, and failure handling before it is enabled.

## Infrastructure direction

- Reuse Supabase Postgres for operational records and queue state; no queue service or
  database dependency is added.
- Run a dedicated remote Node worker for polling and scheduling. Vercel functions remain
  request-bound and are not the worker host.
- Use GitHub Actions' ephemeral runners for later isolated coding and test jobs. The
  existing CI workflows are not a persistent scheduler.
- Send emails only after an authorized Gmail or secure email provider is configured and
  a real delivery test succeeds. No mail credentials or delivery integration are present
  in this stage.

create table public.kavora_autopilot_jobs (
  job_id uuid primary key default gen_random_uuid(),
  job_type text not null check (job_type in ('worker_heartbeat')),
  idempotency_key text not null unique check (char_length(idempotency_key) between 1 and 200),
  status text not null default 'queued'
    check (status in ('queued', 'running', 'succeeded', 'dead')),
  priority smallint not null default 0,
  payload jsonb not null default '{}'::jsonb
    check (jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 8192),
  result jsonb
    check (result is null or (jsonb_typeof(result) = 'object' and octet_length(result::text) <= 8192)),
  attempt_count smallint not null default 0 check (attempt_count >= 0),
  max_attempts smallint not null default 5 check (max_attempts between 1 and 10),
  available_at timestamptz not null default now(),
  lease_expires_at timestamptz,
  locked_by text,
  last_worker_id text,
  last_error_code text check (last_error_code is null or last_error_code ~ '^[a-z0-9._-]{1,64}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  constraint kavora_autopilot_jobs_lease_state_chk check (
    (status = 'running' and locked_by is not null and lease_expires_at is not null)
    or (status <> 'running' and locked_by is null and lease_expires_at is null)
  )
);

create index kavora_autopilot_jobs_claim_idx
  on public.kavora_autopilot_jobs (priority desc, available_at, created_at)
  where status in ('queued', 'running');

create table public.kavora_autopilot_job_attempts (
  attempt_id bigint generated always as identity primary key,
  job_id uuid not null references public.kavora_autopilot_jobs (job_id),
  attempt_number smallint not null check (attempt_number between 1 and 10),
  worker_id text not null check (char_length(worker_id) between 1 and 128),
  status text not null check (status in ('running', 'retry', 'succeeded', 'dead')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  error_code text check (error_code is null or error_code ~ '^[a-z0-9._-]{1,64}$'),
  unique (job_id, attempt_number),
  check (
    (status = 'running' and finished_at is null)
    or (status <> 'running' and finished_at is not null)
  )
);

create index kavora_autopilot_job_attempts_job_idx
  on public.kavora_autopilot_job_attempts (job_id, attempt_number desc);

create table public.kavora_autopilot_schedules (
  schedule_id text primary key check (char_length(schedule_id) between 1 and 100),
  job_type text not null check (job_type in ('worker_heartbeat')),
  interval_seconds integer not null check (interval_seconds between 60 and 86400),
  next_run_at timestamptz not null,
  enabled boolean not null default true,
  priority smallint not null default 0,
  payload jsonb not null default '{}'::jsonb
    check (jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 8192),
  max_attempts smallint not null default 3 check (max_attempts between 1 and 10),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index kavora_autopilot_schedules_due_idx
  on public.kavora_autopilot_schedules (next_run_at)
  where enabled;

create table public.kavora_autopilot_workers (
  worker_id text primary key check (char_length(worker_id) between 1 and 128),
  status text not null check (status in ('idle', 'working', 'offline')),
  current_job_id uuid references public.kavora_autopilot_jobs (job_id) on delete set null,
  last_seen_at timestamptz not null default now(),
  started_at timestamptz not null default now()
);

alter table public.kavora_autopilot_jobs enable row level security;
alter table public.kavora_autopilot_job_attempts enable row level security;
alter table public.kavora_autopilot_schedules enable row level security;
alter table public.kavora_autopilot_workers enable row level security;

revoke all on table public.kavora_autopilot_jobs from public, anon, authenticated;
revoke all on table public.kavora_autopilot_job_attempts from public, anon, authenticated;
revoke all on table public.kavora_autopilot_schedules from public, anon, authenticated;
revoke all on table public.kavora_autopilot_workers from public, anon, authenticated;
grant all on table public.kavora_autopilot_jobs to service_role;
grant all on table public.kavora_autopilot_job_attempts to service_role;
grant all on table public.kavora_autopilot_schedules to service_role;
grant all on table public.kavora_autopilot_workers to service_role;

create or replace function public.kavora_autopilot_enqueue_job(
  p_job_type text,
  p_idempotency_key text,
  p_priority smallint default 0,
  p_payload jsonb default '{}'::jsonb,
  p_max_attempts smallint default 5
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job_id uuid;
begin
  if p_job_type <> 'worker_heartbeat'
     or p_idempotency_key is null
     or char_length(p_idempotency_key) not between 1 and 200
     or p_max_attempts not between 1 and 10
     or p_payload is null
     or jsonb_typeof(p_payload) <> 'object'
     or octet_length(p_payload::text) > 8192 then
    raise exception 'invalid autopilot job';
  end if;

  insert into public.kavora_autopilot_jobs (
    job_type, idempotency_key, priority, payload, max_attempts
  )
  values (
    p_job_type, p_idempotency_key, p_priority, p_payload, p_max_attempts
  )
  on conflict (idempotency_key) do nothing
  returning job_id into v_job_id;

  if v_job_id is null then
    select j.job_id
      into v_job_id
      from public.kavora_autopilot_jobs as j
     where j.idempotency_key = p_idempotency_key;
  end if;

  return v_job_id;
end;
$$;

create or replace function public.kavora_autopilot_claim_job(
  p_worker_id text,
  p_lease_seconds integer default 300
)
returns setof public.kavora_autopilot_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_schedule public.kavora_autopilot_schedules%rowtype;
  v_job public.kavora_autopilot_jobs%rowtype;
begin
  if p_worker_id is null
     or char_length(p_worker_id) not between 1 and 128
     or p_lease_seconds not between 30 and 3600 then
    raise exception 'invalid worker claim';
  end if;

  insert into public.kavora_autopilot_workers (worker_id, status, last_seen_at)
  values (p_worker_id, 'idle', now())
  on conflict (worker_id) do update
    set status = 'idle',
        current_job_id = null,
        last_seen_at = excluded.last_seen_at;

  for v_schedule in
    select s.*
      from public.kavora_autopilot_schedules as s
     where s.enabled and s.next_run_at <= now()
     order by s.next_run_at
     limit 10
     for update skip locked
  loop
    perform public.kavora_autopilot_enqueue_job(
      v_schedule.job_type,
      v_schedule.schedule_id || ':' || extract(epoch from v_schedule.next_run_at)::bigint::text,
      v_schedule.priority,
      v_schedule.payload,
      v_schedule.max_attempts
    );

    update public.kavora_autopilot_schedules
       set next_run_at = now() + make_interval(secs => v_schedule.interval_seconds),
           updated_at = now()
     where schedule_id = v_schedule.schedule_id;
  end loop;

  update public.kavora_autopilot_jobs as j
     set status = 'dead',
         locked_by = null,
         lease_expires_at = null,
         last_error_code = 'lease_expired',
         completed_at = now(),
         updated_at = now()
   where j.status = 'running'
     and j.lease_expires_at <= now()
     and j.attempt_count >= j.max_attempts;

  update public.kavora_autopilot_job_attempts as a
     set status = 'dead',
         error_code = coalesce(a.error_code, 'lease_expired'),
         finished_at = now()
    from public.kavora_autopilot_jobs as j
   where a.job_id = j.job_id
     and a.attempt_number = j.attempt_count
     and a.status = 'running'
     and j.status = 'dead';

  select j.*
    into v_job
    from public.kavora_autopilot_jobs as j
   where (
     (j.status = 'queued' and j.available_at <= now())
     or (j.status = 'running' and j.lease_expires_at <= now()
         and j.attempt_count < j.max_attempts)
   )
   order by j.priority desc, j.available_at, j.created_at
   limit 1
   for update skip locked;

  if not found then
    return;
  end if;

  if v_job.status = 'running' then
    update public.kavora_autopilot_job_attempts
       set status = 'retry',
           error_code = 'lease_expired',
           finished_at = now()
     where job_id = v_job.job_id
       and attempt_number = v_job.attempt_count
       and status = 'running';
  end if;

  update public.kavora_autopilot_jobs
     set status = 'running',
         attempt_count = attempt_count + 1,
         locked_by = p_worker_id,
         last_worker_id = p_worker_id,
         lease_expires_at = now() + make_interval(secs => p_lease_seconds),
         last_error_code = null,
         updated_at = now()
   where job_id = v_job.job_id
  returning * into v_job;

  insert into public.kavora_autopilot_job_attempts (
    job_id, attempt_number, worker_id, status
  )
  values (
    v_job.job_id, v_job.attempt_count, p_worker_id, 'running'
  );

  update public.kavora_autopilot_workers
     set status = 'working',
         current_job_id = v_job.job_id,
         last_seen_at = now()
   where worker_id = p_worker_id;

  return next v_job;
end;
$$;

create or replace function public.kavora_autopilot_renew_job_lease(
  p_job_id uuid,
  p_worker_id text,
  p_lease_seconds integer default 300
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_updated boolean;
begin
  if p_lease_seconds not between 30 and 3600 then
    raise exception 'invalid lease duration';
  end if;

  update public.kavora_autopilot_jobs
     set lease_expires_at = now() + make_interval(secs => p_lease_seconds),
         updated_at = now()
   where job_id = p_job_id
     and status = 'running'
     and locked_by = p_worker_id;

  v_updated := found;

  if v_updated then
    update public.kavora_autopilot_workers
       set last_seen_at = now()
     where worker_id = p_worker_id;
  end if;

  return v_updated;
end;
$$;

create or replace function public.kavora_autopilot_complete_job(
  p_job_id uuid,
  p_worker_id text,
  p_result jsonb default '{}'::jsonb
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_updated boolean;
begin
  if p_result is null
     or jsonb_typeof(p_result) <> 'object'
     or octet_length(p_result::text) > 8192 then
    raise exception 'invalid autopilot result';
  end if;

  update public.kavora_autopilot_jobs
     set status = 'succeeded',
         result = p_result,
         locked_by = null,
         lease_expires_at = null,
         completed_at = now(),
         updated_at = now()
   where job_id = p_job_id
     and status = 'running'
     and locked_by = p_worker_id;

  v_updated := found;

  if v_updated then
    update public.kavora_autopilot_job_attempts
       set status = 'succeeded',
           finished_at = now()
     where job_id = p_job_id
       and attempt_number = (
         select j.attempt_count
           from public.kavora_autopilot_jobs as j
          where j.job_id = p_job_id
       )
       and worker_id = p_worker_id
       and status = 'running';

    update public.kavora_autopilot_workers
       set status = 'idle',
           current_job_id = null,
           last_seen_at = now()
     where worker_id = p_worker_id;
  end if;

  return v_updated;
end;
$$;

create or replace function public.kavora_autopilot_fail_job(
  p_job_id uuid,
  p_worker_id text,
  p_error_code text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  if p_error_code is null or p_error_code !~ '^[a-z0-9._-]{1,64}$' then
    raise exception 'invalid autopilot error code';
  end if;

  update public.kavora_autopilot_jobs
     set status = case when attempt_count >= max_attempts then 'dead' else 'queued' end,
         available_at = case
           when attempt_count >= max_attempts then available_at
           else now() + make_interval(secs => least(3600, 15 * power(2, least(attempt_count - 1, 8))::integer))
         end,
         locked_by = null,
         lease_expires_at = null,
         last_error_code = p_error_code,
         completed_at = case when attempt_count >= max_attempts then now() else null end,
         updated_at = now()
   where job_id = p_job_id
     and status = 'running'
     and locked_by = p_worker_id
  returning status into v_status;

  if v_status is not null then
    update public.kavora_autopilot_job_attempts
       set status = case when v_status = 'dead' then 'dead' else 'retry' end,
           error_code = p_error_code,
           finished_at = now()
     where job_id = p_job_id
       and attempt_number = (
         select j.attempt_count
           from public.kavora_autopilot_jobs as j
          where j.job_id = p_job_id
       )
       and worker_id = p_worker_id
       and status = 'running';

    update public.kavora_autopilot_workers
       set status = 'idle',
           current_job_id = null,
           last_seen_at = now()
     where worker_id = p_worker_id;
  end if;

  return v_status;
end;
$$;

create or replace function public.kavora_autopilot_release_worker(p_worker_id text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_updated boolean;
begin
  update public.kavora_autopilot_workers
     set status = 'offline',
         current_job_id = null,
         last_seen_at = now()
   where worker_id = p_worker_id
     and current_job_id is null;

  v_updated := found;
  return v_updated;
end;
$$;

revoke all on function public.kavora_autopilot_enqueue_job(text, text, smallint, jsonb, smallint)
  from public, anon, authenticated;
revoke all on function public.kavora_autopilot_claim_job(text, integer)
  from public, anon, authenticated;
revoke all on function public.kavora_autopilot_renew_job_lease(uuid, text, integer)
  from public, anon, authenticated;
revoke all on function public.kavora_autopilot_complete_job(uuid, text, jsonb)
  from public, anon, authenticated;
revoke all on function public.kavora_autopilot_fail_job(uuid, text, text)
  from public, anon, authenticated;
revoke all on function public.kavora_autopilot_release_worker(text)
  from public, anon, authenticated;
grant execute on function public.kavora_autopilot_enqueue_job(text, text, smallint, jsonb, smallint)
  to service_role;
grant execute on function public.kavora_autopilot_claim_job(text, integer)
  to service_role;
grant execute on function public.kavora_autopilot_renew_job_lease(uuid, text, integer)
  to service_role;
grant execute on function public.kavora_autopilot_complete_job(uuid, text, jsonb)
  to service_role;
grant execute on function public.kavora_autopilot_fail_job(uuid, text, text)
  to service_role;
grant execute on function public.kavora_autopilot_release_worker(text)
  to service_role;

insert into public.kavora_autopilot_schedules (
  schedule_id, job_type, interval_seconds, next_run_at, priority, max_attempts
)
values (
  'worker-heartbeat', 'worker_heartbeat', 900, now(), -10, 3
)
on conflict (schedule_id) do nothing;

notify pgrst, 'reload schema';

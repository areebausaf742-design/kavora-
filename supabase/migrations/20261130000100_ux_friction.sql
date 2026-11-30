-- Aggregate-only UX diagnostics. No raw events or user identifiers are stored.
create table if not exists public.kavora_ux_friction_hotspots (
  event_type text not null,
  route_path text not null,
  selector text not null,
  viewport_bucket text not null,
  event_count bigint not null default 0,
  interaction_count bigint not null default 0,
  total_latency_ms bigint not null default 0,
  max_latency_ms integer not null default 0,
  primary key (event_type, route_path, selector, viewport_bucket)
);
alter table public.kavora_ux_friction_hotspots enable row level security;
revoke all on public.kavora_ux_friction_hotspots from public, anon, authenticated;
grant select, insert, update on public.kavora_ux_friction_hotspots to service_role;

create or replace function public.kavora_record_ux_friction(p_events jsonb)
returns void language sql security invoker set search_path = public as $$
  insert into public.kavora_ux_friction_hotspots
    (event_type, route_path, selector, viewport_bucket, event_count, interaction_count, total_latency_ms, max_latency_ms)
  select e->>'event_type', e->>'route_path', e->>'selector', e->>'viewport_bucket',
    count(*), sum((e->>'interaction_count')::integer), sum((e->>'latency_ms')::integer), max((e->>'latency_ms')::integer)
  from jsonb_array_elements(p_events) e
  group by 1,2,3,4
  on conflict (event_type, route_path, selector, viewport_bucket) do update set
    event_count = kavora_ux_friction_hotspots.event_count + excluded.event_count,
    interaction_count = kavora_ux_friction_hotspots.interaction_count + excluded.interaction_count,
    total_latency_ms = kavora_ux_friction_hotspots.total_latency_ms + excluded.total_latency_ms,
    max_latency_ms = greatest(kavora_ux_friction_hotspots.max_latency_ms, excluded.max_latency_ms);
$$;
revoke all on function public.kavora_record_ux_friction(jsonb) from public, anon, authenticated;
grant execute on function public.kavora_record_ux_friction(jsonb) to service_role;

-- Durable foundations for Kavora's seven product pillars.
-- The product currently identifies anonymous workspaces by owner_id and performs
-- persistence through server-owned service-role calls. These tables therefore
-- keep RLS enabled and expose no direct anon/authenticated table access.

begin;

create extension if not exists pgcrypto;

create table if not exists public.kavora_conversation_spaces (
  id uuid primary key default gen_random_uuid(),
  owner_id text not null,
  name text not null,
  description text,
  pinned_thread_ids text[] not null default '{}',
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint kavora_conversation_spaces_name_length check (char_length(name) between 1 and 120)
);

create table if not exists public.kavora_thread_branches (
  id uuid primary key default gen_random_uuid(),
  owner_id text not null,
  parent_thread_id text not null,
  branched_from_message_id text not null,
  child_thread_id text not null,
  branch_title text,
  created_at timestamptz not null default now(),
  constraint kavora_thread_branches_distinct_threads check (parent_thread_id <> child_thread_id)
);

create table if not exists public.kavora_message_provenance (
  owner_id text not null,
  message_id text not null,
  source_index integer not null,
  title text not null,
  url text not null,
  domain text,
  snippet text,
  quote text,
  credibility_label text,
  retrieved_at timestamptz not null default now(),
  primary key (owner_id, message_id, source_index),
  constraint kavora_message_provenance_positive_index check (source_index > 0),
  constraint kavora_message_provenance_safe_url check (url ~* '^https?://')
);

create table if not exists public.kavora_multimodal_assets (
  id uuid primary key default gen_random_uuid(),
  owner_id text not null,
  thread_id text,
  message_id text,
  file_name text not null,
  mime_type text not null,
  size_bytes bigint not null default 0,
  extracted_text text,
  extraction_status text not null default 'pending',
  created_at timestamptz not null default now(),
  constraint kavora_multimodal_assets_status check (
    extraction_status in ('pending', 'ready', 'unsupported', 'failed')
  ),
  constraint kavora_multimodal_assets_nonnegative_size check (size_bytes >= 0)
);

create table if not exists public.kavora_research_reports (
  id uuid primary key default gen_random_uuid(),
  owner_id text not null,
  thread_id text,
  message_id text,
  topic text not null,
  status text not null default 'draft',
  summary text,
  sources jsonb not null default '[]'::jsonb,
  verified_claims jsonb not null default '[]'::jsonb,
  follow_up_questions text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint kavora_research_reports_status check (
    status in ('draft', 'running', 'partial', 'complete', 'error')
  ),
  constraint kavora_research_reports_sources_array check (jsonb_typeof(sources) = 'array'),
  constraint kavora_research_reports_claims_array check (jsonb_typeof(verified_claims) = 'array')
);

create table if not exists public.kavora_model_routing_events (
  id uuid primary key default gen_random_uuid(),
  owner_id text not null,
  thread_id text,
  message_id text,
  requested_tier text,
  selected_tier text not null,
  task_signals jsonb not null default '{}'::jsonb,
  fallback_reason text,
  latency_ms integer,
  created_at timestamptz not null default now(),
  constraint kavora_model_routing_user_tiers check (
    requested_tier is null or requested_tier in ('kavora', 'pro', 'light')
  ),
  constraint kavora_model_routing_selected_tier check (selected_tier in ('kavora', 'pro', 'light')),
  constraint kavora_model_routing_latency_nonnegative check (latency_ms is null or latency_ms >= 0)
);

create table if not exists public.kavora_user_memory_preferences (
  owner_id text primary key,
  custom_instructions text not null default '',
  response_style text not null default 'balanced',
  default_web_search boolean not null default false,
  default_deep_research boolean not null default false,
  default_extended_thinking boolean not null default false,
  memory_enabled boolean not null default true,
  updated_at timestamptz not null default now(),
  constraint kavora_user_memory_preferences_style check (response_style in ('concise', 'balanced', 'detailed')),
  constraint kavora_user_memory_preferences_instruction_length check (char_length(custom_instructions) <= 8000)
);

create table if not exists public.kavora_integration_connections (
  id uuid primary key default gen_random_uuid(),
  owner_id text not null,
  provider text not null,
  status text not null default 'disconnected',
  scopes text[] not null default '{}',
  metadata jsonb not null default '{}'::jsonb,
  last_error text,
  connected_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint kavora_integration_connections_provider check (provider in ('make', 'google', 'notion', 'workflow')),
  constraint kavora_integration_connections_status check (status in ('disconnected', 'connected', 'paused', 'error'))
);

create unique index if not exists kavora_thread_branches_child_uidx
  on public.kavora_thread_branches (owner_id, child_thread_id);
create index if not exists kavora_thread_branches_parent_idx
  on public.kavora_thread_branches (owner_id, parent_thread_id);
create index if not exists kavora_message_provenance_message_idx
  on public.kavora_message_provenance (owner_id, message_id);
create index if not exists kavora_multimodal_assets_thread_idx
  on public.kavora_multimodal_assets (owner_id, thread_id);
create index if not exists kavora_research_reports_thread_idx
  on public.kavora_research_reports (owner_id, thread_id, created_at desc);
create index if not exists kavora_model_routing_events_thread_idx
  on public.kavora_model_routing_events (owner_id, thread_id, created_at desc);
create unique index if not exists kavora_integration_connections_owner_provider_uidx
  on public.kavora_integration_connections (owner_id, provider);

alter table public.kavora_conversation_spaces enable row level security;
alter table public.kavora_thread_branches enable row level security;
alter table public.kavora_message_provenance enable row level security;
alter table public.kavora_multimodal_assets enable row level security;
alter table public.kavora_research_reports enable row level security;
alter table public.kavora_model_routing_events enable row level security;
alter table public.kavora_user_memory_preferences enable row level security;
alter table public.kavora_integration_connections enable row level security;

revoke all on public.kavora_conversation_spaces from public, anon, authenticated;
revoke all on public.kavora_thread_branches from public, anon, authenticated;
revoke all on public.kavora_message_provenance from public, anon, authenticated;
revoke all on public.kavora_multimodal_assets from public, anon, authenticated;
revoke all on public.kavora_research_reports from public, anon, authenticated;
revoke all on public.kavora_model_routing_events from public, anon, authenticated;
revoke all on public.kavora_user_memory_preferences from public, anon, authenticated;
revoke all on public.kavora_integration_connections from public, anon, authenticated;

grant select, insert, update, delete on public.kavora_conversation_spaces to service_role, postgres;
grant select, insert, update, delete on public.kavora_thread_branches to service_role, postgres;
grant select, insert, update, delete on public.kavora_message_provenance to service_role, postgres;
grant select, insert, update, delete on public.kavora_multimodal_assets to service_role, postgres;
grant select, insert, update, delete on public.kavora_research_reports to service_role, postgres;
grant select, insert, update, delete on public.kavora_model_routing_events to service_role, postgres;
grant select, insert, update, delete on public.kavora_user_memory_preferences to service_role, postgres;
grant select, insert, update, delete on public.kavora_integration_connections to service_role, postgres;

comment on table public.kavora_message_provenance is 'Citation and provenance records for source-aware Kavora answers.';
comment on table public.kavora_thread_branches is 'Durable branch graph for conversation forks.';
comment on table public.kavora_multimodal_assets is 'Owner-scoped metadata and extracted text for file, document and image inputs.';
comment on table public.kavora_model_routing_events is 'Product-tier routing metadata. Never stores upstream provider names.';
comment on table public.kavora_integration_connections is 'Owner-scoped integration state. Secrets remain server-side and are not stored here.';

commit;

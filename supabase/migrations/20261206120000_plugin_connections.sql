-- Additive migration: per-user encrypted OAuth 2.0 plugin connections,
-- single-use PKCE/CSRF OAuth states, and credential-free audit events.
--
-- Security posture (matches AGENTS.md & 20261203130000_principal_backend_hardening.sql):
--   * Verified account ownership only: owner_id is UUID (guest text IDs rejected at DB layer),
--     with an ON DELETE CASCADE FK to auth.users(id) when running under Supabase Auth.
--   * Zero plaintext secrets: access_token_encrypted, refresh_token_encrypted, and
--     code_verifier_encrypted require versioned AES-256-GCM envelope prefix ('v1:...').
--   * Enabled AND FORCED Row Level Security on every table.
--   * Zero PUBLIC / anon / authenticated grants on tables or RPCs (service_role only).
--   * All multi-table writes execute atomically through SECURITY INVOKER RPCs with
--     pinned search_path and bounded statement_timeout / lock_timeout.
--   * Strictly additive: touches no existing tables or data.

begin;

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. public.kavora_plugin_connections
-- ---------------------------------------------------------------------------
create table if not exists public.kavora_plugin_connections (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  provider text not null,
  provider_account_id text not null,
  provider_account_label text,
  provider_account_email text,
  account_metadata jsonb not null default '{}'::jsonb,
  access_token_encrypted text,
  refresh_token_encrypted text,
  has_refresh_token boolean generated always as (refresh_token_encrypted is not null) stored,
  encryption_key_id text,
  granted_scopes text[] not null default '{}',
  token_expires_at timestamptz,
  refresh_token_expires_at timestamptz,
  status text not null default 'connected',
  last_error_code text,
  token_version bigint not null default 1,
  connected_at timestamptz not null default now(),
  last_refreshed_at timestamptz,
  last_verified_at timestamptz,
  disconnected_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint kavora_plugin_connections_provider_chk check (
    provider in ('github', 'supabase', 'vercel', 'linear', 'figma')
  ),
  constraint kavora_plugin_connections_account_id_chk check (
    char_length(btrim(provider_account_id)) between 1 and 255
  ),
  constraint kavora_plugin_connections_account_label_chk check (
    provider_account_label is null or char_length(provider_account_label) <= 255
  ),
  constraint kavora_plugin_connections_account_email_chk check (
    provider_account_email is null or char_length(provider_account_email) <= 320
  ),
  constraint kavora_plugin_connections_metadata_obj_chk check (
    jsonb_typeof(account_metadata) = 'object'
  ),
  constraint kavora_plugin_connections_access_envelope_chk check (
    access_token_encrypted is null
    or (
      access_token_encrypted like 'v1:%'
      and char_length(access_token_encrypted) <= 16384
    )
  ),
  constraint kavora_plugin_connections_refresh_envelope_chk check (
    refresh_token_encrypted is null
    or (
      refresh_token_encrypted like 'v1:%'
      and char_length(refresh_token_encrypted) <= 16384
    )
  ),
  constraint kavora_plugin_connections_key_id_chk check (
    encryption_key_id is null or encryption_key_id ~ '^[0-9a-f]{8}$'
  ),
  constraint kavora_plugin_connections_scopes_bound_chk check (
    coalesce(array_length(granted_scopes, 1), 0) <= 64
  ),
  constraint kavora_plugin_connections_status_chk check (
    status in ('connected', 'expired', 'needs_reauth', 'revoked', 'disconnected', 'error')
  ),
  constraint kavora_plugin_connections_connected_has_token_chk check (
    status <> 'connected' or access_token_encrypted is not null
  ),
  constraint kavora_plugin_connections_error_code_chk check (
    last_error_code is null or last_error_code ~ '^[A-Z0-9_]{1,64}$'
  ),
  constraint kavora_plugin_connections_version_pos_chk check (
    token_version >= 1
  )
);

create unique index if not exists kavora_plugin_connections_owner_provider_uidx
  on public.kavora_plugin_connections (owner_id, provider);
create index if not exists kavora_plugin_connections_owner_status_idx
  on public.kavora_plugin_connections (owner_id, status);
create index if not exists kavora_plugin_connections_provider_account_idx
  on public.kavora_plugin_connections (provider, provider_account_id);
create index if not exists kavora_plugin_connections_expiring_idx
  on public.kavora_plugin_connections (token_expires_at)
  where status = 'connected' and token_expires_at is not null;

-- ---------------------------------------------------------------------------
-- 2. public.kavora_plugin_oauth_states (short-lived, single-use OAuth states)
-- ---------------------------------------------------------------------------
create table if not exists public.kavora_plugin_oauth_states (
  id uuid primary key default gen_random_uuid(),
  state_hash text not null,
  owner_id uuid not null,
  provider text not null,
  browser_binding_hash text not null,
  code_verifier_encrypted text not null,
  redirect_uri text not null,
  requested_scopes text[] not null default '{}',
  return_to text not null default '/',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  constraint kavora_plugin_oauth_states_state_hash_chk check (
    state_hash ~ '^[0-9a-f]{64}$'
  ),
  constraint kavora_plugin_oauth_states_binding_hash_chk check (
    browser_binding_hash ~ '^[0-9a-f]{64}$'
  ),
  constraint kavora_plugin_oauth_states_provider_chk check (
    provider in ('github', 'supabase', 'vercel', 'linear', 'figma')
  ),
  constraint kavora_plugin_oauth_states_verifier_envelope_chk check (
    code_verifier_encrypted like 'v1:%'
    and char_length(code_verifier_encrypted) <= 4096
  ),
  constraint kavora_plugin_oauth_states_redirect_uri_chk check (
    redirect_uri ~* '^https?://'
    and char_length(redirect_uri) <= 1024
  ),
  constraint kavora_plugin_oauth_states_scopes_bound_chk check (
    coalesce(array_length(requested_scopes, 1), 0) <= 64
  ),
  constraint kavora_plugin_oauth_states_return_to_chk check (
    return_to ~ '^/([^/]|$)'
    and char_length(return_to) <= 256
  ),
  constraint kavora_plugin_oauth_states_metadata_obj_chk check (
    jsonb_typeof(metadata) = 'object'
  ),
  constraint kavora_plugin_oauth_states_ttl_chk check (
    expires_at > created_at
  )
);

create unique index if not exists kavora_plugin_oauth_states_hash_uidx
  on public.kavora_plugin_oauth_states (state_hash);
create index if not exists kavora_plugin_oauth_states_owner_provider_idx
  on public.kavora_plugin_oauth_states (owner_id, provider, created_at desc);
create index if not exists kavora_plugin_oauth_states_expires_idx
  on public.kavora_plugin_oauth_states (expires_at);

-- ---------------------------------------------------------------------------
-- 3. public.kavora_plugin_connection_events (append-only, secret-free audit log)
-- ---------------------------------------------------------------------------
create table if not exists public.kavora_plugin_connection_events (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid references public.kavora_plugin_connections (id) on delete set null,
  owner_id uuid not null,
  provider text not null,
  event_type text not null,
  error_code text,
  created_at timestamptz not null default now(),
  constraint kavora_plugin_connection_events_provider_chk check (
    provider in ('github', 'supabase', 'vercel', 'linear', 'figma')
  ),
  constraint kavora_plugin_connection_events_type_chk check (
    event_type in (
      'oauth_started',
      'connected',
      'reconnected',
      'refreshed',
      'refresh_failed',
      'expired',
      'revoked',
      'disconnected',
      'oauth_failed',
      'oauth_replayed'
    )
  ),
  constraint kavora_plugin_connection_events_error_code_chk check (
    error_code is null or error_code ~ '^[A-Z0-9_]{1,64}$'
  )
);

create index if not exists kavora_plugin_connection_events_owner_created_idx
  on public.kavora_plugin_connection_events (owner_id, created_at desc);

-- Bind owner_id to auth.users(id) ON DELETE CASCADE when Supabase Auth exists so
-- account deletion automatically removes encrypted credentials and OAuth states.
do $$
begin
  if to_regclass('auth.users') is not null then
    if not exists (
      select 1 from pg_constraint
      where conname = 'kavora_plugin_connections_owner_fkey'
        and conrelid = 'public.kavora_plugin_connections'::regclass
    ) then
      alter table public.kavora_plugin_connections
        add constraint kavora_plugin_connections_owner_fkey
        foreign key (owner_id) references auth.users (id) on delete cascade;
    end if;

    if not exists (
      select 1 from pg_constraint
      where conname = 'kavora_plugin_oauth_states_owner_fkey'
        and conrelid = 'public.kavora_plugin_oauth_states'::regclass
    ) then
      alter table public.kavora_plugin_oauth_states
        add constraint kavora_plugin_oauth_states_owner_fkey
        foreign key (owner_id) references auth.users (id) on delete cascade;
    end if;

    if not exists (
      select 1 from pg_constraint
      where conname = 'kavora_plugin_connection_events_owner_fkey'
        and conrelid = 'public.kavora_plugin_connection_events'::regclass
    ) then
      alter table public.kavora_plugin_connection_events
        add constraint kavora_plugin_connection_events_owner_fkey
        foreign key (owner_id) references auth.users (id) on delete cascade;
    end if;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Enable & FORCE Row Level Security + minimal service_role-only grants
-- ---------------------------------------------------------------------------
alter table public.kavora_plugin_connections enable row level security;
alter table public.kavora_plugin_connections force row level security;

alter table public.kavora_plugin_oauth_states enable row level security;
alter table public.kavora_plugin_oauth_states force row level security;

alter table public.kavora_plugin_connection_events enable row level security;
alter table public.kavora_plugin_connection_events force row level security;

revoke all on table public.kavora_plugin_connections from public, anon, authenticated;
revoke all on table public.kavora_plugin_oauth_states from public, anon, authenticated;
revoke all on table public.kavora_plugin_connection_events from public, anon, authenticated;

grant select, insert, update, delete on table public.kavora_plugin_connections to service_role;
grant select, insert, update, delete on table public.kavora_plugin_oauth_states to service_role;
grant select, insert, delete on table public.kavora_plugin_connection_events to service_role;

drop policy if exists kavora_plugin_connections_service_role_only on public.kavora_plugin_connections;
create policy kavora_plugin_connections_service_role_only
  on public.kavora_plugin_connections
  as permissive
  for all
  to service_role
  using (owner_id is not null)
  with check (owner_id is not null);

drop policy if exists kavora_plugin_oauth_states_service_role_only on public.kavora_plugin_oauth_states;
create policy kavora_plugin_oauth_states_service_role_only
  on public.kavora_plugin_oauth_states
  as permissive
  for all
  to service_role
  using (owner_id is not null)
  with check (owner_id is not null);

drop policy if exists kavora_plugin_connection_events_service_role_only on public.kavora_plugin_connection_events;
create policy kavora_plugin_connection_events_service_role_only
  on public.kavora_plugin_connection_events
  as permissive
  for all
  to service_role
  using (owner_id is not null)
  with check (owner_id is not null);

-- ---------------------------------------------------------------------------
-- 5. Atomic Transaction-Scoped RPCs (SECURITY INVOKER, pinned search_path)
-- ---------------------------------------------------------------------------
create or replace function public.kavora_create_plugin_oauth_state(
  p_state_hash text,
  p_owner_id uuid,
  p_provider text,
  p_browser_binding_hash text,
  p_code_verifier_encrypted text,
  p_redirect_uri text,
  p_requested_scopes text[],
  p_return_to text,
  p_metadata jsonb,
  p_expires_at timestamptz
)
returns uuid
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_active_count integer;
  v_id uuid;
begin
  if p_owner_id is null then
    raise exception 'owner_id is required' using errcode = '22023';
  end if;

  -- Serialize this owner's quota check and insert across every application
  -- instance/provider. Row locks alone cannot lock a not-yet-created state.
  perform pg_advisory_xact_lock(hashtext('kavora_plugin_oauth_quota'), hashtext(p_owner_id::text));

  -- Clean up expired unconsumed states for this owner/provider first.
  delete from public.kavora_plugin_oauth_states
   where owner_id = p_owner_id
     and provider = p_provider
     and consumed_at is null
     and expires_at <= now();

  select count(*)
    into v_active_count
    from public.kavora_plugin_oauth_states
   where owner_id = p_owner_id
     and consumed_at is null
     and expires_at > now();

  if v_active_count >= 10 then
    raise exception 'pending oauth state quota exceeded' using errcode = '54000';
  end if;

  insert into public.kavora_plugin_oauth_states (
    state_hash,
    owner_id,
    provider,
    browser_binding_hash,
    code_verifier_encrypted,
    redirect_uri,
    requested_scopes,
    return_to,
    metadata,
    expires_at
  )
  values (
    p_state_hash,
    p_owner_id,
    p_provider,
    p_browser_binding_hash,
    p_code_verifier_encrypted,
    p_redirect_uri,
    coalesce(p_requested_scopes, '{}'),
    coalesce(p_return_to, '/'),
    coalesce(p_metadata, '{}'::jsonb),
    p_expires_at
  )
  returning id into v_id;

  insert into public.kavora_plugin_connection_events (owner_id, provider, event_type)
  values (p_owner_id, p_provider, 'oauth_started');

  return v_id;
end;
$$;

create or replace function public.kavora_consume_plugin_oauth_state(
  p_state_hash text,
  p_browser_binding_hash text
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_row public.kavora_plugin_oauth_states%rowtype;
begin
  if p_state_hash is null or p_state_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if p_browser_binding_hash is null or p_browser_binding_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('outcome', 'binding_mismatch');
  end if;

  select *
    into v_row
    from public.kavora_plugin_oauth_states
   where state_hash = p_state_hash
   for update;

  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;

  -- Verify browser binding BEFORE returning any field or burning the state.
  if v_row.browser_binding_hash <> p_browser_binding_hash then
    return jsonb_build_object('outcome', 'binding_mismatch');
  end if;

  if v_row.consumed_at is not null then
    insert into public.kavora_plugin_connection_events (
      owner_id, provider, event_type, error_code
    )
    values (
      v_row.owner_id, v_row.provider, 'oauth_replayed', 'OAUTH_STATE_REPLAYED'
    );
    return jsonb_build_object('outcome', 'replayed');
  end if;

  if v_row.expires_at <= now() then
    return jsonb_build_object('outcome', 'expired');
  end if;

  update public.kavora_plugin_oauth_states
     set consumed_at = now()
   where id = v_row.id
     and consumed_at is null;

  return jsonb_build_object(
    'outcome', 'consumed',
    'state', jsonb_build_object(
      'id', v_row.id,
      'state_hash', v_row.state_hash,
      'owner_id', v_row.owner_id,
      'provider', v_row.provider,
      'browser_binding_hash', v_row.browser_binding_hash,
      'code_verifier_encrypted', v_row.code_verifier_encrypted,
      'redirect_uri', v_row.redirect_uri,
      'requested_scopes', to_jsonb(v_row.requested_scopes),
      'return_to', v_row.return_to,
      'metadata', v_row.metadata,
      'created_at', v_row.created_at,
      'expires_at', v_row.expires_at,
      'consumed_at', now()
    )
  );
end;
$$;

create or replace function public.kavora_upsert_plugin_connection(
  p_owner_id uuid,
  p_provider text,
  p_provider_account_id text,
  p_provider_account_label text,
  p_provider_account_email text,
  p_account_metadata jsonb,
  p_access_token_encrypted text,
  p_refresh_token_encrypted text,
  p_encryption_key_id text,
  p_granted_scopes text[],
  p_token_expires_at timestamptz,
  p_refresh_token_expires_at timestamptz
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_row public.kavora_plugin_connections%rowtype;
  v_was_existing boolean := false;
begin
  if p_owner_id is null then
    raise exception 'owner_id is required' using errcode = '22023';
  end if;
  if p_access_token_encrypted is null or p_access_token_encrypted not like 'v1:%' then
    raise exception 'encrypted access token envelope required' using errcode = '22023';
  end if;

  select exists (
    select 1
      from public.kavora_plugin_connections
     where owner_id = p_owner_id and provider = p_provider
  ) into v_was_existing;

  insert into public.kavora_plugin_connections (
    owner_id,
    provider,
    provider_account_id,
    provider_account_label,
    provider_account_email,
    account_metadata,
    access_token_encrypted,
    refresh_token_encrypted,
    encryption_key_id,
    granted_scopes,
    token_expires_at,
    refresh_token_expires_at,
    status,
    last_error_code,
    token_version,
    connected_at,
    last_refreshed_at,
    last_verified_at,
    disconnected_at,
    updated_at
  )
  values (
    p_owner_id,
    p_provider,
    p_provider_account_id,
    p_provider_account_label,
    p_provider_account_email,
    coalesce(p_account_metadata, '{}'::jsonb),
    p_access_token_encrypted,
    p_refresh_token_encrypted,
    p_encryption_key_id,
    coalesce(p_granted_scopes, '{}'),
    p_token_expires_at,
    p_refresh_token_expires_at,
    'connected',
    null,
    1,
    now(),
    null,
    now(),
    null,
    now()
  )
  on conflict (owner_id, provider) do update set
    provider_account_id = excluded.provider_account_id,
    provider_account_label = excluded.provider_account_label,
    provider_account_email = excluded.provider_account_email,
    account_metadata = excluded.account_metadata,
    access_token_encrypted = excluded.access_token_encrypted,
    refresh_token_encrypted = excluded.refresh_token_encrypted,
    encryption_key_id = excluded.encryption_key_id,
    granted_scopes = excluded.granted_scopes,
    token_expires_at = excluded.token_expires_at,
    refresh_token_expires_at = excluded.refresh_token_expires_at,
    status = 'connected',
    last_error_code = null,
    token_version = public.kavora_plugin_connections.token_version + 1,
    connected_at = now(),
    last_refreshed_at = now(),
    last_verified_at = now(),
    disconnected_at = null,
    updated_at = now()
  returning * into v_row;

  insert into public.kavora_plugin_connection_events (
    connection_id, owner_id, provider, event_type
  )
  values (
    v_row.id,
    p_owner_id,
    p_provider,
    case when v_was_existing then 'reconnected' else 'connected' end
  );

  -- Return metadata projection only (never echo ciphertext on upsert response).
  return jsonb_build_object(
    'id', v_row.id,
    'owner_id', v_row.owner_id,
    'provider', v_row.provider,
    'provider_account_id', v_row.provider_account_id,
    'provider_account_label', v_row.provider_account_label,
    'provider_account_email', v_row.provider_account_email,
    'account_metadata', v_row.account_metadata,
    'has_refresh_token', (v_row.refresh_token_encrypted is not null),
    'encryption_key_id', v_row.encryption_key_id,
    'granted_scopes', to_jsonb(v_row.granted_scopes),
    'token_expires_at', v_row.token_expires_at,
    'refresh_token_expires_at', v_row.refresh_token_expires_at,
    'status', v_row.status,
    'last_error_code', v_row.last_error_code,
    'token_version', v_row.token_version,
    'connected_at', v_row.connected_at,
    'last_refreshed_at', v_row.last_refreshed_at,
    'last_verified_at', v_row.last_verified_at,
    'disconnected_at', v_row.disconnected_at,
    'created_at', v_row.created_at,
    'updated_at', v_row.updated_at
  );
end;
$$;

create or replace function public.kavora_rotate_plugin_tokens(
  p_connection_id uuid,
  p_owner_id uuid,
  p_provider text,
  p_expected_token_version bigint,
  p_access_token_encrypted text,
  p_refresh_token_encrypted text,
  p_encryption_key_id text,
  p_granted_scopes text[],
  p_token_expires_at timestamptz,
  p_refresh_token_expires_at timestamptz
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_existing public.kavora_plugin_connections%rowtype;
  v_row public.kavora_plugin_connections%rowtype;
begin
  if p_access_token_encrypted is null or p_access_token_encrypted not like 'v1:%' then
    raise exception 'encrypted access token envelope required' using errcode = '22023';
  end if;

  select *
    into v_existing
    from public.kavora_plugin_connections
   where id = p_connection_id
     and owner_id = p_owner_id
     and provider = p_provider
   for update;

  if not found then
    return null;
  end if;

  if v_existing.token_version <> p_expected_token_version then
    raise exception 'token version conflict' using errcode = '40001';
  end if;

  update public.kavora_plugin_connections
     set access_token_encrypted = p_access_token_encrypted,
         refresh_token_encrypted = p_refresh_token_encrypted,
         encryption_key_id = p_encryption_key_id,
         granted_scopes = coalesce(p_granted_scopes, granted_scopes),
         token_expires_at = p_token_expires_at,
         refresh_token_expires_at = coalesce(p_refresh_token_expires_at, refresh_token_expires_at),
         status = 'connected',
         last_error_code = null,
         token_version = token_version + 1,
         last_refreshed_at = now(),
         updated_at = now()
   where id = p_connection_id
     and owner_id = p_owner_id
     and token_version = p_expected_token_version
  returning * into v_row;

  insert into public.kavora_plugin_connection_events (
    connection_id, owner_id, provider, event_type
  )
  values (v_row.id, p_owner_id, p_provider, 'refreshed');

  return jsonb_build_object(
    'id', v_row.id,
    'owner_id', v_row.owner_id,
    'provider', v_row.provider,
    'provider_account_id', v_row.provider_account_id,
    'provider_account_label', v_row.provider_account_label,
    'provider_account_email', v_row.provider_account_email,
    'account_metadata', v_row.account_metadata,
    'has_refresh_token', (v_row.refresh_token_encrypted is not null),
    'encryption_key_id', v_row.encryption_key_id,
    'granted_scopes', to_jsonb(v_row.granted_scopes),
    'token_expires_at', v_row.token_expires_at,
    'refresh_token_expires_at', v_row.refresh_token_expires_at,
    'status', v_row.status,
    'last_error_code', v_row.last_error_code,
    'token_version', v_row.token_version,
    'connected_at', v_row.connected_at,
    'last_refreshed_at', v_row.last_refreshed_at,
    'last_verified_at', v_row.last_verified_at,
    'disconnected_at', v_row.disconnected_at,
    'created_at', v_row.created_at,
    'updated_at', v_row.updated_at
  );
end;
$$;

create or replace function public.kavora_transition_plugin_connection_status(
  p_connection_id uuid,
  p_owner_id uuid,
  p_provider text,
  p_status text,
  p_error_code text,
  p_clear_tokens boolean,
  p_mark_verified boolean,
  p_event_type text
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_row public.kavora_plugin_connections%rowtype;
begin
  update public.kavora_plugin_connections
     set status = p_status,
         last_error_code = p_error_code,
         access_token_encrypted = case when coalesce(p_clear_tokens, false) then null else access_token_encrypted end,
         refresh_token_encrypted = case when coalesce(p_clear_tokens, false) then null else refresh_token_encrypted end,
         encryption_key_id = case when coalesce(p_clear_tokens, false) then null else encryption_key_id end,
         last_verified_at = case when coalesce(p_mark_verified, false) then now() else last_verified_at end,
         disconnected_at = case when p_status = 'disconnected' then now() else disconnected_at end,
         token_version = token_version + 1,
         updated_at = now()
   where id = p_connection_id
     and owner_id = p_owner_id
     and provider = p_provider
  returning * into v_row;

  if not found then
    return null;
  end if;

  if p_event_type is not null then
    insert into public.kavora_plugin_connection_events (
      connection_id, owner_id, provider, event_type, error_code
    )
    values (v_row.id, p_owner_id, p_provider, p_event_type, p_error_code);
  end if;

  return jsonb_build_object(
    'id', v_row.id,
    'owner_id', v_row.owner_id,
    'provider', v_row.provider,
    'provider_account_id', v_row.provider_account_id,
    'provider_account_label', v_row.provider_account_label,
    'provider_account_email', v_row.provider_account_email,
    'account_metadata', v_row.account_metadata,
    'has_refresh_token', (v_row.refresh_token_encrypted is not null),
    'encryption_key_id', v_row.encryption_key_id,
    'granted_scopes', to_jsonb(v_row.granted_scopes),
    'token_expires_at', v_row.token_expires_at,
    'refresh_token_expires_at', v_row.refresh_token_expires_at,
    'status', v_row.status,
    'last_error_code', v_row.last_error_code,
    'token_version', v_row.token_version,
    'connected_at', v_row.connected_at,
    'last_refreshed_at', v_row.last_refreshed_at,
    'last_verified_at', v_row.last_verified_at,
    'disconnected_at', v_row.disconnected_at,
    'created_at', v_row.created_at,
    'updated_at', v_row.updated_at
  );
end;
$$;

create or replace function public.kavora_delete_plugin_connection(
  p_owner_id uuid,
  p_provider text,
  p_connection_id uuid default null
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_deleted_id uuid;
begin
  delete from public.kavora_plugin_connections
   where owner_id = p_owner_id
     and provider = p_provider
     and (p_connection_id is null or id = p_connection_id)
  returning id into v_deleted_id;

  if v_deleted_id is null then
    return jsonb_build_object('deleted', false, 'id', null);
  end if;

  delete from public.kavora_plugin_oauth_states
   where owner_id = p_owner_id
     and provider = p_provider
     and consumed_at is null;

  insert into public.kavora_plugin_connection_events (
    connection_id, owner_id, provider, event_type
  )
  values (null, p_owner_id, p_provider, 'disconnected');

  return jsonb_build_object('deleted', true, 'id', v_deleted_id);
end;
$$;

create or replace function public.kavora_purge_expired_plugin_oauth_states(
  p_retention interval default interval '1 hour'
)
returns integer
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_deleted integer;
begin
  delete from public.kavora_plugin_oauth_states
   where (consumed_at is not null and consumed_at < now() - p_retention)
      or (consumed_at is null and expires_at < now() - p_retention);
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

-- Restrict execute privileges strictly to service_role and bound timeouts.
revoke all on function public.kavora_create_plugin_oauth_state(text, uuid, text, text, text, text, text[], text, jsonb, timestamptz) from public, anon, authenticated;
revoke all on function public.kavora_consume_plugin_oauth_state(text, text) from public, anon, authenticated;
revoke all on function public.kavora_upsert_plugin_connection(uuid, text, text, text, text, jsonb, text, text, text, text[], timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.kavora_rotate_plugin_tokens(uuid, uuid, text, bigint, text, text, text, text[], timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.kavora_transition_plugin_connection_status(uuid, uuid, text, text, text, boolean, boolean, text) from public, anon, authenticated;
revoke all on function public.kavora_delete_plugin_connection(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.kavora_purge_expired_plugin_oauth_states(interval) from public, anon, authenticated;

grant execute on function public.kavora_create_plugin_oauth_state(text, uuid, text, text, text, text, text[], text, jsonb, timestamptz) to service_role;
grant execute on function public.kavora_consume_plugin_oauth_state(text, text) to service_role;
grant execute on function public.kavora_upsert_plugin_connection(uuid, text, text, text, text, jsonb, text, text, text, text[], timestamptz, timestamptz) to service_role;
grant execute on function public.kavora_rotate_plugin_tokens(uuid, uuid, text, bigint, text, text, text, text[], timestamptz, timestamptz) to service_role;
grant execute on function public.kavora_transition_plugin_connection_status(uuid, uuid, text, text, text, boolean, boolean, text) to service_role;
grant execute on function public.kavora_delete_plugin_connection(uuid, text, uuid) to service_role;
grant execute on function public.kavora_purge_expired_plugin_oauth_states(interval) to service_role;

alter function public.kavora_create_plugin_oauth_state(text, uuid, text, text, text, text, text[], text, jsonb, timestamptz)
  set statement_timeout = '5s';
alter function public.kavora_create_plugin_oauth_state(text, uuid, text, text, text, text, text[], text, jsonb, timestamptz)
  set lock_timeout = '2s';
alter function public.kavora_consume_plugin_oauth_state(text, text)
  set statement_timeout = '5s';
alter function public.kavora_consume_plugin_oauth_state(text, text)
  set lock_timeout = '2s';
alter function public.kavora_upsert_plugin_connection(uuid, text, text, text, text, jsonb, text, text, text, text[], timestamptz, timestamptz)
  set statement_timeout = '5s';
alter function public.kavora_upsert_plugin_connection(uuid, text, text, text, text, jsonb, text, text, text, text[], timestamptz, timestamptz)
  set lock_timeout = '2s';
alter function public.kavora_rotate_plugin_tokens(uuid, uuid, text, bigint, text, text, text, text[], timestamptz, timestamptz)
  set statement_timeout = '5s';
alter function public.kavora_rotate_plugin_tokens(uuid, uuid, text, bigint, text, text, text, text[], timestamptz, timestamptz)
  set lock_timeout = '2s';
alter function public.kavora_transition_plugin_connection_status(uuid, uuid, text, text, text, boolean, boolean, text)
  set statement_timeout = '5s';
alter function public.kavora_transition_plugin_connection_status(uuid, uuid, text, text, text, boolean, boolean, text)
  set lock_timeout = '2s';
alter function public.kavora_delete_plugin_connection(uuid, text, uuid)
  set statement_timeout = '5s';
alter function public.kavora_delete_plugin_connection(uuid, text, uuid)
  set lock_timeout = '2s';
alter function public.kavora_purge_expired_plugin_oauth_states(interval)
  set statement_timeout = '5s';
alter function public.kavora_purge_expired_plugin_oauth_states(interval)
  set lock_timeout = '2s';

comment on table public.kavora_plugin_connections is
  'Verified-user-scoped third-party OAuth connections. Tokens are encrypted with AES-256-GCM using KAVORA_PLUGIN_ENCRYPTION_KEY and contextual AAD; never readable by anon/authenticated.';
comment on table public.kavora_plugin_oauth_states is
  'Short-lived single-use OAuth 2.0 + PKCE state rows bound to browser HttpOnly cookie hashes. Consumed atomically via FOR UPDATE.';
comment on table public.kavora_plugin_connection_events is
  'Append-only, credential-free audit log of plugin connection lifecycle events.';

commit;

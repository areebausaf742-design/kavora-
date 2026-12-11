-- Additive upgrade for databases that already applied the historical audit.
-- No row deletion, data rewrite, key rotation or automatic FK validation.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '30s';

do $$ begin
  if to_regclass('auth.users') is not null and not exists (
    select 1 from pg_constraint where conrelid='public.user_settings'::regclass
      and conname='user_settings_user_id_fkey'
  ) then
    alter table public.user_settings add constraint user_settings_user_id_fkey
      foreign key (user_id) references auth.users(id) on delete cascade not valid;
  end if;
end $$;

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

-- CREATE OR REPLACE preserves existing ACLs, but reassert least privilege for
-- partial rollouts and retain the reviewed invoker/search_path/timeout posture.
revoke all on function public.kavora_create_plugin_oauth_state(text, uuid, text, text, text, text, text[], text, jsonb, timestamptz)
  from public, anon, authenticated;
grant execute on function public.kavora_create_plugin_oauth_state(text, uuid, text, text, text, text, text[], text, jsonb, timestamptz)
  to service_role;
alter function public.kavora_create_plugin_oauth_state(text, uuid, text, text, text, text, text[], text, jsonb, timestamptz)
  set statement_timeout = '5s';
alter function public.kavora_create_plugin_oauth_state(text, uuid, text, text, text, text, text[], text, jsonb, timestamptz)
  set lock_timeout = '2s';

-- A late invalid_grant/revocation response must not clear a newer successful
-- refresh. Reuse the existing reviewed status+audit transaction while holding
-- its owner-scoped row lock. A conflict/not-found returns NULL, never ciphertext.
create or replace function public.kavora_transition_plugin_status_if_version(
  p_connection_id uuid, p_owner_id uuid, p_provider text,
  p_expected_token_version bigint, p_status text, p_error_code text,
  p_clear_tokens boolean, p_mark_verified boolean, p_event_type text
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
begin
  perform 1 from public.kavora_plugin_connections
    where id=p_connection_id and owner_id=p_owner_id and provider=p_provider
      and token_version=p_expected_token_version
    for update;
  if not found then return null; end if;
  return public.kavora_transition_plugin_connection_status(
    p_connection_id, p_owner_id, p_provider, p_status, p_error_code,
    p_clear_tokens, p_mark_verified, p_event_type
  );
end;
$$;
revoke all on function public.kavora_transition_plugin_status_if_version(uuid, uuid, text, bigint, text, text, boolean, boolean, text)
  from public, anon, authenticated;
grant execute on function public.kavora_transition_plugin_status_if_version(uuid, uuid, text, bigint, text, text, boolean, boolean, text)
  to service_role;
alter function public.kavora_transition_plugin_status_if_version(uuid, uuid, text, bigint, text, text, boolean, boolean, text)
  set statement_timeout = '5s';
alter function public.kavora_transition_plugin_status_if_version(uuid, uuid, text, bigint, text, text, boolean, boolean, text)
  set lock_timeout = '2s';

commit;

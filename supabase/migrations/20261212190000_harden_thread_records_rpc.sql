-- The artifact-removal migration introduces the five-argument RPC. Dropping
-- the previous signature also dropped its invoker mode and timeout settings.
-- Reassert those settings without rewriting the RPC or touching stored rows.
begin;

alter function public.kavora_replace_thread_records(text, text, bigint, jsonb, jsonb)
  security invoker
  set statement_timeout = '8s'
  set lock_timeout = '3s';

revoke all on function public.kavora_replace_thread_records(text, text, bigint, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.kavora_replace_thread_records(text, text, bigint, jsonb, jsonb)
  to service_role;

notify pgrst, 'reload schema';

commit;

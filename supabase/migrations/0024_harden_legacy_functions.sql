-- 0024: brings two hardening statements that were applied to the live project on 2026-12-11
-- (Supabase migration "harden_functions", version 20261211073628) into the repository, so a
-- database built from supabase/migrations matches live (checked with tests/schema_fingerprint.sql).
-- * handle_new_user() is the auth.users trigger function; nobody needs to call it directly.
-- * enforce_payment_transition() gets a fixed search_path (Supabase linter: function_search_path_mutable).
-- Idempotent; already in effect on the live project. Rollback:
--   grant execute on function public.handle_new_user() to public;
--   alter function public.enforce_payment_transition() reset search_path;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
alter function public.enforce_payment_transition() set search_path = public;

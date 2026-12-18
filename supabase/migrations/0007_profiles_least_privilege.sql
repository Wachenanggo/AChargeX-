-- 0007: least privilege on public.profiles (security review, 2026-12-18).
--
-- Found: the anon role had INSERT and UPDATE on every profiles column, including
-- role, and authenticated had INSERT on every column. RLS blocked both in
-- practice (no insert policy; update requires id = auth.uid(), which is null
-- for real anonymous requests), so this was not exploitable. Removed anyway so
-- a future policy change cannot turn it into a role escalation.
--
-- Profiles are created by the on_auth_user_created trigger (SECURITY DEFINER);
-- roles change only through set_user_role (super_admin). Signed-in users keep
-- UPDATE on full_name only.

revoke insert, update, delete on public.profiles from anon;
revoke insert, delete on public.profiles from authenticated;
revoke update on public.profiles from authenticated;
grant update (full_name) on public.profiles to authenticated;

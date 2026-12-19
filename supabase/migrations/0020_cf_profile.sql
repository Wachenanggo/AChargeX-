-- 0020_cf_profile.sql: profile editing (name, Philippine mobile number).
-- SECURITY INVOKER functions; column grants (0007 + below) and RLS are the only rules.
-- Mobile numbers are stored as E.164 (+639XXXXXXXXX), same rule as packages/shared/src/phone.ts.
-- Rollback: drop the functions, revoke the grant, drop the column.

alter table public.profiles
  add column if not exists mobile text check (mobile is null or mobile ~ '^\+639[0-9]{9}$');
grant update (mobile) on public.profiles to authenticated;

create or replace function public.cf_profile()
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'fullName', p.full_name, 'mobile', p.mobile, 'role', p.role)
    from public.profiles p where p.id = auth.uid();
$$;
revoke all on function public.cf_profile() from public, anon;
grant execute on function public.cf_profile() to authenticated;

-- Pass null to leave a field unchanged; pass '' as p_mobile to remove the number.
create or replace function public.cf_profile_update(p_full_name text, p_mobile text)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare v_name text := btrim(p_full_name); v_mobile text := btrim(p_mobile);
begin
  if auth.uid() is null then raise exception 'sign in to continue' using errcode = '28000'; end if;
  if v_name is not null and length(v_name) not between 2 and 80 then
    raise exception 'name must be 2-80 characters' using errcode = '22023';
  end if;
  if v_mobile is not null and v_mobile <> '' and v_mobile !~ '^\+639[0-9]{9}$' then
    raise exception 'enter a Philippine mobile number, e.g. 0917 123 4567' using errcode = '22023';
  end if;
  update public.profiles set
    full_name = coalesce(v_name, full_name),
    mobile = case when v_mobile is null then mobile when v_mobile = '' then null else v_mobile end
   where id = auth.uid();
  return public.cf_profile();
end $$;
revoke all on function public.cf_profile_update(text, text) from public, anon;
grant execute on function public.cf_profile_update(text, text) to authenticated;

create or replace function ocpp_private.scrub_profile_extras(p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.profiles set mobile = null where id = p_user;
end $$;
revoke all on function ocpp_private.scrub_profile_extras(uuid) from public, anon, authenticated;

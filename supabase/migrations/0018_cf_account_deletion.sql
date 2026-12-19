-- 0018_cf_account_deletion.sql: account deletion requests.
--
-- A user asks for deletion; an administrator completes it. Completion removes personal data
-- (vehicles, charging cards, saved payment methods, notifications, preferences, name, email) and
-- blocks sign-in, but KEEPS charging sessions, payments and refunds, now linked to an anonymous
-- profile, because financial records must be retained (see docs/legal/PH_COMPLIANCE_CHECKLIST.md).
-- Refused while the user has an active session or reservation, or still owns stations.
-- Rollback: drop the functions and the table. No existing table changes.

create table if not exists public.account_deletion_requests (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references public.profiles(id) on delete cascade,
  status        text not null default 'requested' check (status in ('requested','cancelled','completed')),
  reason        text check (reason is null or length(reason) <= 300),
  requested_at  timestamptz not null default now(),
  decided_at    timestamptz,
  decided_by    uuid
);
create unique index if not exists account_deletion_open_uidx on public.account_deletion_requests(user_id) where status = 'requested';
alter table public.account_deletion_requests enable row level security;
drop policy if exists account_deletion_own_read on public.account_deletion_requests;
create policy account_deletion_own_read on public.account_deletion_requests for select to authenticated using (user_id = auth.uid());
revoke all on public.account_deletion_requests from anon, authenticated;
grant select on public.account_deletion_requests to authenticated;

-- What blocks deletion right now (empty array = nothing).
create or replace function ocpp_private.deletion_blockers(p_user uuid)
returns text[] language sql stable security definer set search_path = '' as $$
  select array_remove(array[
    case when exists (select 1 from public.charging_sessions s where s.user_id = p_user
                      and s.state in ('created','authorizing','authorized','starting','charging','stopping')) then 'active_session' end,
    case when exists (select 1 from public.reservations r where r.user_id = p_user
                      and r.state in ('authorizing','requested','active')) then 'active_reservation' end,
    case when exists (select 1 from public.stations st where st.owner_id = p_user
                      and st.listing_status <> 'suspended') then 'owns_stations' end
  ], null);
$$;
revoke all on function ocpp_private.deletion_blockers(uuid) from public, anon, authenticated;

create or replace function public.cf_account_deletion(p_action text, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); r public.account_deletion_requests%rowtype;
begin
  if v_uid is null then raise exception 'sign in to continue' using errcode = '28000'; end if;
  if p_action = 'request' then
    insert into public.account_deletion_requests (user_id, reason) values (v_uid, left(nullif(btrim(p_reason), ''), 300))
    on conflict (user_id) where status = 'requested' do nothing;
    if found then
    insert into public.audit_logs (actor_id, actor_role, action, target, detail)
    values (v_uid::text, 'self', 'account.deletion_requested', v_uid::text, 'requested by the account holder');
    end if;
  elsif p_action = 'cancel' then
    update public.account_deletion_requests set status = 'cancelled', decided_at = now(), decided_by = v_uid
     where user_id = v_uid and status = 'requested';
  elsif p_action <> 'status' then
    raise exception 'action must be request, cancel or status' using errcode = '22023';
  end if;
  select * into r from public.account_deletion_requests x where x.user_id = v_uid order by x.requested_at desc limit 1;
  return jsonb_build_object('status', coalesce(r.status, 'none'), 'requestedAt', r.requested_at,
                            'blockers', to_jsonb(ocpp_private.deletion_blockers(v_uid)));
end $$;
revoke all on function public.cf_account_deletion(text, text) from public, anon;
grant execute on function public.cf_account_deletion(text, text) to authenticated;

create or replace function public.cf_admin_account_deletions(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform ocpp_private.require_staff(p_token, true);
  return coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'userId', d.user_id, 'email', u.email, 'name', p.full_name,
            'requestedAt', d.requested_at, 'reason', d.reason, 'blockers', to_jsonb(ocpp_private.deletion_blockers(d.user_id)))
            order by d.requested_at)
    from public.account_deletion_requests d join public.profiles p on p.id = d.user_id join auth.users u on u.id = d.user_id
   where d.status = 'requested'), '[]'::jsonb);
end $$;
revoke all on function public.cf_admin_account_deletions(text) from public, anon;
grant execute on function public.cf_admin_account_deletions(text) to authenticated, service_role;

-- Later migrations that add personal columns to profiles redefine this to clear them (0020: mobile).
create or replace function ocpp_private.scrub_profile_extras(p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$ begin null; end $$;
revoke all on function ocpp_private.scrub_profile_extras(uuid) from public, anon, authenticated;

create or replace function public.cf_admin_account_delete_complete(p_token text, p_request uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, true); d public.account_deletion_requests%rowtype; v_block text[];
begin
  select * into d from public.account_deletion_requests x where x.id = p_request for update;
  if not found or d.status <> 'requested' then raise exception 'no open request' using errcode = 'P0002'; end if;
  if d.user_id = auth.uid() then raise exception 'administrators cannot delete their own account here' using errcode = '42501'; end if;
  v_block := ocpp_private.deletion_blockers(d.user_id);
  if cardinality(v_block) > 0 then
    raise exception 'cannot delete yet: %', array_to_string(v_block, ', ') using errcode = '55000';
  end if;
  delete from public.vehicles where user_id = d.user_id;
  delete from public.id_tags where user_id = d.user_id;
  delete from public.payment_methods where user_id = d.user_id;
  delete from public.notifications where user_id = d.user_id;
  delete from public.notification_preferences where user_id = d.user_id;
  update public.profiles set full_name = 'Deleted user', role = 'guest', updated_at = now() where id = d.user_id;
  perform ocpp_private.scrub_profile_extras(d.user_id);
  update auth.users set email = 'deleted-' || d.user_id || '@deleted.invalid',
                        raw_user_meta_data = '{}'::jsonb,
                        raw_app_meta_data = jsonb_build_object('role', 'guest', 'deleted', true)
   where id = d.user_id;
  -- Supabase Auth: block sign-in where the column exists (not in the local test stub).
  if exists (select 1 from information_schema.columns where table_schema = 'auth' and table_name = 'users' and column_name = 'banned_until') then
    execute 'update auth.users set banned_until = ''infinity'' where id = $1' using d.user_id;
  end if;
  update public.account_deletion_requests set status = 'completed', decided_at = now(), decided_by = auth.uid() where id = d.id;
  insert into public.audit_logs (actor_id, actor_role, action, target, detail)
  values (auth.uid()::text, v_role, 'account.deletion_completed', d.user_id::text, 'personal data removed; financial records kept');
  return jsonb_build_object('id', d.id, 'status', 'completed');
end $$;
revoke all on function public.cf_admin_account_delete_complete(text, uuid) from public, anon;
grant execute on function public.cf_admin_account_delete_complete(text, uuid) to authenticated, service_role;

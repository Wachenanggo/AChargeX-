-- 0017_cf_notifications.sql: notification outbox, preferences and in-app inbox.
--
-- Database triggers write one row per (event, entity) into public.notifications (deduplicated by
-- dedupe_key). The Worker's scheduled job claims queued rows with the Worker token, renders them
-- (apps/ocpp-worker/src/notifications) and reports the provider's answer back. Nothing here sends
-- anything; the default provider on the Worker is "log" (records, never sends).
--
-- Events built: welcome (profile created), charging_started / charging_completed / charging_failed,
-- station_approved / station_rejected (owner), refund_completed, maintenance_alert (warning or
-- critical alert on an owner's station). Not built: low_balance / topup_completed (no stored-value
-- wallet, see docs/payments/WALLET_SCOPE_AND_LEDGER_GATE.md). Email verification and password reset
-- mails are sent by Supabase Auth itself, not by this outbox.
--
-- Rollback: drop the triggers and functions below, then the two tables. No existing table changes.

create table if not exists public.notification_preferences (
  user_id     uuid primary key references public.profiles(id) on delete cascade,
  email       boolean not null default true,
  sms         boolean not null default false,
  push        boolean not null default false,
  updated_at  timestamptz not null default now()
);
alter table public.notification_preferences enable row level security;
drop policy if exists notification_preferences_own on public.notification_preferences;
create policy notification_preferences_own on public.notification_preferences
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.notification_preferences from anon;

create table if not exists public.notifications (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references public.profiles(id) on delete cascade,
  event            text not null check (event in ('welcome','charging_started','charging_completed','charging_failed',
                     'station_approved','station_rejected','refund_completed','maintenance_alert')),
  channel          text not null default 'email' check (channel in ('email','sms','push')),
  data             jsonb not null default '{}'::jsonb,
  status           text not null default 'queued' check (status in ('queued','sending','sent','failed','skipped')),
  attempts         int not null default 0 check (attempts between 0 and 20),
  next_attempt_at  timestamptz not null default now(),
  provider         text,
  provider_ref     text,
  last_error       text check (last_error is null or length(last_error) <= 300),
  dedupe_key       text not null unique check (length(dedupe_key) <= 200),
  read_at          timestamptz,
  sent_at          timestamptz,
  created_at       timestamptz not null default now()
);
create index if not exists notifications_user_idx on public.notifications(user_id, created_at desc);
create index if not exists notifications_due_idx on public.notifications(next_attempt_at) where status = 'queued';
alter table public.notifications enable row level security;
drop policy if exists notifications_own_read on public.notifications;
create policy notifications_own_read on public.notifications for select to authenticated using (user_id = auth.uid());
drop policy if exists notifications_own_mark_read on public.notifications;
create policy notifications_own_mark_read on public.notifications for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.notifications from anon, authenticated;
grant select on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;

-- Enqueue one notification; respects the email preference (opted out → kept as 'skipped' for the inbox).
create or replace function ocpp_private.notify(p_user uuid, p_event text, p_key text, p_data jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare v_email boolean;
begin
  if p_user is null then return; end if;
  select coalesce((select np.email from public.notification_preferences np where np.user_id = p_user), true) into v_email;
  insert into public.notifications (user_id, event, data, dedupe_key, status)
  values (p_user, p_event, coalesce(p_data, '{}'::jsonb), left(p_event || ':' || p_key, 200),
          case when v_email then 'queued' else 'skipped' end)
  on conflict (dedupe_key) do nothing;
end $$;
revoke all on function ocpp_private.notify(uuid, text, text, jsonb) from public, anon, authenticated;

create or replace function ocpp_private.notify_profile_created() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform ocpp_private.notify(new.id, 'welcome', new.id::text, jsonb_build_object('name', new.full_name));
  return new;
end $$;
drop trigger if exists notify_profile_created on public.profiles;
create trigger notify_profile_created after insert on public.profiles
  for each row execute function ocpp_private.notify_profile_created();

create or replace function ocpp_private.notify_session_state() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_event text; v_station text;
begin
  if new.state is not distinct from old.state then return new; end if;
  v_event := case new.state::text when 'charging' then 'charging_started' when 'completed' then 'charging_completed'
                                  when 'failed' then 'charging_failed' else null end;
  if v_event is null then return new; end if;
  select s.name into v_station from public.stations s where s.id = new.station_id;
  perform ocpp_private.notify(new.user_id, v_event, new.id::text, jsonb_build_object(
    'sessionId', new.id, 'station', v_station, 'energyWh', new.energy_wh, 'costPhp', new.cost_php,
    'limitPhp', new.limit_php, 'stopReason', new.stop_reason, 'error', left(new.error, 200),
    'demo', new.is_simulated, 'at', now()));
  return new;
end $$;
drop trigger if exists notify_session_state on public.charging_sessions;
create trigger notify_session_state after update of state on public.charging_sessions
  for each row execute function ocpp_private.notify_session_state();

create or replace function ocpp_private.notify_station_review() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.listing_status is not distinct from old.listing_status or new.listing_status::text not in ('approved','rejected') then
    return new;
  end if;
  perform ocpp_private.notify(new.owner_id, 'station_' || new.listing_status::text,
    new.id || ':' || extract(epoch from now())::bigint::text, jsonb_build_object('stationId', new.id, 'station', new.name));
  return new;
end $$;
drop trigger if exists notify_station_review on public.stations;
create trigger notify_station_review after update of listing_status on public.stations
  for each row execute function ocpp_private.notify_station_review();

create or replace function ocpp_private.notify_refund() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_user uuid; v_demo boolean;
begin
  if new.state <> 'succeeded' or (tg_op = 'UPDATE' and old.state = 'succeeded') then return new; end if;
  select p.user_id, p.is_demo into v_user, v_demo from public.payment_transactions p where p.id = new.payment_id;
  perform ocpp_private.notify(v_user, 'refund_completed', new.id::text,
    jsonb_build_object('refundId', new.id, 'amountPhp', new.amount, 'demo', v_demo));
  return new;
end $$;
drop trigger if exists notify_refund on public.refunds;
create trigger notify_refund after insert or update of state on public.refunds
  for each row execute function ocpp_private.notify_refund();

create or replace function ocpp_private.notify_alert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_owner uuid; v_name text;
begin
  if new.severity not in ('warning','critical') or new.station_id is null then return new; end if;
  select s.owner_id, s.name into v_owner, v_name from public.stations s where s.id = new.station_id;
  perform ocpp_private.notify(v_owner, 'maintenance_alert', new.id::text, jsonb_build_object(
    'station', v_name, 'stationId', new.station_id, 'charger', new.charger_identity,
    'severity', new.severity, 'message', left(new.message, 200)));
  return new;
end $$;
drop trigger if exists notify_alert on public.alerts;
create trigger notify_alert after insert on public.alerts
  for each row execute function ocpp_private.notify_alert();

-- Worker: claim up to p_limit due rows (skip locked, so overlapping runs never send twice).
-- Each claim counts an attempt and pushes next_attempt_at out, so a crashed run retries later.
create or replace function public.ocpp_worker_notifications_due(p_token text, p_limit int default 20)
returns table (id uuid, event text, channel text, data jsonb, email text, full_name text, attempts int)
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform ocpp_private.assert_worker_token(p_token);
  -- A run that crashed after claiming leaves rows 'sending'; they become due again at their retry time.
  update public.notifications set status = 'queued' where status = 'sending' and next_attempt_at <= now();
  return query
  with c as (
    select n.id from public.notifications n
     where n.status = 'queued' and n.next_attempt_at <= now()
     order by n.next_attempt_at
     limit least(greatest(coalesce(p_limit, 20), 1), 50)
     for update skip locked
  ), u as (
    update public.notifications n
       set status = 'sending', attempts = n.attempts + 1,
           next_attempt_at = now() + make_interval(mins => least(5 * power(2, n.attempts)::int, 720))
      from c where n.id = c.id
    returning n.id, n.event, n.channel, n.data, n.user_id, n.attempts
  )
  select u.id, u.event, u.channel, u.data, au.email::text, p.full_name, u.attempts
    from u join auth.users au on au.id = u.user_id left join public.profiles p on p.id = u.user_id;
end $$;
revoke all on function public.ocpp_worker_notifications_due(text, int) from public, authenticated;
grant execute on function public.ocpp_worker_notifications_due(text, int) to anon, service_role;

-- Worker: record the provider's answer; returns {"status": sent|queued|failed|not_found}. Failure → queued again until 6 attempts, then failed.
create or replace function public.ocpp_worker_notification_result(p_token text, p_id uuid, p_ok boolean,
  p_provider text, p_ref text, p_error text, p_permanent boolean default false)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_status text;
begin
  perform ocpp_private.assert_worker_token(p_token);
  update public.notifications n set
    status = case when p_ok then 'sent' when p_permanent or n.attempts >= 6 then 'failed' else 'queued' end,
    provider = left(p_provider, 40), provider_ref = left(p_ref, 200),
    last_error = case when p_ok then null else left(coalesce(p_error, 'unknown'), 300) end,
    sent_at = case when p_ok then now() else null end
   where n.id = p_id and n.status = 'sending'
  returning n.status into v_status;
  return jsonb_build_object('status', coalesce(v_status, 'not_found'));
end $$;
revoke all on function public.ocpp_worker_notification_result(text, uuid, boolean, text, text, text, boolean) from public, authenticated;
grant execute on function public.ocpp_worker_notification_result(text, uuid, boolean, text, text, text, boolean) to anon, service_role;

-- Driver/owner inbox (SECURITY INVOKER: the RLS rules above are the only access rule).
create or replace function public.cf_notifications(p_limit int default 50)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'event', n.event, 'data', n.data, 'status', n.status,
                         'readAt', n.read_at, 'createdAt', n.created_at) order by n.created_at desc)
                       from (select * from public.notifications x where x.user_id = auth.uid()
                             order by x.created_at desc limit least(greatest(coalesce(p_limit, 50), 1), 100)) n), '[]'::jsonb),
    'unread', (select count(*) from public.notifications x where x.user_id = auth.uid() and x.read_at is null),
    'email', coalesce((select np.email from public.notification_preferences np where np.user_id = auth.uid()), true));
$$;
revoke all on function public.cf_notifications(int) from public, anon;
grant execute on function public.cf_notifications(int) to authenticated;

-- Mark read: the given ids, or all when p_ids is null. Returns how many changed.
create or replace function public.cf_notifications_read(p_ids uuid[] default null)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare v int;
begin
  if auth.uid() is null then raise exception 'sign in required' using errcode = '42501'; end if;
  if p_ids is not null and cardinality(p_ids) > 100 then raise exception 'at most 100 ids' using errcode = '22023'; end if;
  update public.notifications set read_at = now()
   where user_id = auth.uid() and read_at is null and (p_ids is null or id = any(p_ids));
  get diagnostics v = row_count;
  return jsonb_build_object('marked', v);
end $$;
revoke all on function public.cf_notifications_read(uuid[]) from public, anon;
grant execute on function public.cf_notifications_read(uuid[]) to authenticated;

create or replace function public.cf_notification_prefs_set(p_email boolean)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'sign in required' using errcode = '42501'; end if;
  if p_email is null then raise exception 'email must be true or false' using errcode = '22023'; end if;
  insert into public.notification_preferences (user_id, email, updated_at) values (auth.uid(), p_email, now())
  on conflict (user_id) do update set email = excluded.email, updated_at = now();
  return jsonb_build_object('email', p_email);
end $$;
revoke all on function public.cf_notification_prefs_set(boolean) from public, anon;
grant execute on function public.cf_notification_prefs_set(boolean) to authenticated;

-- 0034_cf_control_tools.sql: four tools for Control (AX-CTL-002).
--
-- 1. Start from Control. Two commands, both settled by the session itself, never by the dispatch:
--      startSession  (operator)  starts a charge that waits for a card tap. The driver's hold is already in place;
--                                nothing is started for a driver who has not paid.
--      testCharge    (admin)     a DEMO charge in the administrator's own name, to check a new charger. Real power
--                                flows and nobody is charged, so it needs allow_demo_on_live or a CF-TEST-* charger,
--                                the same rule as every other DEMO payment.
-- 2. Diagnostics. Command 'diagnostics' (admin). The file is kept in the charger's Durable Object, not here.
-- 3. Alerts by email to staff: each person chooses critical, all or none. The same alert for the same charger is sent
--    at most once an hour. A charger that is offline for 10 minutes makes one alert per outage.
-- 4. Roles on screen, for super administrators.
--
-- Rollback: drop the functions and the trigger settle_start_command_0034 below, re-run cf_control_command_create from 0021 and
-- ocpp_private.notify_alert from 0017, restore the check constraint of 0021 (after
-- deleting rows with the new commands), and drop the two columns.

alter table public.remote_commands drop constraint if exists remote_commands_command_check;
alter table public.remote_commands add constraint remote_commands_command_check
  check (command in ('reset','unlock','getConfig','setConfig','stopSession','availability','startSession','testCharge','diagnostics'));

-- ---------------------------------------------------------------- start from Control
create or replace function ocpp_private.start_waiting_session(p_identity text, p_session_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  s   public.charging_sessions%rowtype;
  pay public.payment_transactions%rowtype;
  k   public.connectors%rowtype;
begin
  select * into s from public.charging_sessions cs where cs.id = p_session_id for update;
  if not found or s.charger_identity <> p_identity then raise exception 'session not found on this charger' using errcode = 'P0002'; end if;
  if s.state <> 'starting' or s.start_mode <> 'card' or s.ocpp_transaction_id is not null or s.card_tap_expires_at <= now() then
    raise exception 'only a charge that is waiting for a card can be started here' using errcode = '55000';
  end if;
  select * into pay from public.payment_transactions p where p.id = s.payment_transaction_id;
  if pay.id is null or pay.state <> 'authorized' then raise exception 'this charge has no payment hold' using errcode = '55000'; end if;
  if not exists (select 1 from public.chargers ch where ch.ocpp_identity = p_identity and ch.connected) then
    raise exception 'charger is offline' using errcode = '55000';
  end if;
  select * into k from public.connectors x where x.id = s.connector_id;
  -- From here it is a remote start: the usual timeouts apply and a later card tap is still the same session.
  update public.charging_sessions set start_mode = 'remote', card_tap_expires_at = null where id = s.id;
  return jsonb_build_object('sessionId', s.id, 'idTag', s.id_tag, 'ocppConnectorId', k.ocpp_connector_id);
end $$;
revoke all on function ocpp_private.start_waiting_session(text, uuid) from public, anon, authenticated;

create or replace function ocpp_private.test_charge(p_identity text, p_connector numeric, p_limit numeric, p_key uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  ch      public.chargers%rowtype;
  k       public.connectors%rowtype;
  v_price numeric;
  v_pay   uuid := gen_random_uuid();
  v_sess  uuid := gen_random_uuid();
  v_tag   text := 'AX' || upper(left(replace(gen_random_uuid()::text, '-', ''), 12));
begin
  if p_limit < 1 or p_limit > 200 then raise exception 'limit must be between PHP 1 and PHP 200' using errcode = '22023'; end if;
  select * into ch from public.chargers c where c.ocpp_identity = p_identity for update;
  if ch.is_simulated then raise exception 'simulated chargers are not served by this backend' using errcode = '55000'; end if;
  if ch.ocpp_identity !~ '^CF-TEST-[A-Za-z0-9-]{1,32}$'
     and not coalesce((select b.allow_demo_on_live from ocpp_private.billing_settings b where b.singleton), false) then
    raise exception 'test charges are switched off on this system' using errcode = '55000';
  end if;
  if not ch.connected then raise exception 'charger is offline' using errcode = '55000'; end if;
  select * into k from public.connectors x where x.charger_id = ch.id and x.ocpp_connector_id = p_connector;
  if not found then raise exception 'connector not found' using errcode = 'P0002'; end if;
  if k.status not in ('Available','Preparing') then raise exception 'connector is %', lower(k.status) using errcode = '55000'; end if;
  if exists (select 1 from public.reservations r where r.connector_id = k.id and r.state in ('authorizing','requested','active')) then
    raise exception 'connector is reserved' using errcode = '55000';
  end if;
  if exists (select 1 from public.charging_sessions cs where cs.connector_id = k.id
              and cs.state in ('created','authorizing','authorized','starting','charging','stopping')) then
    raise exception 'connector already has an active session' using errcode = '55000';
  end if;
  select t.price_per_kwh into v_price from public.tariffs t where t.id = k.tariff_id;
  if v_price is null or v_price <= 0 then raise exception 'connector has no tariff configured' using errcode = '55000'; end if;

  insert into public.payment_transactions (id, user_id, provider, state, hold_amount, idempotency_key, provider_ref, is_demo)
  values (v_pay, auth.uid(), 'demo', 'authorized', round(p_limit, 2), 'test-charge:' || p_key::text, 'DEMO-TEST-CHARGE', true);
  insert into public.charging_sessions (id, user_id, station_id, connector_id, charger_identity, state, limit_php,
                                        price_per_kwh, payment_transaction_id, id_tag, is_simulated)
  values (v_sess, auth.uid(), ch.station_id, k.id, ch.ocpp_identity, 'starting', round(p_limit, 2), v_price, v_pay, v_tag, false);
  update public.payment_transactions set session_id = v_sess where id = v_pay;
  return jsonb_build_object('sessionId', v_sess, 'idTag', v_tag, 'ocppConnectorId', k.ocpp_connector_id);
end $$;
revoke all on function ocpp_private.test_charge(text, numeric, numeric, uuid) from public, anon, authenticated;

-- The charger's own StartTransaction (or its refusal) settles the command.
create or replace function ocpp_private.settle_start_command() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.state = 'starting' and new.state is distinct from old.state then
    update public.remote_commands c
       set status = case when new.state in ('failed','cancelled') then 'Rejected' else 'Accepted' end,
           detail = case when new.state in ('failed','cancelled')
                         then jsonb_build_object('session', new.state, 'message', coalesce(new.error, 'The charge did not start'))
                         else jsonb_build_object('session', new.state) end,
           completed_at = now()
     where c.charger_identity = new.charger_identity and c.status = 'pending'
       and c.command in ('startSession','testCharge') and c.params ->> 'sessionId' = new.id::text;
  end if;
  return new;
end $$;
revoke all on function ocpp_private.settle_start_command() from public, anon, authenticated;
drop trigger if exists settle_start_command_0034 on public.charging_sessions;
create trigger settle_start_command_0034 after update of state on public.charging_sessions
  for each row execute function ocpp_private.settle_start_command();

-- Copied from 0021; new: startSession, testCharge, diagnostics.
create or replace function public.cf_control_command_create(p_token text, p_command_id uuid, p_identity text, p_command text, p_params jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_role   text := ocpp_private.require_staff(p_token, false);
  v_admin  boolean := v_role in ('admin','super_admin');
  c        public.remote_commands%rowtype;
  v_params jsonb := coalesce(p_params, '{}'::jsonb);
  v_conn   integer;
  s        public.charging_sessions%rowtype;
  v_send   jsonb;
begin
  if p_command_id is null then raise exception 'command id is required' using errcode = '22023'; end if;
  select * into c from public.remote_commands where id = p_command_id;
  if found then
    if c.requested_by is distinct from auth.uid() then raise exception 'command id already used' using errcode = '55000'; end if;
    return ocpp_private.command_json(c) || jsonb_build_object('created', false);
  end if;
  if p_command not in ('reset','unlock','getConfig','setConfig','stopSession','availability','startSession','testCharge','diagnostics') then
    raise exception 'unsupported command' using errcode = '22023';
  end if;
  if p_command in ('reset','unlock','setConfig','testCharge','diagnostics') and not v_admin then
    raise exception 'your role cannot run %', p_command using errcode = '42501';
  end if;
  if not exists (select 1 from public.chargers ch where ch.ocpp_identity = p_identity) then
    raise exception 'charger not found' using errcode = 'P0002';
  end if;
  if jsonb_typeof(v_params) <> 'object' then raise exception 'params must be an object' using errcode = '22023'; end if;

  case p_command
    when 'reset' then
      if coalesce(v_params ->> 'kind', 'soft') not in ('soft','hard') then raise exception 'kind must be soft or hard' using errcode = '22023'; end if;
      v_params := jsonb_build_object('kind', coalesce(v_params ->> 'kind', 'soft'));
    when 'unlock' then
      if jsonb_typeof(v_params -> 'connectorId') <> 'number' then raise exception 'connectorId is required' using errcode = '22023'; end if;
      v_conn := (v_params ->> 'connectorId')::numeric;
      if v_conn < 1 or v_conn > 99 then raise exception 'connectorId must be 1 to 99' using errcode = '22023'; end if;
      v_params := jsonb_build_object('connectorId', v_conn);
    when 'getConfig' then
      if v_params ? 'keys' and (jsonb_typeof(v_params -> 'keys') <> 'array' or jsonb_array_length(v_params -> 'keys') > 50) then
        raise exception 'keys must be a list of up to 50' using errcode = '22023';
      end if;
      v_params := case when v_params ? 'keys' then jsonb_build_object('keys', v_params -> 'keys') else '{}'::jsonb end;
    when 'setConfig' then
      if jsonb_typeof(v_params -> 'key') <> 'string' or length(v_params ->> 'key') not between 1 and 50
         or jsonb_typeof(v_params -> 'value') <> 'string' or length(v_params ->> 'value') > 500 then
        raise exception 'key (1-50) and value (up to 500 characters) are required' using errcode = '22023';
      end if;
      v_params := jsonb_build_object('key', v_params ->> 'key', 'value', v_params ->> 'value');
    when 'availability' then
      -- ChangeAvailability: connectorId 0 = whole charger. Operators may take a charger out of service.
      if jsonb_typeof(v_params -> 'connectorId') <> 'number' or coalesce(v_params ->> 'type', '') not in ('Operative','Inoperative') then
        raise exception 'connectorId (0-99) and type (Operative or Inoperative) are required' using errcode = '22023';
      end if;
      v_conn := (v_params ->> 'connectorId')::numeric;
      if v_conn < 0 or v_conn > 99 then raise exception 'connectorId must be 0 to 99' using errcode = '22023'; end if;
      v_params := jsonb_build_object('connectorId', v_conn, 'type', v_params ->> 'type');
    when 'stopSession' then
      if coalesce(v_params ->> 'sessionId', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'sessionId is required' using errcode = '22023';
      end if;
      select * into s from public.charging_sessions cs where cs.id = (v_params ->> 'sessionId')::uuid;
      if not found or s.charger_identity <> p_identity then raise exception 'session not found on this charger' using errcode = 'P0002'; end if;
      if s.state not in ('starting','charging','stopping') then raise exception 'session is %', s.state using errcode = '55000'; end if;
      v_params := jsonb_build_object('sessionId', s.id);
    when 'startSession' then
      if coalesce(v_params ->> 'sessionId', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'sessionId is required' using errcode = '22023';
      end if;
      v_send := ocpp_private.start_waiting_session(p_identity, (v_params ->> 'sessionId')::uuid);
      v_params := jsonb_build_object('sessionId', v_send ->> 'sessionId');
    when 'testCharge' then
      if jsonb_typeof(v_params -> 'connectorId') is distinct from 'number' or jsonb_typeof(v_params -> 'limitPhp') is distinct from 'number' then
        raise exception 'connectorId and limitPhp are required' using errcode = '22023';
      end if;
      v_send := ocpp_private.test_charge(p_identity, (v_params ->> 'connectorId')::numeric, (v_params ->> 'limitPhp')::numeric, p_command_id);
      v_params := jsonb_build_object('sessionId', v_send ->> 'sessionId', 'connectorId', v_send -> 'ocppConnectorId', 'limitPhp', v_params -> 'limitPhp');
    when 'diagnostics' then
      if v_params ? 'days' and (jsonb_typeof(v_params -> 'days') <> 'number' or (v_params ->> 'days')::numeric not in (1, 3, 7)) then
        raise exception 'days must be 1, 3 or 7' using errcode = '22023';
      end if;
      v_params := jsonb_build_object('days', coalesce((v_params ->> 'days')::integer, 1));
  end case;

  insert into public.remote_commands (id, charger_identity, command, params, requested_by, requested_role)
  values (p_command_id, p_identity, p_command, v_params, auth.uid(), v_role) returning * into c;
  perform ocpp_private.audit('command.' || p_command, p_identity, v_params::text);
  -- 'send' is for the Worker only: it holds the session's idTag and is never stored with the command.
  return ocpp_private.command_json(c) || jsonb_build_object('created', true) || case when v_send is null then '{}'::jsonb else jsonb_build_object('send', v_send) end;
end $$;

-- Reading the file is recorded: it can hold card numbers and network settings.
create or replace function public.cf_control_diagnostics_open(p_token text, p_identity text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
begin
  perform ocpp_private.require_staff(p_token, true);
  if not exists (select 1 from public.chargers ch where ch.ocpp_identity = p_identity) then
    raise exception 'charger not found' using errcode = 'P0002';
  end if;
  perform ocpp_private.audit('diagnostics.download', p_identity);
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------- alerts by email
alter table public.notification_preferences add column if not exists staff_alerts text not null default 'critical';
alter table public.notification_preferences drop constraint if exists notification_preferences_staff_alerts_check;
alter table public.notification_preferences add constraint notification_preferences_staff_alerts_check
  check (staff_alerts in ('critical','all','none'));
alter table public.chargers add column if not exists offline_alerted_at timestamptz;

-- True when this person already got the same alert for the same charger in the last hour.
create or replace function ocpp_private.alert_sent_recently(p_user uuid, p_charger text, p_message text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.notifications n
    where n.user_id = p_user and n.event = 'maintenance_alert' and n.created_at > now() - interval '1 hour'
      and n.data ->> 'charger' is not distinct from p_charger and n.data ->> 'message' = left(p_message, 200));
$$;
revoke all on function ocpp_private.alert_sent_recently(uuid, text, text) from public, anon, authenticated;

-- 0017 told the station owner. New: staff too, by their own choice, and not the same alert twice within an hour.
create or replace function ocpp_private.notify_alert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_owner uuid; v_name text; v_data jsonb; r record;
begin
  if new.severity not in ('warning','critical') then return new; end if;
  select s.owner_id, s.name into v_owner, v_name from public.stations s where s.id = new.station_id;
  v_data := jsonb_build_object('station', v_name, 'stationId', new.station_id, 'charger', new.charger_identity,
    'severity', new.severity, 'message', left(new.message, 200));
  if v_owner is not null and not ocpp_private.alert_sent_recently(v_owner, new.charger_identity, new.message) then
    perform ocpp_private.notify(v_owner, 'maintenance_alert', new.id::text, v_data);
  end if;
  for r in
    select p.id from public.profiles p left join public.notification_preferences np on np.user_id = p.id
     where p.role in ('operator','admin','super_admin') and p.id is distinct from v_owner
       and coalesce(np.staff_alerts, 'critical') = any (case when new.severity = 'critical' then array['critical','all'] else array['all'] end)
  loop
    if not ocpp_private.alert_sent_recently(r.id, new.charger_identity, new.message) then
      perform ocpp_private.notify(r.id, 'maintenance_alert', new.id::text || ':' || r.id::text, v_data || '{"staff": true}'::jsonb);
    end if;
  end loop;
  return new;
end $$;

create or replace function public.cf_control_alert_email(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare np public.notification_preferences%rowtype;
begin
  perform ocpp_private.require_staff(p_token, false);
  select * into np from public.notification_preferences x where x.user_id = auth.uid();
  return jsonb_build_object('level', coalesce(np.staff_alerts, 'critical'), 'emailOff', not coalesce(np.email, true));
end $$;

create or replace function public.cf_control_alert_email_set(p_token text, p_level text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
begin
  perform ocpp_private.require_staff(p_token, false);
  if p_level is null or p_level not in ('critical','all','none') then raise exception 'level must be critical, all or none' using errcode = '22023'; end if;
  insert into public.notification_preferences (user_id, staff_alerts) values (auth.uid(), p_level)
  on conflict (user_id) do update set staff_alerts = excluded.staff_alerts, updated_at = now();
  return public.cf_control_alert_email(p_token);
end $$;

-- Worker cron: chargers of listed stations that have been silent for 10 minutes, once per outage.
create or replace function public.ocpp_worker_offline_sweep(p_token text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare r record; n integer := 0; b integer := 0;
begin
  perform ocpp_private.assert_worker_token(p_token);
  for r in
    select c.id, c.ocpp_identity, c.station_id, c.last_heartbeat_at from public.chargers c join public.stations s on s.id = c.station_id
     where not c.connected and c.commissioned and not c.is_simulated and s.listing_status = 'approved'
       and c.last_heartbeat_at < now() - interval '10 minutes' and c.offline_alerted_at is null
     for update of c skip locked
  loop
    update public.chargers set offline_alerted_at = now() where id = r.id;
    insert into public.alerts (severity, charger_identity, station_id, message)
    values ('critical', r.ocpp_identity, r.station_id, format('Charger %s is offline since %s.', r.ocpp_identity,
            to_char(r.last_heartbeat_at at time zone 'Asia/Manila', 'Mon DD HH24:MI')));
    n := n + 1;
  end loop;
  for r in update public.chargers c set offline_alerted_at = null where c.connected and c.offline_alerted_at is not null
           returning c.ocpp_identity, c.station_id loop
    insert into public.alerts (severity, charger_identity, station_id, message)
    values ('info', r.ocpp_identity, r.station_id, format('Charger %s is online again.', r.ocpp_identity));
    b := b + 1;
  end loop;
  return jsonb_build_object('offline', n, 'back', b);
end $$;
revoke all on function public.ocpp_worker_offline_sweep(text) from public, anon, authenticated;
grant execute on function public.ocpp_worker_offline_sweep(text) to anon, service_role;

-- ---------------------------------------------------------------- roles
create or replace function ocpp_private.require_super(p_token text)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if ocpp_private.require_caller(p_token) <> 'super_admin' then
    raise exception 'only a super administrator can manage roles' using errcode = '42501';
  end if;
end $$;
revoke all on function ocpp_private.require_super(text) from public, anon, authenticated;

-- Staff when the search is empty; otherwise up to 20 people whose email or name contains the text.
create or replace function public.cf_admin_users(p_token text, p_search text default '')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_q text := lower(btrim(coalesce(p_search, '')));
begin
  perform ocpp_private.require_super(p_token);
  if v_q <> '' and length(v_q) < 3 then raise exception 'type at least 3 letters' using errcode = '22023'; end if;
  return coalesce((select jsonb_agg(x.j order by x.rank, x.email) from (
    select jsonb_build_object('id', p.id, 'email', u.email, 'name', p.full_name, 'role', p.role, 'you', p.id = auth.uid(),
             'confirmed', ocpp_private.email_confirmed(p.id)) j,
           array_position(array['super_admin','admin','operator','owner','driver'], p.role::text) rank, u.email
      from public.profiles p join auth.users u on u.id = p.id
     where case when v_q = '' then p.role in ('operator','admin','super_admin')
                else position(v_q in lower(coalesce(u.email, ''))) > 0 or position(v_q in lower(coalesce(p.full_name, ''))) > 0 end
     order by 2, 3 limit case when v_q = '' then 100 else 20 end) x), '[]'::jsonb);
end $$;

-- Supabase Auth records when an address was confirmed; the column is read by name so that test databases without it work.
create or replace function ocpp_private.email_confirmed(p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select not (to_jsonb(u) ? 'email_confirmed_at' and to_jsonb(u) ->> 'email_confirmed_at' is null)
                     from auth.users u where u.id = p_user), false);
$$;
revoke all on function ocpp_private.email_confirmed(uuid) from public, anon, authenticated;

-- One change of role through set_user_role (0001), with a reason. Nobody changes their own role, so one super
-- administrator always remains. Owners are made and ended in Approvals, because they hold stations and balances.
create or replace function public.cf_admin_user_role(p_token text, p_user uuid, p_role text, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_old text; v_reason text := btrim(coalesce(p_reason, ''));
begin
  perform pg_advisory_xact_lock(hashtext('achargex.roles')); -- two people cannot demote each other at once
  perform ocpp_private.require_super(p_token);
  if p_role is null or p_role not in ('driver','operator','admin','super_admin') then
    raise exception 'role must be driver, operator, admin or super_admin' using errcode = '22023';
  end if;
  if length(v_reason) not between 3 and 200 then raise exception 'a reason (3-200 characters) is required' using errcode = '22023'; end if;
  if p_user = auth.uid() then raise exception 'you cannot change your own role' using errcode = '42501'; end if;
  select p.role::text into v_old from public.profiles p where p.id = p_user for update;
  if not found then raise exception 'person not found' using errcode = 'P0002'; end if;
  if v_old = 'owner' then raise exception 'this person is a station owner; use another account for staff' using errcode = '55000'; end if;
  if v_old = p_role then raise exception 'this person already has that role' using errcode = '55000'; end if;
  if p_role <> 'driver' and not ocpp_private.email_confirmed(p_user) then
    raise exception 'this person has not confirmed their email yet' using errcode = '55000';
  end if;
  perform public.set_user_role(p_user, p_role::public.app_role);
  perform ocpp_private.audit('role.reason', p_user::text, v_old || ' to ' || p_role || ': ' || v_reason);
  return jsonb_build_object('id', p_user, 'role', p_role);
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.cf_control_command_create(text, uuid, text, text, jsonb)', 'public.cf_control_diagnostics_open(text, text)',
    'public.cf_control_alert_email(text)', 'public.cf_control_alert_email_set(text, text)',
    'public.cf_admin_users(text, text)', 'public.cf_admin_user_role(text, uuid, text, text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

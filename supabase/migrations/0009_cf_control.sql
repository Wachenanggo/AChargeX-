-- 0009: operator console (Control) API for the Cloudflare Worker.
--
-- Same trust model as 0005/0008: the Worker forwards the caller's own JWT plus
-- the Worker token; roles come from profiles.role in the database.
--
-- Roles (mirrors packages/shared/src/roles.ts):
--   operator     control:view, control:remote_commands → getConfig, stopSession, alert ack
--   admin        + control:reset, control:configure, admin:audit → reset, unlock, setConfig,
--                payments, audit log, reconciliation
--   super_admin  everything admin has
--
-- Remote commands: the row is written (status pending) BEFORE the Worker asks the
-- charger's Durable Object to send the CALL. The id is the OCPP message id. The DO
-- reports the charger's answer, a timeout or "offline" through
-- ocpp_worker_command_result (Worker token only); a row leaves "pending" once.
-- A stopSession command is settled from the session itself: completed or cancelled →
-- Accepted; back to charging after the stop was dispatched (the charger refused) → Rejected.

alter table public.alerts
  add column if not exists acknowledged_by uuid references public.profiles(id) on delete set null,
  add column if not exists acknowledged_at timestamptz;

create table if not exists public.remote_commands (
  id                uuid primary key,
  charger_identity  text not null references public.chargers(ocpp_identity) on delete cascade,
  command           text not null check (command in ('reset','unlock','getConfig','setConfig','stopSession')),
  params            jsonb not null default '{}'::jsonb,
  status            text not null default 'pending'
                    check (status in ('pending','Accepted','Rejected','NotSupported','error','timeout','offline','dispatch_failed')),
  detail            jsonb,
  requested_by      uuid references public.profiles(id) on delete set null,
  requested_role    text not null,
  created_at        timestamptz not null default now(),
  completed_at      timestamptz
);
create index if not exists remote_commands_charger_idx on public.remote_commands(charger_identity, created_at desc);
create index if not exists remote_commands_pending_idx on public.remote_commands(status) where status = 'pending';
alter table public.remote_commands enable row level security;
revoke all on public.remote_commands from public, anon, authenticated;

-- ---------------------------------------------------------------- helpers
create or replace function ocpp_private.require_staff(p_token text, p_admin boolean)
returns text language plpgsql stable security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_caller(p_token);
begin
  if p_admin and v_role not in ('admin','super_admin') then
    raise exception 'administrators only' using errcode = '42501';
  end if;
  if v_role not in ('operator','admin','super_admin') then
    raise exception 'operators only' using errcode = '42501';
  end if;
  return v_role;
end $$;
revoke all on function ocpp_private.require_staff(text, boolean) from public, anon, authenticated;

create or replace function ocpp_private.command_json(c public.remote_commands)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id', c.id, 'chargerIdentity', c.charger_identity, 'command', c.command, 'params', c.params,
    'status', c.status, 'detail', c.detail, 'issuedAt', c.created_at, 'completedAt', c.completed_at, 'requestedRole', c.requested_role);
$$;
revoke all on function ocpp_private.command_json(public.remote_commands) from public, anon, authenticated;

-- Settles a stopSession command from its session; returns the (possibly updated) row.
create or replace function ocpp_private.settle_stop_command(p_id uuid)
returns public.remote_commands language plpgsql volatile security definer set search_path = '' as $$
declare c public.remote_commands%rowtype; v_state text;
begin
  select * into c from public.remote_commands where id = p_id for update;
  if c.command <> 'stopSession' or c.status <> 'pending' then return c; end if;
  select cs.state::text into v_state from public.charging_sessions cs where cs.id = (c.params ->> 'sessionId')::uuid;
  if v_state in ('completed','cancelled') then
    update public.remote_commands set status = 'Accepted', detail = jsonb_build_object('session', v_state), completed_at = now() where id = p_id returning * into c;
  elsif v_state = 'charging' and coalesce((c.detail ->> 'dispatched')::boolean, false) then
    -- The stop reached the charger and the session went back to charging: the charger refused it.
    update public.remote_commands set status = 'Rejected', detail = jsonb_build_object('session', v_state), completed_at = now() where id = p_id returning * into c;
  end if;
  return c;
end $$;
revoke all on function ocpp_private.settle_stop_command(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- commands
create or replace function public.cf_control_command_create(p_token text, p_command_id uuid, p_identity text, p_command text, p_params jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_role   text := ocpp_private.require_staff(p_token, false);
  v_admin  boolean := v_role in ('admin','super_admin');
  c        public.remote_commands%rowtype;
  v_params jsonb := coalesce(p_params, '{}'::jsonb);
  v_conn   integer;
  s        public.charging_sessions%rowtype;
begin
  if p_command_id is null then raise exception 'command id is required' using errcode = '22023'; end if;
  select * into c from public.remote_commands where id = p_command_id;
  if found then
    if c.requested_by is distinct from auth.uid() then raise exception 'command id already used' using errcode = '55000'; end if;
    return ocpp_private.command_json(c) || jsonb_build_object('created', false);
  end if;
  if p_command not in ('reset','unlock','getConfig','setConfig','stopSession') then
    raise exception 'unsupported command' using errcode = '22023';
  end if;
  if p_command in ('reset','unlock','setConfig') and not v_admin then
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
    when 'stopSession' then
      if coalesce(v_params ->> 'sessionId', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'sessionId is required' using errcode = '22023';
      end if;
      select * into s from public.charging_sessions cs where cs.id = (v_params ->> 'sessionId')::uuid;
      if not found or s.charger_identity <> p_identity then raise exception 'session not found on this charger' using errcode = 'P0002'; end if;
      if s.state not in ('starting','charging','stopping') then raise exception 'session is %', s.state using errcode = '55000'; end if;
      v_params := jsonb_build_object('sessionId', s.id);
  end case;

  insert into public.remote_commands (id, charger_identity, command, params, requested_by, requested_role)
  values (p_command_id, p_identity, p_command, v_params, auth.uid(), v_role) returning * into c;
  perform ocpp_private.audit('command.' || p_command, p_identity, v_params::text);
  return ocpp_private.command_json(c) || jsonb_build_object('created', true);
end $$;

-- Called by the Worker (Worker token, no user) with the charger's answer. A row leaves
-- "pending" once; later or repeated reports are ignored and the stored row is returned.
create or replace function public.ocpp_worker_command_result(p_token text, p_command_id uuid, p_status text, p_detail jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare c public.remote_commands%rowtype;
begin
  perform ocpp_private.assert_worker_token(p_token);
  if p_status not in ('Accepted','Rejected','NotSupported','error','timeout','offline','dispatch_failed') then
    raise exception 'bad status' using errcode = '22023';
  end if;
  if p_detail is not null and length(p_detail::text) > 20000 then raise exception 'detail too large' using errcode = '22023'; end if;
  update public.remote_commands set status = p_status, detail = p_detail, completed_at = now()
   where id = p_command_id and status = 'pending' and command <> 'stopSession' returning * into c;
  if not found then
    select * into c from public.remote_commands where id = p_command_id;
    if not found then raise exception 'command not found' using errcode = 'P0002'; end if;
    -- stopSession: an undeliverable stop is final here; a delivered one ("Accepted" from the
    -- Worker means sent) is only marked dispatched, and the outcome comes from the session.
    if c.command = 'stopSession' and c.status = 'pending' then
      if p_status in ('offline','dispatch_failed','error') then
        update public.remote_commands set status = p_status, detail = p_detail, completed_at = now() where id = c.id returning * into c;
      elsif p_status = 'Accepted' then
        update public.remote_commands set detail = jsonb_build_object('dispatched', true) where id = c.id returning * into c;
      end if;
    end if;
  end if;
  return ocpp_private.command_json(c);
end $$;

create or replace function public.cf_control_command(p_token text, p_command_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, false); c public.remote_commands%rowtype;
begin
  select * into c from public.remote_commands where id = p_command_id;
  if not found then raise exception 'command not found' using errcode = 'P0002'; end if;
  if c.command = 'stopSession' then c := ocpp_private.settle_stop_command(c.id); end if;
  return ocpp_private.command_json(c);
end $$;

-- ---------------------------------------------------------------- reads
create or replace function public.cf_control_overview(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, false);
begin
  return jsonb_build_object(
    'stations', (select jsonb_build_object('total', count(*), 'approved', count(*) filter (where listing_status = 'approved'),
                  'pending', count(*) filter (where listing_status = 'pending')) from public.stations),
    'chargers', (select jsonb_build_object('total', count(*), 'online', count(*) filter (where connected),
                  'simulated', count(*) filter (where is_simulated)) from public.chargers),
    'connectors', (select jsonb_build_object(
                  'available', count(*) filter (where k.status = 'Available' and ch.connected),
                  'charging', count(*) filter (where k.status in ('Charging','Preparing','SuspendedEV','SuspendedEVSE','Finishing') and ch.connected),
                  'faulted', count(*) filter (where k.status = 'Faulted'),
                  'offline', count(*) filter (where not ch.connected or k.status in ('Offline','Unavailable','Unknown')))
                  from public.connectors k join public.chargers ch on ch.id = k.charger_id),
    'sessions', (select jsonb_build_object('active', count(*) filter (where state in ('starting','charging','stopping')),
                  'completed', count(*) filter (where state = 'completed'),
                  'energyKwh', round(coalesce(sum(energy_wh) filter (where state = 'completed'), 0) / 1000.0, 2)) from public.charging_sessions),
    'alerts', (select count(*) from public.alerts where not acknowledged),
    'ownerApplications', (select count(*) from public.owners where status = 'pending'),
    'pendingCommands', (select count(*) from public.remote_commands where status = 'pending'));
end $$;

create or replace function public.cf_control_stations(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, false);
begin
  return coalesce((select jsonb_agg(ocpp_private.station_json(s.id) order by s.listing_status, s.name)
    from (select id, listing_status, name from public.stations order by updated_at desc limit 500) s), '[]'::jsonb);
end $$;

create or replace function public.cf_control_chargers(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, false);
begin
  return coalesce((select jsonb_agg(to_jsonb(ch) || jsonb_build_object(
      'station', jsonb_build_object('id', st.id, 'name', st.name, 'city', st.city, 'listing_status', st.listing_status),
      'connectors', coalesce((select jsonb_agg(to_jsonb(k) order by k.ocpp_connector_id) from public.connectors k where k.charger_id = ch.id), '[]'::jsonb))
      order by st.name, ch.ocpp_identity)
    from (select * from public.chargers order by created_at desc limit 500) ch join public.stations st on st.id = ch.station_id), '[]'::jsonb);
end $$;

create or replace function public.cf_control_charger(p_token text, p_identity text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, false); ch public.chargers%rowtype; st public.stations%rowtype; c record;
begin
  select * into ch from public.chargers where ocpp_identity = p_identity;
  if not found then raise exception 'charger not found' using errcode = 'P0002'; end if;
  select * into st from public.stations where id = ch.station_id;
  for c in select id from public.remote_commands where charger_identity = ch.ocpp_identity and command = 'stopSession' and status = 'pending' loop
    perform ocpp_private.settle_stop_command(c.id);
  end loop;
  return jsonb_build_object(
    'charger', to_jsonb(ch),
    'station', jsonb_build_object('id', st.id, 'name', st.name, 'city', st.city, 'listing_status', st.listing_status),
    'connectors', coalesce((select jsonb_agg(to_jsonb(k) order by k.ocpp_connector_id) from public.connectors k where k.charger_id = ch.id), '[]'::jsonb),
    'sessions', coalesce((select jsonb_agg(to_jsonb(x) - 'id_tag' order by x.created_at desc) from
                  (select * from public.charging_sessions where charger_identity = ch.ocpp_identity order by created_at desc limit 20) x), '[]'::jsonb),
    'commands', coalesce((select jsonb_agg(ocpp_private.command_json(x) order by x.created_at desc) from
                  (select * from public.remote_commands where charger_identity = ch.ocpp_identity order by created_at desc limit 20) x), '[]'::jsonb));
end $$;

create or replace function public.cf_control_sessions(p_token text, p_limit integer default 200)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, false);
begin
  return coalesce((select jsonb_agg(to_jsonb(x) - 'id_tag' order by x.created_at desc)
    from (select * from public.charging_sessions order by created_at desc limit greatest(1, least(coalesce(p_limit, 200), 200))) x), '[]'::jsonb);
end $$;

-- Payments for admins; provider references stay out of the console.
create or replace function public.cf_control_payments(p_token text, p_limit integer default 200)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, true);
begin
  return coalesce((select jsonb_agg(to_jsonb(x) - 'provider_ref' order by x.created_at desc)
    from (select * from public.payment_transactions order by created_at desc limit greatest(1, least(coalesce(p_limit, 200), 200))) x), '[]'::jsonb);
end $$;

create or replace function public.cf_control_alerts(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, false);
begin
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.at desc)
    from (select * from public.alerts order by at desc limit 200) x), '[]'::jsonb);
end $$;

create or replace function public.cf_control_alert_ack(p_token text, p_alert_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, false); a public.alerts%rowtype;
begin
  select * into a from public.alerts where id = p_alert_id for update;
  if not found then raise exception 'alert not found' using errcode = 'P0002'; end if;
  if not a.acknowledged then
    update public.alerts set acknowledged = true, acknowledged_by = auth.uid(), acknowledged_at = now() where id = a.id returning * into a;
    perform ocpp_private.audit('alert.ack', a.id::text);
  end if;
  return to_jsonb(a);
end $$;

create or replace function public.cf_control_audit(p_token text, p_limit integer default 300)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, true);
begin
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.at desc)
    from (select * from public.audit_logs order by at desc limit greatest(1, least(coalesce(p_limit, 300), 300))) x), '[]'::jsonb);
end $$;

-- Money checks an admin reviews. Each row names the session/payment and the problem;
-- nothing is changed here.
create or replace function public.cf_control_reconciliation(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, true);
begin
  return coalesce((select jsonb_agg(x order by x ->> 'at' desc) from (
    select jsonb_build_object('kind', 'completed_not_captured', 'sessionId', cs.id, 'paymentId', pt.id, 'paymentState', pt.state,
             'costPhp', cs.cost_php, 'isDemo', pt.is_demo, 'at', cs.stopped_at) x
      from public.charging_sessions cs join public.payment_transactions pt on pt.id = cs.payment_transaction_id
     where cs.state = 'completed' and pt.state not in ('captured','partially_refunded','refunded')
    union all
    select jsonb_build_object('kind', 'capture_differs_from_cost', 'sessionId', cs.id, 'paymentId', pt.id, 'costPhp', cs.cost_php,
             'capturedPhp', pt.captured_amount, 'isDemo', pt.is_demo, 'at', cs.stopped_at)
      from public.charging_sessions cs join public.payment_transactions pt on pt.id = cs.payment_transaction_id
     where cs.state = 'completed' and pt.state = 'captured' and pt.captured_amount is distinct from cs.cost_php
    union all
    select jsonb_build_object('kind', 'hold_open_over_24h', 'sessionId', pt.session_id, 'paymentId', pt.id, 'holdPhp', pt.hold_amount,
             'isDemo', pt.is_demo, 'at', pt.created_at)
      from public.payment_transactions pt
     where pt.state = 'authorized' and pt.created_at < now() - interval '24 hours'
    union all
    select jsonb_build_object('kind', 'failed_session_hold_not_voided', 'sessionId', cs.id, 'paymentId', pt.id, 'paymentState', pt.state,
             'isDemo', pt.is_demo, 'at', cs.created_at)
      from public.charging_sessions cs join public.payment_transactions pt on pt.id = cs.payment_transaction_id
     where cs.state in ('failed','cancelled') and pt.state = 'authorized'
    union all
    select jsonb_build_object('kind', 'charging_without_meter_30min', 'sessionId', cs.id, 'chargerIdentity', cs.charger_identity, 'at', cs.started_at)
      from public.charging_sessions cs
     where cs.state = 'charging' and coalesce((select max(mv.at) from public.meter_values mv where mv.session_id = cs.id), cs.started_at) < now() - interval '30 minutes'
  ) q limit 500), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------- grants
do $$
declare f text;
begin
  foreach f in array array[
    'public.cf_control_command_create(text, uuid, text, text, jsonb)',
    'public.cf_control_command(text, uuid)',
    'public.cf_control_overview(text)',
    'public.cf_control_stations(text)',
    'public.cf_control_chargers(text)',
    'public.cf_control_charger(text, text)',
    'public.cf_control_sessions(text, integer)',
    'public.cf_control_payments(text, integer)',
    'public.cf_control_alerts(text)',
    'public.cf_control_alert_ack(text, uuid)',
    'public.cf_control_audit(text, integer)',
    'public.cf_control_reconciliation(text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
revoke all on function public.ocpp_worker_command_result(text, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.ocpp_worker_command_result(text, uuid, text, jsonb) to anon;

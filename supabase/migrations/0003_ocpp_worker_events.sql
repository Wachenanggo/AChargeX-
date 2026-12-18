-- 0003: status mirror and OCPP 1.6 transactions for the Cloudflare OCPP Worker.
--
-- One entry point, public.ocpp_worker_call(token, identity, kind, data), gated by
-- the same Worker token as 0002 (SHA-256 in ocpp_private.worker_tokens). The
-- Worker passes the charger identity it authenticated; nothing here trusts a
-- client for station, owner, tariff, payment or session totals:
--   * energy and cost are computed here from the session's own meter_start_wh
--     and price_per_kwh, never taken from the caller;
--   * a transaction only starts for a session the CSMS created ('starting',
--     same charger, same idTag, same connector), never for simulated sessions;
--   * every transition runs in one statement-level transaction with row locks,
--     and repeated frames (charger retries after a lost reply) are idempotent.
-- Existing tables, policies and RLS are unchanged.

create sequence if not exists ocpp_private.transaction_id_seq start with 100000 maxvalue 2147483647;
revoke all on sequence ocpp_private.transaction_id_seq from public, anon, authenticated;

create or replace function ocpp_private.assert_worker_token(p_token text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_token is null or length(p_token) < 32 or not exists (
    select 1 from ocpp_private.worker_tokens t
    where t.token_sha256 = pg_catalog.sha256(pg_catalog.convert_to(p_token, 'UTF8'))
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
end
$$;
revoke all on function ocpp_private.assert_worker_token(text) from public, anon, authenticated;

create or replace function public.ocpp_worker_call(p_token text, p_identity text, p_kind text, p_data jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  ch        public.chargers%rowtype;
  s         public.charging_sessions%rowtype;
  pay       public.payment_transactions%rowtype;
  now_ts    timestamptz := now();
  v_conn    integer;
  v_status  text;
  v_err     text;
  v_tag     text;
  v_tx      text;
  v_meter   bigint;
  v_ts      timestamptz;
  v_energy  numeric;
  v_power   numeric;
  v_soc     numeric;
  v_cost    numeric;
  v_amount  numeric;
  v_limit   boolean := false;
  n         integer;
begin
  perform ocpp_private.assert_worker_token(p_token);
  if p_data is null or jsonb_typeof(p_data) <> 'object' then
    raise exception 'data must be an object' using errcode = '22023';
  end if;

  select * into ch from public.chargers c where c.ocpp_identity = p_identity;
  if not found then
    raise exception 'unknown charger' using errcode = 'P0002';
  end if;
  if ch.is_simulated then
    raise exception 'simulated chargers do not use this endpoint' using errcode = '42501';
  end if;

  v_ts := coalesce((p_data->>'timestamp')::timestamptz, now_ts);

  case p_kind
  when 'connected' then
    update public.chargers set connected = true, ocpp_version = '1.6', last_heartbeat_at = now_ts where id = ch.id;
    return jsonb_build_object('ok', true);

  when 'boot' then
    update public.chargers
       set connected = true,
           last_heartbeat_at = now_ts,
           vendor   = coalesce(left(p_data->>'vendor', 20), vendor),
           model    = coalesce(left(p_data->>'model', 20), model),
           firmware = coalesce(left(p_data->>'firmware', 50), firmware)
     where id = ch.id;
    return jsonb_build_object('ok', true);

  when 'heartbeat' then
    update public.chargers set connected = true, last_heartbeat_at = now_ts where id = ch.id;
    return jsonb_build_object('ok', true);

  when 'status' then
    v_conn   := (p_data->>'connectorId')::integer;
    v_status := p_data->>'status';
    v_err    := left(p_data->>'errorCode', 30);
    if v_conn is null or v_conn < 0 or v_status is null or v_status not in
       ('Available','Preparing','Charging','SuspendedEV','SuspendedEVSE','Finishing','Reserved','Unavailable','Faulted') then
      raise exception 'invalid status payload' using errcode = '22023';
    end if;
    update public.chargers set connected = true, last_heartbeat_at = now_ts where id = ch.id;
    if v_conn = 0 then
      if v_status in ('Unavailable', 'Faulted') then
        update public.connectors set status = v_status, status_updated_at = now_ts where charger_id = ch.id;
      end if;
    else
      update public.connectors set status = v_status, status_updated_at = now_ts
       where charger_id = ch.id and ocpp_connector_id = v_conn;
    end if;
    get diagnostics n = row_count;
    if v_status = 'Faulted' then
      insert into public.alerts (severity, charger_identity, station_id, message)
      values ('critical', p_identity, ch.station_id,
              format('Connector %s faulted%s.', v_conn, case when v_err is not null and v_err <> 'NoError' then format(' (%s)', v_err) else '' end));
    end if;
    return jsonb_build_object('ok', true, 'connectorsUpdated', n);

  when 'disconnected' then
    update public.chargers set connected = false where id = ch.id;
    update public.connectors set status = 'Offline', status_updated_at = now_ts where charger_id = ch.id;
    select count(*) into n from public.charging_sessions cs
     where cs.charger_identity = p_identity and cs.state in ('starting', 'charging', 'stopping');
    if n > 0 then
      insert into public.alerts (severity, charger_identity, station_id, message)
      values ('critical', p_identity, ch.station_id, format('Charger %s disconnected with %s active session(s).', p_identity, n));
    end if;
    return jsonb_build_object('ok', true, 'activeSessions', n);

  when 'authorize' then
    v_tag := p_data->>'idTag';
    return jsonb_build_object('status', case when exists (
      select 1 from public.charging_sessions cs
       where cs.charger_identity = p_identity and cs.id_tag = v_tag and not cs.is_simulated
         and cs.state in ('starting', 'charging')
    ) then 'Accepted' else 'Invalid' end);

  when 'start' then
    v_tag   := p_data->>'idTag';
    v_conn  := (p_data->>'connectorId')::integer;
    v_meter := (p_data->>'meterStart')::bigint;
    if v_tag is null or v_conn is null or v_meter is null then
      raise exception 'invalid start payload' using errcode = '22023';
    end if;

    select cs.* into s from public.charging_sessions cs
     where cs.charger_identity = p_identity and cs.id_tag = v_tag and not cs.is_simulated
       and cs.state in ('charging', 'stopping') and cs.meter_start_wh = v_meter
     limit 1;
    if found then
      return jsonb_build_object('transactionId', s.ocpp_transaction_id::integer, 'status', 'Accepted', 'sessionId', s.id, 'duplicate', true);
    end if;

    select cs.* into s from public.charging_sessions cs
      join public.connectors k on k.id = cs.connector_id
     where cs.charger_identity = p_identity and cs.id_tag = v_tag and not cs.is_simulated
       and cs.state = 'starting' and k.charger_id = ch.id and k.ocpp_connector_id = v_conn
     limit 1
     for update of cs;

    v_tx := nextval('ocpp_private.transaction_id_seq')::text;
    if not found then
      insert into public.alerts (severity, charger_identity, station_id, message)
      values ('warning', p_identity, ch.station_id,
              format('Charger started an unrecognised transaction (idTag "%s", connector %s). Rejected.', left(v_tag, 20), v_conn));
      return jsonb_build_object('transactionId', v_tx::integer, 'status', 'Invalid');
    end if;

    update public.charging_sessions
       set ocpp_transaction_id = v_tx, meter_start_wh = v_meter, started_at = v_ts, state = 'charging', error = null
     where id = s.id;
    return jsonb_build_object('transactionId', v_tx::integer, 'status', 'Accepted', 'sessionId', s.id);

  when 'meter' then
    v_tx     := p_data->>'transactionId';
    v_conn   := (p_data->>'connectorId')::integer;
    v_energy := (p_data->>'energyWh')::numeric;
    v_power  := (p_data->>'powerW')::numeric;
    v_soc    := (p_data->>'soc')::numeric;

    if v_tx is not null then
      select cs.* into s from public.charging_sessions cs
       where cs.charger_identity = p_identity and cs.ocpp_transaction_id = v_tx and cs.state in ('charging', 'stopping')
       limit 1
       for update;
    end if;
    if s.id is null and v_conn is not null and v_conn > 0 then
      select cs.* into s from public.charging_sessions cs
        join public.connectors k on k.id = cs.connector_id
       where cs.charger_identity = p_identity and k.charger_id = ch.id and k.ocpp_connector_id = v_conn and cs.state = 'charging'
       limit 1
       for update of cs;
    end if;
    if s.id is null or s.meter_start_wh is null then
      return jsonb_build_object('matched', false);
    end if;

    if v_energy is not null then
      s.energy_wh := greatest(v_energy - s.meter_start_wh, 0);
      s.cost_php  := round(s.energy_wh / 1000 * s.price_per_kwh, 2);
    end if;
    if v_power is not null then s.power_w := v_power; end if;

    if s.state = 'charging' and s.cost_php >= s.limit_php then
      s.state := 'stopping';
      s.stop_reason := coalesce(s.stop_reason, 'LimitReached');
      v_limit := true;
    end if;

    update public.charging_sessions
       set energy_wh = s.energy_wh, cost_php = s.cost_php, power_w = s.power_w, state = s.state, stop_reason = s.stop_reason
     where id = s.id;
    insert into public.meter_values (session_id, at, energy_wh, power_w, soc)
    values (s.id, v_ts, v_energy::bigint, v_power, case when v_soc between 0 and 100 then v_soc end);

    return jsonb_build_object('matched', true, 'sessionId', s.id, 'transactionId', s.ocpp_transaction_id::integer, 'limitReached', v_limit);

  when 'stop' then
    v_tx    := p_data->>'transactionId';
    v_meter := (p_data->>'meterStop')::bigint;
    if v_tx is null then
      raise exception 'invalid stop payload' using errcode = '22023';
    end if;

    select cs.* into s from public.charging_sessions cs
     where cs.charger_identity = p_identity and cs.ocpp_transaction_id = v_tx
     limit 1
     for update;
    if not found then
      return jsonb_build_object('matched', false);
    end if;
    if s.state = 'completed' then
      return jsonb_build_object('matched', true, 'sessionId', s.id, 'duplicate', true);
    end if;
    if s.state not in ('charging', 'stopping') then
      return jsonb_build_object('matched', true, 'sessionId', s.id, 'ignored', s.state);
    end if;

    if v_meter is not null and s.meter_start_wh is not null then
      s.meter_stop_wh := v_meter;
      s.energy_wh := greatest(v_meter - s.meter_start_wh, 0);
      s.cost_php  := round(s.energy_wh / 1000 * s.price_per_kwh, 2);
    end if;
    v_cost := least(s.cost_php, s.limit_php);

    if s.payment_transaction_id is not null then
      select p.* into pay from public.payment_transactions p where p.id = s.payment_transaction_id for update;
      if found and pay.state = 'authorized' then
        if pay.provider = 'demo' then
          v_amount := least(round(v_cost, 2), pay.hold_amount);
          if v_amount <= 0 then
            update public.payment_transactions set state = 'voided', captured_amount = 0 where id = pay.id;
            v_cost := 0;
          else
            update public.payment_transactions set state = 'captured', captured_amount = v_amount where id = pay.id;
            v_cost := v_amount;
          end if;
        else
          insert into public.alerts (severity, charger_identity, station_id, message)
          values ('critical', p_identity, ch.station_id, format('Session %s stopped but payment %s (%s) was not captured.', s.id, pay.id, pay.provider));
        end if;
      end if;
    end if;

    update public.charging_sessions
       set meter_stop_wh = s.meter_stop_wh, energy_wh = s.energy_wh, cost_php = v_cost, power_w = 0,
           stopped_at = v_ts, stop_reason = coalesce(s.stop_reason, left(p_data->>'reason', 40), 'Local'),
           state = 'completed', error = null
     where id = s.id;
    return jsonb_build_object('matched', true, 'sessionId', s.id, 'costPhp', v_cost);

  when 'stop_failed' then
    v_tx := p_data->>'transactionId';
    update public.charging_sessions cs
       set state = 'charging', error = left(coalesce(p_data->>'error', 'Charger did not accept the stop request.'), 200)
     where cs.charger_identity = p_identity and cs.ocpp_transaction_id = v_tx and cs.state = 'stopping';
    get diagnostics n = row_count;
    if n > 0 then
      insert into public.alerts (severity, charger_identity, station_id, message)
      values ('warning', p_identity, ch.station_id, format('Stop request for transaction %s failed: %s', v_tx, left(coalesce(p_data->>'error', 'unknown'), 120)));
    end if;
    return jsonb_build_object('ok', true, 'reverted', n);

  else
    raise exception 'unknown kind %', p_kind using errcode = '22023';
  end case;
end
$$;

revoke all on function public.ocpp_worker_call(text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.ocpp_worker_call(text, text, text, jsonb) to anon, service_role;

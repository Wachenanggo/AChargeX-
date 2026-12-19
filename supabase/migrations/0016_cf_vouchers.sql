-- 0016: vouchers for the Cloudflare backend. Server-side only: the browser sends a code, the
-- database decides whether it applies and what it is worth.
--
--   * kind 'fixed' (PHP off) or 'percent' (% off, at most cap_php); never more than the energy cost.
--   * one redemption per user per voucher; max_redemptions overall; starts/expires bounds; admin can switch off.
--   * checked and recorded at session create; a session that fails or is cancelled before charging
--     releases its redemption. The discount is worked out when the session stops, from the stored
--     voucher, and lowers what is captured: capture = min(cost - discount, hold). cost_php stays
--     the energy cost; discount_php is what the voucher took off.
--   * promotions on stations (station deals) stay display-only text; this is the only discount path.

create table if not exists public.vouchers (
  id               uuid primary key default gen_random_uuid(),
  code             text not null unique check (code ~ '^[A-Z0-9]{4,20}$'),
  kind             text not null check (kind in ('fixed','percent')),
  amount           numeric(10,2) not null check (amount > 0),
  cap_php          numeric(10,2) check (cap_php is null or (cap_php > 0 and cap_php <= 1500)),
  min_limit_php    numeric(10,2) not null default 1 check (min_limit_php between 1 and 1500),
  starts_at        timestamptz not null default now(),
  expires_at       timestamptz not null,
  max_redemptions  integer check (max_redemptions is null or max_redemptions > 0),
  active           boolean not null default true,
  created_at       timestamptz not null default now(),
  constraint vouchers_amount_ok check ((kind = 'fixed' and amount <= 500) or (kind = 'percent' and amount <= 100 and cap_php is not null)),
  constraint vouchers_window check (expires_at > starts_at)
);
create table if not exists public.voucher_redemptions (
  id          uuid primary key default gen_random_uuid(),
  voucher_id  uuid not null references public.vouchers(id),
  user_id     uuid not null references public.profiles(id),
  session_id  uuid not null unique references public.charging_sessions(id),
  created_at  timestamptz not null default now(),
  unique (voucher_id, user_id)
);
alter table public.vouchers enable row level security;
alter table public.voucher_redemptions enable row level security;
revoke all on public.vouchers, public.voucher_redemptions from public, anon, authenticated;
grant select on public.voucher_redemptions to authenticated;
drop policy if exists redemptions_own_read on public.voucher_redemptions;
create policy redemptions_own_read on public.voucher_redemptions for select to authenticated using (user_id = auth.uid());

alter table public.charging_sessions
  add column if not exists voucher_id uuid references public.vouchers(id),
  add column if not exists discount_php numeric(10,2) not null default 0 check (discount_php >= 0);
alter table public.charging_sessions drop constraint if exists sessions_discount_le_cost;
alter table public.charging_sessions add constraint sessions_discount_le_cost check (discount_php <= cost_php);

-- What a voucher takes off an energy cost (never more than the cost).
create or replace function ocpp_private.voucher_discount(v public.vouchers, p_cost numeric)
returns numeric language sql immutable set search_path = '' as $$
  select greatest(0, least(coalesce(p_cost, 0),
    case v.kind when 'fixed' then v.amount
                else least(round(coalesce(p_cost, 0) * v.amount / 100, 2), coalesce(v.cap_php, 0)) end))
$$;
revoke all on function ocpp_private.voucher_discount(public.vouchers, numeric) from public, anon, authenticated;

-- Checks a code for a user and limit; raises a plain message when it cannot be used.
create or replace function ocpp_private.voucher_check(p_code text, p_user uuid, p_limit numeric)
returns public.vouchers language plpgsql volatile security definer set search_path = '' as $$
declare v public.vouchers%rowtype; n integer;
begin
  select x.* into v from public.vouchers x where x.code = upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g')) for update;
  if not found or not v.active then raise exception 'voucher code not valid' using errcode = '22023'; end if;
  if now() < v.starts_at then raise exception 'voucher is not active yet' using errcode = '22023'; end if;
  if now() >= v.expires_at then raise exception 'voucher has expired' using errcode = '22023'; end if;
  if p_limit < v.min_limit_php then raise exception 'voucher needs a charging limit of at least PHP %', v.min_limit_php using errcode = '22023'; end if;
  if exists (select 1 from public.voucher_redemptions r where r.voucher_id = v.id and r.user_id = p_user) then
    raise exception 'you have already used this voucher' using errcode = '22023';
  end if;
  select count(*) into n from public.voucher_redemptions r where r.voucher_id = v.id;
  if v.max_redemptions is not null and n >= v.max_redemptions then raise exception 'voucher is fully redeemed' using errcode = '22023'; end if;
  return v;
end $$;
revoke all on function ocpp_private.voucher_check(text, uuid, numeric) from public, anon, authenticated;

-- Admin: create / switch off. Audit records the code (not secret) and terms.
create or replace function public.cf_admin_voucher_create(p_token text, p_code text, p_kind text, p_amount numeric, p_cap numeric,
                                                          p_expires timestamptz, p_max integer, p_min_limit numeric default 1)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, true); v public.vouchers%rowtype; v_code text := upper(btrim(coalesce(p_code, '')));
begin
  if p_expires is null or p_expires <= now() then raise exception 'expiry must be in the future' using errcode = '22023'; end if;
  begin
    insert into public.vouchers (code, kind, amount, cap_php, min_limit_php, expires_at, max_redemptions)
    values (v_code, p_kind, round(p_amount, 2), round(p_cap, 2), coalesce(p_min_limit, 1), p_expires, p_max) returning * into v;
  exception when unique_violation then raise exception 'voucher code already exists' using errcode = '23505';
           when check_violation then raise exception 'invalid voucher terms' using errcode = '22023';
  end;
  insert into public.audit_logs (actor_id, actor_role, action, target, detail)
  values (auth.uid()::text, v_role, 'voucher.create', v.id::text, format('%s %s %s%s', v.code, v.kind, v.amount, case when v.cap_php is not null then ' cap ' || v.cap_php else '' end));
  return jsonb_build_object('id', v.id, 'code', v.code, 'kind', v.kind, 'amount', v.amount, 'capPhp', v.cap_php, 'expiresAt', v.expires_at, 'maxRedemptions', v.max_redemptions, 'active', v.active, 'redeemed', 0);
end $$;
revoke all on function public.cf_admin_voucher_create(text, text, text, numeric, numeric, timestamptz, integer, numeric) from public, anon;
grant execute on function public.cf_admin_voucher_create(text, text, text, numeric, numeric, timestamptz, integer, numeric) to authenticated, service_role;

create or replace function public.cf_admin_voucher_off(p_token text, p_code text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, true); v public.vouchers%rowtype;
begin
  update public.vouchers set active = false where code = upper(btrim(coalesce(p_code, ''))) returning * into v;
  if not found then raise exception 'voucher not found' using errcode = 'P0002'; end if;
  insert into public.audit_logs (actor_id, actor_role, action, target, detail) values (auth.uid()::text, v_role, 'voucher.off', v.id::text, v.code);
  return jsonb_build_object('code', v.code, 'active', false);
end $$;
revoke all on function public.cf_admin_voucher_off(text, text) from public, anon;
grant execute on function public.cf_admin_voucher_off(text, text) to authenticated, service_role;

create or replace function public.cf_admin_vouchers(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform ocpp_private.require_staff(p_token, true);
  return coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'code', v.code, 'kind', v.kind, 'amount', v.amount, 'capPhp', v.cap_php,
           'expiresAt', v.expires_at, 'maxRedemptions', v.max_redemptions, 'active', v.active,
           'redeemed', (select count(*) from public.voucher_redemptions r where r.voucher_id = v.id)) order by v.created_at desc)
           from (select * from public.vouchers order by created_at desc limit 100) v), '[]'::jsonb);
end $$;
revoke all on function public.cf_admin_vouchers(text) from public, anon;
grant execute on function public.cf_admin_vouchers(text) to authenticated, service_role;


-- Copied from 0013; changed: voucher discount at stop (0016).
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
  tg        public.id_tags%rowtype;
  v_found   boolean;
  v_disc    numeric := 0;
  vc        public.vouchers%rowtype;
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
    -- 0013: app sessions first (remote starts and armed card taps), then RFID cards.
    v_tag := upper(p_data->>'idTag');
    select cs.* into s from public.charging_sessions cs
     where cs.charger_identity = p_identity and cs.id_tag = v_tag and not cs.is_simulated
       and cs.state in ('starting', 'charging')
     limit 1;
    if found and (s.start_mode = 'remote' or s.state = 'charging') then
      return jsonb_build_object('status', 'Accepted');
    end if;
    select t.* into tg from public.id_tags t where t.tag = v_tag;
    if not found then
      return jsonb_build_object('status', 'Invalid');
    end if;
    v_status := ocpp_private.id_tag_status(tg, now_ts);
    if v_status <> 'Accepted' then
      return jsonb_build_object('status', v_status);
    end if;
    -- An armed card session (the driver chose "tap my card" in the app, hold already in place).
    if s.id is not null and s.card_tap_expires_at > now_ts then
      return jsonb_build_object('status', 'Accepted');
    end if;
    -- Test cards start DEMO sessions on CF-TEST chargers only; a real card needs an armed session.
    return jsonb_build_object('status', case when tg.is_test and ocpp_private.test_local_start_ok(ch) then 'Accepted' else 'Invalid' end);

  when 'start' then
    v_tag   := upper(p_data->>'idTag');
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
       and (cs.start_mode = 'remote' or cs.card_tap_expires_at > now_ts)
     limit 1
     for update of cs;

    v_found := found;
    v_tx := nextval('ocpp_private.transaction_id_seq')::text;
    if v_found and s.start_mode = 'card' then
      select t.* into tg from public.id_tags t where t.id = s.id_tag_id;
      v_status := case when tg.id is null then 'Invalid' else ocpp_private.id_tag_status(tg, now_ts) end;
      if v_status <> 'Accepted' then
        return jsonb_build_object('transactionId', v_tx::integer, 'status', v_status);
      end if;
    end if;
    if not v_found then
      select t.* into tg from public.id_tags t where t.tag = v_tag;
      if found then
        v_status := ocpp_private.id_tag_status(tg, now_ts);
        if v_status <> 'Accepted' then
          return jsonb_build_object('transactionId', v_tx::integer, 'status', v_status);
        end if;
        if tg.is_test and ocpp_private.test_local_start_ok(ch) then
          return ocpp_private.test_local_start(ch, tg, v_conn, v_meter, v_ts, v_tx);
        end if;
      end if;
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
    -- 0016: a voucher lowers what is charged, never what was used; the discount is derived here
    -- from the stored voucher, never from the request.
    if s.voucher_id is not null then
      select v.* into vc from public.vouchers v where v.id = s.voucher_id;
      v_disc := ocpp_private.voucher_discount(vc, v_cost);
    end if;

    if s.payment_transaction_id is not null then
      select p.* into pay from public.payment_transactions p where p.id = s.payment_transaction_id for update;
      if found and pay.state = 'authorized' then
        if pay.provider = 'demo' then
          v_amount := least(round(v_cost - v_disc, 2), pay.hold_amount);
          if v_amount <= 0 then
            update public.payment_transactions set state = 'voided', captured_amount = 0 where id = pay.id;
            if v_disc = 0 then v_cost := 0; end if;
          else
            update public.payment_transactions set state = 'captured', captured_amount = v_amount where id = pay.id;
          end if;
        elsif pay.gateway is null then
          insert into public.alerts (severity, charger_identity, station_id, message)
          values ('critical', p_identity, ch.station_id, format('Session %s stopped but payment %s (%s) was not captured.', s.id, pay.id, pay.provider));
        end if;
        -- Gateway payments: the on_session_end trigger queues the settlement (min(cost, hold)).
      end if;
    end if;

    update public.charging_sessions
       set meter_stop_wh = s.meter_stop_wh, energy_wh = s.energy_wh, cost_php = v_cost, discount_php = v_disc, power_w = 0,
           stopped_at = v_ts, stop_reason = coalesce(s.stop_reason, left(p_data->>'reason', 40), 'Local'),
           state = 'completed', error = null
     where id = s.id;
    return jsonb_build_object('matched', true, 'sessionId', s.id, 'costPhp', v_cost, 'discountPhp', v_disc);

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

-- Copied from 0012; changed: settle min(cost - discount, hold).
create or replace function ocpp_private.on_session_end()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.state in ('completed','failed','cancelled') and old.state not in ('completed','failed','cancelled')
     and new.payment_transaction_id is not null then
    update public.payment_transactions p
       set settle_amount = case when new.state = 'completed' then least(round(new.cost_php - new.discount_php, 2), p.hold_amount) else 0 end,
           settle_requested_at = now()
     where p.id = new.payment_transaction_id and p.gateway is not null and p.state = 'authorized'
       and p.settle_requested_at is null;
  end if;
  if new.voucher_id is not null and new.state in ('failed','cancelled') and old.state not in ('completed','failed','cancelled') and new.started_at is null then
    delete from public.voucher_redemptions where session_id = new.id;
  end if;
  return new;
end $$;

-- Copied from 0012; changed: capture is compared with cost - discount.
create or replace function public.cf_control_reconciliation(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, true);
begin
  return coalesce((select jsonb_agg(x order by x ->> 'at' desc) from (
    select jsonb_build_object('kind', 'completed_not_captured', 'sessionId', cs.id, 'paymentId', pt.id, 'paymentState', pt.state,
             'costPhp', cs.cost_php, 'isDemo', pt.is_demo, 'at', cs.stopped_at) x
      from public.charging_sessions cs join public.payment_transactions pt on pt.id = cs.payment_transaction_id
     where cs.state = 'completed' and pt.state not in ('captured','partially_refunded','refunded')
       and not (pt.settle_requested_at is not null and pt.settle_requested_at > now() - interval '1 hour')
    union all
    select jsonb_build_object('kind', 'capture_differs_from_cost', 'sessionId', cs.id, 'paymentId', pt.id, 'costPhp', cs.cost_php,
             'capturedPhp', pt.captured_amount, 'isDemo', pt.is_demo, 'at', cs.stopped_at)
      from public.charging_sessions cs join public.payment_transactions pt on pt.id = cs.payment_transaction_id
     where cs.state = 'completed' and pt.state = 'captured' and pt.captured_amount is distinct from cs.cost_php - cs.discount_php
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
       and not (pt.settle_requested_at is not null and pt.settle_requested_at > now() - interval '1 hour')
    union all
    select jsonb_build_object('kind', 'charging_without_meter_30min', 'sessionId', cs.id, 'chargerIdentity', cs.charger_identity, 'at', cs.started_at)
      from public.charging_sessions cs
     where cs.state = 'charging' and coalesce((select max(mv.at) from public.meter_values mv where mv.session_id = cs.id), cs.started_at) < now() - interval '30 minutes'
    union all
    select jsonb_build_object('kind', 'settlement_retrying', 'sessionId', pt.session_id, 'paymentId', pt.id, 'gateway', pt.gateway,
             'attempts', pt.settle_attempts, 'error', pt.settle_error, 'settlePhp', pt.settle_amount, 'isDemo', pt.is_demo, 'at', pt.settle_last_attempt_at)
      from public.payment_transactions pt
     where pt.state = 'authorized' and pt.settle_requested_at is not null and pt.settle_error is not null
    union all
    select jsonb_build_object('kind', 'payment_review', 'sessionId', pt.session_id, 'paymentId', pt.id, 'gateway', pt.gateway,
             'paymentState', pt.state, 'note', pt.review_note, 'isDemo', pt.is_demo, 'at', pt.updated_at)
      from public.payment_transactions pt
     where pt.review_note is not null
    union all
    select jsonb_build_object('kind', 'refund_failed', 'paymentId', r.payment_id, 'refundId', r.id, 'refundKind', r.kind, 'amountPhp', r.amount,
             'error', r.error, 'attempts', r.attempts, 'at', r.updated_at)
      from public.refunds r
     where r.state = 'failed'
    union all
    select jsonb_build_object('kind', 'refund_pending_over_24h', 'paymentId', r.payment_id, 'refundId', r.id, 'refundKind', r.kind,
             'amountPhp', r.amount, 'attempts', r.attempts, 'at', r.created_at)
      from public.refunds r
     where r.state in ('requested','processing') and r.created_at < now() - interval '24 hours'
    union all
    select jsonb_build_object('kind', 'checkout_pending_expired', 'sessionId', pt.session_id, 'paymentId', pt.id, 'gateway', pt.gateway,
             'holdPhp', pt.hold_amount, 'isDemo', pt.is_demo, 'at', pt.checkout_expires_at)
      from public.payment_transactions pt
     where pt.state = 'pending' and pt.checkout_expires_at < now() - interval '1 hour'
    union all
    select jsonb_build_object('kind', 'paid_after_failure', 'sessionId', pt.session_id, 'paymentId', pt.id, 'gateway', pt.gateway,
             'amountPhp', w.payload -> 'amount', 'isDemo', pt.is_demo, 'at', w.received_at)
      from public.payment_transactions pt
      join public.webhook_events w on w.provider = pt.gateway and w.payload ->> 'paymentId' = pt.id::text and w.payload ->> 'type' = 'paid'
     where pt.state = 'failed'
  ) q limit 500), '[]'::jsonb);
end $$;

-- Copied from 0015; changed: optional voucher code.
drop function if exists public.cf_session_create(text, text, numeric, text, text);
create or replace function public.cf_session_create(p_token text, p_connector_id text, p_limit_php numeric, p_provider text, p_idempotency_key text, p_voucher text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := auth.uid();
  v_role   text;
  v_key    text;
  k        public.connectors%rowtype;
  ch       public.chargers%rowtype;
  st       public.stations%rowtype;
  s        public.charging_sessions%rowtype;
  v_price  numeric;
  v_limit  numeric;
  v_test   boolean := false;
  v_demo_live boolean := false;
  v_max    integer := 5;
  v_pay    uuid := gen_random_uuid();
  v_sess   uuid := gen_random_uuid();
  v_tag    text := 'AX' || upper(left(replace(gen_random_uuid()::text, '-', ''), 12));
  gw       ocpp_private.payment_gateways%rowtype;
  pt0      public.payment_transactions%rowtype;
  v_gw     boolean := false;
  v_expires timestamptz;
  rv       public.reservations%rowtype;
  vc       public.vouchers%rowtype;
begin
  perform ocpp_private.assert_worker_token(p_token);
  if v_uid is null then
    raise exception 'sign in to start charging' using errcode = '28000';
  end if;

  select p.role::text into v_role from public.profiles p where p.id = v_uid;
  if v_role is null or v_role not in ('driver', 'owner', 'super_admin') then
    raise exception 'this account cannot start charging sessions' using errcode = '42501';
  end if;

  if p_idempotency_key is null or length(p_idempotency_key) < 8 or length(p_idempotency_key) > 64 then
    raise exception 'idempotency key is required' using errcode = '22023';
  end if;
  v_key := 'u:' || v_uid::text || ':' || p_idempotency_key;

  select cs.* into s from public.charging_sessions cs
    join public.payment_transactions pt on pt.id = cs.payment_transaction_id
   where pt.idempotency_key = v_key and cs.user_id = v_uid;
  if found then
    select p.* into pt0 from public.payment_transactions p where p.id = s.payment_transaction_id;
    return jsonb_build_object('created', false, 'sessionId', s.id, 'state', s.state, 'idTag', s.id_tag,
                              'chargerIdentity', s.charger_identity,
                              'checkoutUrl', case when pt0.state = 'pending' and pt0.checkout_expires_at > now() then pt0.checkout_url end);
  end if;

  select coalesce(b.allow_demo_on_live, false), coalesce(b.max_starts_per_min, 5)
    into v_demo_live, v_max from ocpp_private.billing_settings b where b.singleton;
  v_demo_live := coalesce(v_demo_live, false);
  v_max := coalesce(v_max, 5);
  if (select count(*) from public.charging_sessions cs where cs.user_id = v_uid and cs.created_at > now() - interval '1 minute') >= v_max then
    raise exception 'too many start attempts; wait a minute' using errcode = '54000';
  end if;

  v_limit := round(p_limit_php, 2);
  if v_limit is null or v_limit < 1 or v_limit > 1500 then
    raise exception 'charging limit must be between PHP 1 and PHP 1500' using errcode = '22023';
  end if;

  select x.* into k from public.connectors x where x.id = p_connector_id;
  if not found then
    raise exception 'connector not found' using errcode = 'P0002';
  end if;
  select c.* into ch from public.chargers c where c.id = k.charger_id for update;
  select t.* into st from public.stations t where t.id = k.station_id;

  v_test := ch.ocpp_identity ~ '^CF-TEST-[A-Za-z0-9-]{1,32}$'
            and st.listing_status = 'draft'
            and exists (select 1 from ocpp_private.test_settings t where t.singleton and t.test_user_id = v_uid);

  if st.listing_status <> 'approved' and not v_test then
    raise exception 'station is not approved for charging yet' using errcode = '55000';
  end if;
  if ch.is_simulated then
    raise exception 'simulated chargers are not served by this backend' using errcode = '55000';
  end if;
  if not ch.commissioned and not v_test then
    raise exception 'charger has not been commissioned' using errcode = '55000';
  end if;
  if not ch.connected then
    raise exception 'charger is offline' using errcode = '55000';
  end if;
  -- 0015: an open reservation keeps the connector for its holder; the charger was given the
  -- reservation's idTag, so the holder's session uses that idTag.
  select r.* into rv from public.reservations r
   where r.connector_id = k.id and r.state in ('authorizing','requested','active') limit 1;
  if rv.id is not null and rv.user_id <> v_uid then
    raise exception 'connector is reserved' using errcode = '55000';
  end if;
  if rv.id is not null and rv.state <> 'active' then
    raise exception 'your reservation is not confirmed by the charger yet' using errcode = '55000';
  end if;
  if rv.id is not null then
    v_tag := rv.id_tag;
  end if;
  if k.status not in ('Available', 'Preparing') and not (rv.id is not null and k.status = 'Reserved') then
    raise exception 'connector is %', lower(k.status) using errcode = '55000';
  end if;
  if exists (
    select 1 from public.charging_sessions cs
     where cs.connector_id = k.id and cs.state in ('created','authorizing','authorized','starting','charging','stopping')
  ) then
    raise exception 'connector already has an active session' using errcode = '55000';
  end if;

  select t.price_per_kwh into v_price from public.tariffs t where t.id = k.tariff_id;
  if v_price is null and v_test then
    select t.price_per_kwh into v_price from ocpp_private.test_settings t where t.singleton;
  end if;
  if v_price is null or v_price <= 0 then
    raise exception 'connector has no tariff configured' using errcode = '55000';
  end if;

  if p_voucher is not null and btrim(p_voucher) <> '' then
    vc := ocpp_private.voucher_check(p_voucher, v_uid, v_limit);
  end if;

  if p_provider = 'demo' then
    if not v_test and not v_demo_live then
      raise exception 'demo payments cannot be used on a live charger; a real payment provider is required' using errcode = '55000';
    end if;

    insert into public.payment_transactions (id, user_id, provider, state, hold_amount, idempotency_key, provider_ref, is_demo)
    values (v_pay, v_uid, 'demo', 'authorized', v_limit, v_key, case when v_test then 'DEMO-CF-TEST' else 'DEMO' end, true);

    insert into public.charging_sessions (id, user_id, station_id, connector_id, charger_identity, state, limit_php,
                                          price_per_kwh, payment_transaction_id, id_tag, is_simulated)
    values (v_sess, v_uid, st.id, k.id, ch.ocpp_identity, 'starting', v_limit, v_price, v_pay, v_tag, false);
  elsif p_provider in ('gcash', 'maya', 'card', 'qrph') then
    -- An enabled gateway listing this method. Sandbox gateways only on CF-TEST-* chargers, or on
    -- live chargers when allow_demo_on_live; live gateways never on CF-TEST-* chargers.
    select g.* into gw from ocpp_private.payment_gateways g
     where g.enabled and p_provider = any (g.methods)
       and case when v_test then g.mode = 'sandbox' else (g.mode = 'live' or v_demo_live) end
     order by (g.mode = 'live') desc, g.gateway
     limit 1;
    if not found then
      if exists (select 1 from ocpp_private.payment_gateways g where g.enabled and p_provider = any (g.methods)) then
        if v_test then
          raise exception 'live payment gateways cannot be used on test chargers' using errcode = '55000';
        end if;
        raise exception 'sandbox payments cannot be used on a live charger; a live payment gateway is required' using errcode = '55000';
      end if;
      raise exception 'this payment method is not available' using errcode = '22023';
    end if;
    v_gw := true;
    v_expires := now() + interval '15 minutes';

    insert into public.payment_transactions (id, user_id, provider, state, hold_amount, idempotency_key, is_demo, gateway, checkout_expires_at)
    values (v_pay, v_uid, p_provider, 'pending', v_limit, v_key, gw.mode = 'sandbox', gw.gateway, v_expires);

    insert into public.charging_sessions (id, user_id, station_id, connector_id, charger_identity, state, limit_php,
                                          price_per_kwh, payment_transaction_id, id_tag, is_simulated)
    values (v_sess, v_uid, st.id, k.id, ch.ocpp_identity, 'authorizing', v_limit, v_price, v_pay, v_tag, false);
  else
    raise exception 'this payment method is not available' using errcode = '22023';
  end if;

  update public.payment_transactions set session_id = v_sess where id = v_pay;
  if vc.id is not null then
    update public.charging_sessions set voucher_id = vc.id where id = v_sess;
    insert into public.voucher_redemptions (voucher_id, user_id, session_id) values (vc.id, v_uid, v_sess);
  end if;
  if rv.id is not null then
    update public.charging_sessions set reservation_id = rv.id where id = v_sess;
  end if;

  insert into public.audit_logs (actor_id, actor_role, action, target, detail)
  values (v_uid::text, v_role, 'session.start', v_sess::text,
          format('%s#%s limit PHP %s via Cloudflare (%s%s)', ch.ocpp_identity, k.ocpp_connector_id, v_limit, p_provider,
                 case when v_gw then ', gateway ' || gw.gateway || ' ' || gw.mode else '' end));

  if v_gw then
    return jsonb_build_object('created', true, 'sessionId', v_sess, 'state', 'authorizing', 'idTag', v_tag,
                              'chargerIdentity', ch.ocpp_identity, 'ocppConnectorId', k.ocpp_connector_id,
                              'paymentId', v_pay, 'gateway', gw.gateway, 'method', p_provider, 'amount', v_limit, 'currency', 'PHP',
                              'checkoutExpiresAt', v_expires, 'isDemo', gw.mode = 'sandbox');
  end if;

  return jsonb_build_object('created', true, 'sessionId', v_sess, 'state', 'starting', 'idTag', v_tag,
                            'chargerIdentity', ch.ocpp_identity, 'ocppConnectorId', k.ocpp_connector_id);
end
$$;
revoke all on function public.cf_session_create(text, text, numeric, text, text, text) from public, anon, authenticated;
grant execute on function public.cf_session_create(text, text, numeric, text, text, text) to authenticated;

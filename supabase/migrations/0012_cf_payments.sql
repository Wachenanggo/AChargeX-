-- 0012: payments backbone for the Cloudflare backend (gateway-neutral; no real money here).
--
-- Facts this is built around:
--   * GCash and Maya e-wallets usually cannot hold money the way cards can. A gateway
--     row says whether it supports holds. Without holds the customer pays the limit up
--     front and the unused part is refunded ('unused_prepayment' refund row).
--   * No gateway has been chosen. Only a disabled 'sandbox' row is seeded. Enabling a
--     gateway is an admin decision taken in SQL:
--       update ocpp_private.payment_gateways set enabled = true where gateway = 'sandbox';
--
-- Flow (gateway payments):
--   cf_session_create      payment 'pending' (checkout expires in 15 min), session 'authorizing',
--                          no RemoteStart. The Worker creates the checkout through its adapter
--                          and stores the reference with ocpp_worker_payment_attach.
--   webhook (signed)       ocpp_worker_payment_event: 'paid' → payment 'authorized', session
--                          'starting', the Worker sends RemoteStart. 'failed'/'expired' → payment
--                          failed, session cancelled.
--   session end            trigger on_session_end: settle_amount = min(cost, hold) if completed,
--                          else 0; settle_requested_at = now().
--   cron (Worker)          ocpp_worker_payment_sweep, ocpp_worker_settlements_due →
--                          adapter.settle → ocpp_worker_payment_settled; ocpp_worker_refunds_due →
--                          adapter.refund → ocpp_worker_refund_result.
--   admin refunds          cf_admin_refund (admin only), bounded by captured − refunds.
--
-- Trust: Worker-only functions need the Worker token (granted to anon, refused to
-- authenticated so a browser session cannot call them). Customer and admin functions need
-- the Worker token plus a signed-in caller; roles are read from public.profiles. Webhook
-- payloads are stored sanitized (type, reference, amount, currency): never raw bodies,
-- never card data.

-- ---------------------------------------------------------------- gateways
create table if not exists ocpp_private.payment_gateways (
  gateway        text primary key check (gateway ~ '^[a-z][a-z0-9_]{1,31}$'),
  enabled        boolean not null default false,
  mode           text not null check (mode in ('sandbox','live')),
  methods        text[] not null check (cardinality(methods) between 1 and 4
                                        and methods <@ array['gcash','maya','card','qrph']::text[]),
  supports_hold  boolean not null default false,
  updated_at     timestamptz not null default now()
);
revoke all on ocpp_private.payment_gateways from public, anon, authenticated;
alter table ocpp_private.payment_gateways enable row level security;
-- The sandbox behaves like an e-wallet (no hold): it exercises the harder prepay + refund path.
insert into ocpp_private.payment_gateways (gateway, enabled, mode, methods, supports_hold)
values ('sandbox', false, 'sandbox', array['gcash','maya','card','qrph'], false)
on conflict (gateway) do nothing;

-- ---------------------------------------------------------------- columns
alter table public.payment_transactions
  add column if not exists gateway                text,
  add column if not exists checkout_url           text,
  add column if not exists checkout_expires_at    timestamptz,
  add column if not exists settle_amount          numeric(10,2),
  add column if not exists settle_requested_at    timestamptz,
  add column if not exists settle_attempts        integer not null default 0,
  add column if not exists settle_last_attempt_at timestamptz,
  add column if not exists settle_error           text,
  add column if not exists review_note            text;
alter table public.payment_transactions
  drop constraint if exists payments_settle_le_hold,
  add constraint payments_settle_le_hold check (settle_amount is null or (settle_amount >= 0 and settle_amount <= hold_amount));
create unique index if not exists payments_gateway_ref_uidx on public.payment_transactions(gateway, provider_ref);
create index if not exists payments_settle_due_idx on public.payment_transactions(settle_requested_at)
  where state = 'authorized' and settle_requested_at is not null;
create index if not exists payments_pending_idx on public.payment_transactions(checkout_expires_at) where state = 'pending';

alter table public.refunds
  add column if not exists kind             text not null default 'refund',
  add column if not exists idempotency_key  text,
  add column if not exists provider_ref     text,
  add column if not exists requested_by     uuid references public.profiles(id) on delete set null,
  add column if not exists attempts         integer not null default 0,
  add column if not exists last_attempt_at  timestamptz,
  add column if not exists error            text,
  add column if not exists updated_at       timestamptz not null default now();
alter table public.refunds
  drop constraint if exists refunds_kind_check,
  add constraint refunds_kind_check check (kind in ('refund','unused_prepayment'));
create unique index if not exists refunds_idempotency_uidx on public.refunds(idempotency_key);
create index if not exists refunds_open_idx on public.refunds(state) where state in ('requested','processing');

-- ---------------------------------------------------------------- helpers (private)
create or replace function ocpp_private.system_audit(p_action text, p_target text, p_detail text default null)
returns void language sql volatile security definer set search_path = '' as $$
  insert into public.audit_logs (actor_id, actor_role, action, target, detail)
  values ('system', 'system', p_action, p_target, left(p_detail, 300));
$$;
revoke all on function ocpp_private.system_audit(text, text, text) from public, anon, authenticated;

-- Sum of customer refunds (not unused-prepayment returns) that count against what was captured.
create or replace function ocpp_private.refunded_total(p_payment_id uuid, p_only_succeeded boolean)
returns numeric language sql stable security definer set search_path = '' as $$
  select coalesce(sum(r.amount), 0) from public.refunds r
   where r.payment_id = p_payment_id and r.kind = 'refund'
     and (r.state = 'succeeded' or (not p_only_succeeded and r.state in ('requested','processing')));
$$;
revoke all on function ocpp_private.refunded_total(uuid, boolean) from public, anon, authenticated;

-- Moves a captured payment to partially_refunded / refunded from its succeeded refunds.
create or replace function ocpp_private.apply_refund_state(p_payment_id uuid)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare p public.payment_transactions%rowtype; v_done numeric;
begin
  select * into p from public.payment_transactions where id = p_payment_id for update;
  if p.state not in ('captured','partially_refunded') then return p.state::text; end if;
  v_done := ocpp_private.refunded_total(p.id, true);
  if v_done <= 0 then return p.state::text; end if;
  update public.payment_transactions
     set state = case when v_done >= coalesce(p.captured_amount, 0) then 'refunded' else 'partially_refunded' end::public.payment_state
   where id = p.id
  returning state::text into p.state;
  return p.state::text;
end $$;
revoke all on function ocpp_private.apply_refund_state(uuid) from public, anon, authenticated;

-- Copied from 0005; changed: the provider block (gateway methods), the idempotent replay
-- (returns the stored checkoutUrl while the payment is pending), and the audit detail.
create or replace function public.cf_session_create(p_token text, p_connector_id text, p_limit_php numeric, p_provider text, p_idempotency_key text)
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
  if k.status not in ('Available', 'Preparing') then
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
revoke all on function public.cf_session_create(text, text, numeric, text, text) from public, anon, authenticated;
grant execute on function public.cf_session_create(text, text, numeric, text, text) to authenticated;

-- Copied from 0005; changed: an 'authorizing' session (waiting for payment) can be cancelled.
create or replace function public.cf_session_stop(p_token text, p_session_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_role text;
  s      public.charging_sessions%rowtype;
  v_own  boolean;
begin
  perform ocpp_private.assert_worker_token(p_token);
  if v_uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  select p.role::text into v_role from public.profiles p where p.id = v_uid;

  select cs.* into s from public.charging_sessions cs where cs.id = p_session_id for update;
  if not found then
    raise exception 'session not found' using errcode = 'P0002';
  end if;
  v_own := s.user_id = v_uid;
  if not v_own and coalesce(v_role, '') not in ('operator', 'admin', 'super_admin') then
    raise exception 'session not found' using errcode = 'P0002';
  end if;

  if s.state = 'authorizing' then
    -- Waiting for payment: cancel. A pending payment is left to the sweep; if it is paid later
    -- the webhook refunds it in full.
    update public.charging_sessions
       set state = 'cancelled', error = 'Cancelled before payment was completed.', stopped_at = now()
     where id = s.id;
    insert into public.audit_logs (actor_id, actor_role, action, target, detail)
    values (v_uid::text, coalesce(v_role, ''), 'session.cancel', s.id::text, 'awaiting payment');
    return jsonb_build_object('action', 'cancelled');
  end if;

  if s.state = 'starting' then
    update public.charging_sessions
       set state = 'cancelled', error = 'Cancelled before charging started.', stopped_at = now()
     where id = s.id;
    update public.payment_transactions set state = 'voided', captured_amount = 0
     where id = s.payment_transaction_id and state = 'authorized' and provider = 'demo';
    insert into public.audit_logs (actor_id, actor_role, action, target, detail)
    values (v_uid::text, coalesce(v_role, ''), 'session.cancel', s.id::text, null);
    return jsonb_build_object('action', 'cancelled');
  end if;

  if s.state = 'charging' then
    update public.charging_sessions
       set state = 'stopping', stop_reason = case when v_own then 'Remote' else 'RemoteByOperator' end, error = null
     where id = s.id;
  elsif s.state <> 'stopping' then
    raise exception 'session is %', s.state using errcode = '55000';
  end if;

  insert into public.audit_logs (actor_id, actor_role, action, target, detail)
  values (v_uid::text, coalesce(v_role, ''), 'session.stop', s.id::text, null);
  return jsonb_build_object('action', 'stop', 'transactionId', s.ocpp_transaction_id::integer, 'chargerIdentity', s.charger_identity);
end
$$;
revoke all on function public.cf_session_stop(text, uuid) from public, anon, authenticated;
grant execute on function public.cf_session_stop(text, uuid) to authenticated;

-- Copied from 0003; changed: no "not captured" alert for gateway payments, which the settlement
-- job captures after the session ends.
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
        elsif pay.gateway is null then
          insert into public.alerts (severity, charger_identity, station_id, message)
          values ('critical', p_identity, ch.station_id, format('Session %s stopped but payment %s (%s) was not captured.', s.id, pay.id, pay.provider));
        end if;
        -- Gateway payments: the on_session_end trigger queues the settlement (min(cost, hold)).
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

-- ---------------------------------------------------------------- session end → settlement request
-- For an authorized gateway payment: settle min(cost, hold) when the session completed, else 0.
-- Pending (unpaid) payments are left to the sweep. Demo payments are settled inline (0003/0004).
create or replace function ocpp_private.on_session_end()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.state in ('completed','failed','cancelled') and old.state not in ('completed','failed','cancelled')
     and new.payment_transaction_id is not null then
    update public.payment_transactions p
       set settle_amount = case when new.state = 'completed' then least(round(new.cost_php, 2), p.hold_amount) else 0 end,
           settle_requested_at = now()
     where p.id = new.payment_transaction_id and p.gateway is not null and p.state = 'authorized'
       and p.settle_requested_at is null;
  end if;
  return new;
end $$;
revoke all on function ocpp_private.on_session_end() from public, anon, authenticated;
drop trigger if exists on_session_end on public.charging_sessions;
create trigger on_session_end after update of state on public.charging_sessions
  for each row execute function ocpp_private.on_session_end();

-- ---------------------------------------------------------------- Worker: checkout attach
-- Stores the gateway's checkout reference and URL. With p_error (adapter missing or failed),
-- the payment fails and its authorizing session is cancelled. Only touches a pending payment.
create or replace function public.ocpp_worker_payment_attach(p_token text, p_payment_id uuid, p_provider_ref text, p_checkout_url text, p_error text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare p public.payment_transactions%rowtype;
begin
  perform ocpp_private.assert_worker_token(p_token);
  select * into p from public.payment_transactions where id = p_payment_id for update;
  if not found or p.gateway is null then raise exception 'payment not found' using errcode = 'P0002'; end if;
  if p.state <> 'pending' then return jsonb_build_object('ok', true, 'state', p.state, 'ignored', true); end if;

  if p_error is not null or p_provider_ref is null then
    update public.payment_transactions set state = 'failed', review_note = null,
           settle_error = left(coalesce(p_error, 'no checkout reference'), 200)
     where id = p.id;
    update public.charging_sessions set state = 'cancelled', stopped_at = now(),
           error = 'Payment could not be started. Nothing was charged.'
     where id = p.session_id and state = 'authorizing';
    perform ocpp_private.system_audit('payment.checkout_failed', p.id::text, left(p_error, 200));
    return jsonb_build_object('ok', true, 'state', 'failed');
  end if;

  if p_provider_ref !~ '^[A-Za-z0-9_:.-]{4,128}$' then
    raise exception 'invalid provider reference' using errcode = '22023';
  end if;
  if p_checkout_url is null or length(p_checkout_url) > 1000 or p_checkout_url !~ '^https?://\S+$' then
    raise exception 'invalid checkout url' using errcode = '22023';
  end if;
  if p.provider_ref is not null and p.provider_ref <> p_provider_ref then
    raise exception 'payment already has a checkout' using errcode = '55000';
  end if;
  update public.payment_transactions set provider_ref = p_provider_ref, checkout_url = p_checkout_url where id = p.id;
  perform ocpp_private.system_audit('payment.checkout', p.id::text, p.gateway);
  return jsonb_build_object('ok', true, 'state', 'pending');
end $$;

-- ---------------------------------------------------------------- Worker: verified gateway event
-- Called only after the Worker verified the webhook signature. One row per (gateway, event id)
-- in webhook_events; a repeated event id returns 'duplicate' and changes nothing.
create or replace function public.ocpp_worker_payment_event(p_token text, p_gateway text, p_event_id text, p_type text,
                                                            p_provider_ref text, p_amount numeric, p_currency text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  p   public.payment_transactions%rowtype;
  s   public.charging_sessions%rowtype;
  k   public.connectors%rowtype;
  v_station text;
  v_amount  numeric := round(p_amount, 2);
begin
  perform ocpp_private.assert_worker_token(p_token);
  if p_gateway is null or p_gateway !~ '^[a-z][a-z0-9_]{1,31}$' or p_event_id is null or p_event_id !~ '^[A-Za-z0-9_:.-]{1,128}$'
     or p_type is null or p_type not in ('paid','failed','expired','other') then
    raise exception 'invalid event' using errcode = '22023';
  end if;
  if p_provider_ref is null or p_provider_ref !~ '^[A-Za-z0-9_:.-]{4,128}$' then
    raise exception 'invalid provider reference' using errcode = '22023';
  end if;

  if exists (select 1 from public.webhook_events w where w.provider = p_gateway and w.event_id = p_event_id) then
    return jsonb_build_object('result', 'duplicate');
  end if;
  select * into p from public.payment_transactions where gateway = p_gateway and provider_ref = p_provider_ref for update;
  if not found then
    -- Nothing written: the gateway retries, and the checkout reference may not be stored yet.
    return jsonb_build_object('result', 'unknown_payment');
  end if;

  insert into public.webhook_events (provider, event_id, signature_valid, payload, processed_at)
  values (p_gateway, p_event_id, true,
          jsonb_build_object('type', p_type, 'providerRef', p_provider_ref, 'amount', v_amount, 'currency', left(p_currency, 3), 'paymentId', p.id),
          now())
  on conflict (provider, event_id) do nothing;
  if not found then return jsonb_build_object('result', 'duplicate'); end if;

  select * into s from public.charging_sessions where id = p.session_id for update;
  v_station := s.station_id;

  if p_type = 'other' then
    return jsonb_build_object('result', 'ignored');
  end if;

  if p_type in ('failed','expired') then
    if p.state <> 'pending' then return jsonb_build_object('result', 'ignored', 'state', p.state); end if;
    update public.payment_transactions set state = 'failed', settle_error = 'checkout ' || p_type where id = p.id;
    update public.charging_sessions set state = 'cancelled', stopped_at = now(),
           error = case when p_type = 'expired' then 'Payment window expired. Nothing was charged.' else 'Payment failed. Nothing was charged.' end
     where id = s.id and state = 'authorizing';
    perform ocpp_private.system_audit('payment.' || p_type, p.id::text, p_gateway);
    return jsonb_build_object('result', 'failed');
  end if;

  -- paid
  if p.state = 'failed' then
    insert into public.alerts (severity, charger_identity, station_id, message)
    values ('critical', s.charger_identity, v_station,
            format('Payment %s was paid after failure (gateway %s, PHP %s). Refund it manually.', p.id, p_gateway, v_amount));
    perform ocpp_private.system_audit('payment.paid_after_failure', p.id::text, p_gateway);
    return jsonb_build_object('result', 'paid_after_failure');
  end if;
  if p.state <> 'pending' then
    return jsonb_build_object('result', 'already_paid', 'state', p.state);
  end if;
  if upper(coalesce(p_currency, '')) <> 'PHP' or v_amount is null or v_amount <> p.hold_amount then
    update public.payment_transactions
       set review_note = left(format('Paid %s %s; expected PHP %s. Not started.', coalesce(upper(p_currency), '?'), coalesce(v_amount::text, '?'), p.hold_amount), 200)
     where id = p.id;
    insert into public.alerts (severity, charger_identity, station_id, message)
    values ('critical', s.charger_identity, v_station,
            format('Payment %s amount mismatch (%s %s, expected PHP %s); charging not started.', p.id, coalesce(upper(p_currency), '?'), coalesce(v_amount::text, '?'), p.hold_amount));
    perform ocpp_private.system_audit('payment.review', p.id::text, p_gateway);
    return jsonb_build_object('result', 'review');
  end if;

  update public.payment_transactions set state = 'authorized', settle_error = null where id = p.id;
  perform ocpp_private.system_audit('payment.paid', p.id::text, p_gateway);

  if s.state = 'authorizing' then
    update public.charging_sessions set state = 'starting', error = null where id = s.id;
    select * into k from public.connectors where id = s.connector_id;
    return jsonb_build_object('result', 'start', 'action', 'start', 'identity', s.charger_identity,
                              'ocppConnectorId', k.ocpp_connector_id, 'idTag', s.id_tag, 'sessionId', s.id);
  end if;

  -- Paid after the session was cancelled or failed: give it all back.
  update public.payment_transactions set settle_amount = 0, settle_requested_at = now() where id = p.id;
  return jsonb_build_object('result', 'refund');
end $$;

-- ---------------------------------------------------------------- Worker: sweep
-- Cancels sessions still waiting for payment after checkout expiry; fails pending payments
-- 30 minutes after expiry (so a late 'paid' webhook still finds them pending and is refunded).
create or replace function public.ocpp_worker_payment_sweep(p_token text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_cancelled integer; v_failed integer;
begin
  perform ocpp_private.assert_worker_token(p_token);
  update public.charging_sessions cs
     set state = 'cancelled', stopped_at = now(), error = 'Payment not completed in time. Nothing was charged.'
    from public.payment_transactions p
   where p.id = cs.payment_transaction_id and cs.state = 'authorizing'
     and p.state in ('pending','failed') and p.checkout_expires_at < now();
  get diagnostics v_cancelled = row_count;

  with f as (
    update public.payment_transactions p set state = 'failed', settle_error = 'checkout expired'
     where p.state = 'pending' and p.gateway is not null and p.checkout_expires_at < now() - interval '30 minutes'
    returning p.id)
  select count(*) into v_failed from f;
  if v_cancelled + v_failed > 0 then
    perform ocpp_private.system_audit('payment.sweep', 'payments', format('%s session(s) cancelled, %s payment(s) failed', v_cancelled, v_failed));
  end if;
  return jsonb_build_object('cancelled', v_cancelled, 'failed', v_failed);
end $$;

-- ---------------------------------------------------------------- Worker: settlements
-- Claims due settlements (exponential backoff: 1, 2, 4 … minutes, at most 6 h; at most 10
-- attempts). Claiming increments the attempt count, so an interrupted run is retried later.
-- Gateways must treat the payment id as the idempotency key.
create or replace function public.ocpp_worker_settlements_due(p_token text, p_limit integer default 20)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v jsonb;
begin
  perform ocpp_private.assert_worker_token(p_token);
  with due as (
    select p.id from public.payment_transactions p
     where p.state = 'authorized' and p.gateway is not null and p.settle_requested_at is not null
       and p.settle_attempts < 10
       and (p.settle_last_attempt_at is null
            or p.settle_last_attempt_at + interval '1 minute' * least(power(2, p.settle_attempts), 360) <= now())
     order by p.settle_requested_at
     limit greatest(1, least(coalesce(p_limit, 20), 50))
     for update skip locked),
  claimed as (
    update public.payment_transactions p
       set settle_attempts = p.settle_attempts + 1, settle_last_attempt_at = now()
      from due where p.id = due.id
    returning p.*)
  select coalesce(jsonb_agg(jsonb_build_object(
           'paymentId', c.id, 'gateway', c.gateway, 'providerRef', c.provider_ref, 'hold', c.hold_amount,
           'amount', c.settle_amount, 'supportsHold', coalesce(g.supports_hold, false), 'attempt', c.settle_attempts)), '[]'::jsonb)
    into v
    from claimed c left join ocpp_private.payment_gateways g on g.gateway = c.gateway;
  return v;
end $$;

-- Result of adapter.settle. ok: captured (settle > 0) or voided (settle 0); for gateways
-- without holds the unused prepayment (hold − settle) is queued as a refund. Not ok: the error
-- is kept and the job retries; a critical alert is raised at the 10th failure.
create or replace function public.ocpp_worker_payment_settled(p_token text, p_payment_id uuid, p_ok boolean, p_detail text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare p public.payment_transactions%rowtype; v_hold boolean; v_rest numeric; s public.charging_sessions%rowtype;
begin
  perform ocpp_private.assert_worker_token(p_token);
  select * into p from public.payment_transactions where id = p_payment_id for update;
  if not found or p.gateway is null then raise exception 'payment not found' using errcode = 'P0002'; end if;
  if p.state <> 'authorized' or p.settle_requested_at is null then
    return jsonb_build_object('ok', true, 'state', p.state, 'ignored', true);
  end if;

  if not coalesce(p_ok, false) then
    update public.payment_transactions set settle_error = left(coalesce(p_detail, 'settlement failed'), 200) where id = p.id;
    if p.settle_attempts >= 10 then
      select * into s from public.charging_sessions where id = p.session_id;
      insert into public.alerts (severity, charger_identity, station_id, message)
      values ('critical', s.charger_identity, s.station_id,
              format('Payment %s could not be settled after %s attempts (%s): %s', p.id, p.settle_attempts, p.gateway, left(coalesce(p_detail, 'unknown'), 120)));
      perform ocpp_private.system_audit('payment.settle_gave_up', p.id::text, left(p_detail, 200));
    end if;
    return jsonb_build_object('ok', true, 'state', 'authorized', 'retry', p.settle_attempts < 10);
  end if;

  select coalesce(g.supports_hold, false) into v_hold from ocpp_private.payment_gateways g where g.gateway = p.gateway;
  v_hold := coalesce(v_hold, false);
  if p.settle_amount > 0 then
    update public.payment_transactions set state = 'captured', captured_amount = p.settle_amount, settle_error = null where id = p.id;
  else
    update public.payment_transactions set state = 'voided', captured_amount = 0, settle_error = null where id = p.id;
  end if;
  v_rest := p.hold_amount - p.settle_amount;
  if not v_hold and v_rest > 0 then
    insert into public.refunds (payment_id, amount, state, reason, kind, idempotency_key)
    values (p.id, v_rest, 'requested', 'Unused prepayment', 'unused_prepayment', 'prepay:' || p.id::text)
    on conflict (idempotency_key) do nothing;
  end if;
  perform ocpp_private.system_audit(case when p.settle_amount > 0 then 'payment.captured' else 'payment.voided' end, p.id::text,
                                    format('PHP %s of %s%s', p.settle_amount, p.hold_amount,
                                           case when not v_hold and v_rest > 0 then format('; PHP %s unused prepayment queued for refund', v_rest) else '' end));
  return jsonb_build_object('ok', true, 'state', case when p.settle_amount > 0 then 'captured' else 'voided' end,
                            'unusedPrepayment', case when not v_hold then v_rest else 0 end);
end $$;

-- ---------------------------------------------------------------- refunds
create or replace function public.cf_admin_refund(p_token text, p_payment_id uuid, p_amount numeric, p_reason text, p_idempotency_key text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_role text := ocpp_private.require_staff(p_token, true);
  p   public.payment_transactions%rowtype;
  r   public.refunds%rowtype;
  v_amount numeric := round(p_amount, 2);
  v_key text;
  v_left numeric;
  v_state text;
begin
  if p_idempotency_key is null or p_idempotency_key !~ '^[A-Za-z0-9_-]{8,64}$' then
    raise exception 'idempotency key is required' using errcode = '22023';
  end if;
  v_key := 'admin:' || p_idempotency_key;
  select * into r from public.refunds where idempotency_key = v_key;
  if found then
    if r.payment_id <> p_payment_id then raise exception 'idempotency key already used for another payment' using errcode = '22023'; end if;
    select state::text into v_state from public.payment_transactions where id = r.payment_id;
    return jsonb_build_object('created', false, 'refundId', r.id, 'state', r.state, 'amount', r.amount, 'paymentState', v_state);
  end if;
  if p_reason is null or length(trim(p_reason)) < 3 or length(p_reason) > 200 then
    raise exception 'a reason (3–200 characters) is required' using errcode = '22023';
  end if;
  if v_amount is null or v_amount <= 0 then
    raise exception 'refund amount must be more than PHP 0' using errcode = '22023';
  end if;

  select * into p from public.payment_transactions where id = p_payment_id for update;
  if not found then raise exception 'payment not found' using errcode = 'P0002'; end if;
  if p.state not in ('captured','partially_refunded') then
    raise exception 'only captured payments can be refunded (this one is %)', p.state using errcode = '55000';
  end if;
  v_left := coalesce(p.captured_amount, 0) - ocpp_private.refunded_total(p.id, false);
  if v_amount > v_left then
    raise exception 'refund exceeds the refundable amount (PHP %)', greatest(v_left, 0) using errcode = '22023';
  end if;

  insert into public.refunds (payment_id, amount, state, reason, kind, idempotency_key, requested_by, provider_ref)
  values (p.id, v_amount, case when p.provider = 'demo' then 'succeeded' else 'requested' end, left(trim(p_reason), 200),
          'refund', v_key, auth.uid(), case when p.provider = 'demo' then 'DEMO-REFUND' end)
  returning * into r;
  v_state := case when p.provider = 'demo' then ocpp_private.apply_refund_state(p.id) else p.state::text end;
  perform ocpp_private.audit('payment.refund', p.id::text,
                             format('PHP %s (%s): %s', v_amount, case when p.provider = 'demo' then 'DEMO, immediate' else 'queued' end, left(trim(p_reason), 150)));
  return jsonb_build_object('created', true, 'refundId', r.id, 'state', r.state, 'amount', r.amount, 'paymentState', v_state,
                            'isDemo', p.is_demo);
end $$;

create or replace function public.ocpp_worker_refunds_due(p_token text, p_limit integer default 20)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v jsonb;
begin
  perform ocpp_private.assert_worker_token(p_token);
  with due as (
    select r.id from public.refunds r join public.payment_transactions p on p.id = r.payment_id
     where r.state in ('requested','processing') and p.gateway is not null and r.attempts < 10
       and (r.last_attempt_at is null or r.last_attempt_at + interval '1 minute' * least(power(2, r.attempts), 360) <= now())
     order by r.created_at
     limit greatest(1, least(coalesce(p_limit, 20), 50))
     for update of r skip locked),
  claimed as (
    update public.refunds r set state = 'processing', attempts = r.attempts + 1, last_attempt_at = now(), updated_at = now()
      from due where r.id = due.id
    returning r.*)
  select coalesce(jsonb_agg(jsonb_build_object(
           'refundId', c.id, 'paymentId', c.payment_id, 'gateway', p.gateway, 'providerRef', p.provider_ref,
           'amount', c.amount, 'kind', c.kind, 'idempotencyKey', c.idempotency_key, 'attempt', c.attempts)), '[]'::jsonb)
    into v
    from claimed c join public.payment_transactions p on p.id = c.payment_id;
  return v;
end $$;

create or replace function public.ocpp_worker_refund_result(p_token text, p_refund_id uuid, p_ok boolean, p_provider_ref text, p_error text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare r public.refunds%rowtype; v_state text; s public.charging_sessions%rowtype;
begin
  perform ocpp_private.assert_worker_token(p_token);
  select * into r from public.refunds where id = p_refund_id for update;
  if not found then raise exception 'refund not found' using errcode = 'P0002'; end if;
  if r.state not in ('requested','processing') then return jsonb_build_object('ok', true, 'state', r.state, 'ignored', true); end if;

  if coalesce(p_ok, false) then
    update public.refunds set state = 'succeeded', provider_ref = left(p_provider_ref, 128), error = null, updated_at = now() where id = r.id;
    v_state := case when r.kind = 'refund' then ocpp_private.apply_refund_state(r.payment_id) end;
    perform ocpp_private.system_audit('refund.succeeded', r.id::text, format('PHP %s (%s) for payment %s', r.amount, r.kind, r.payment_id));
    return jsonb_build_object('ok', true, 'state', 'succeeded', 'paymentState', v_state);
  end if;

  if r.attempts >= 10 then
    update public.refunds set state = 'failed', error = left(coalesce(p_error, 'refund failed'), 200), updated_at = now() where id = r.id;
    select cs.* into s from public.charging_sessions cs join public.payment_transactions p on p.session_id = cs.id where p.id = r.payment_id;
    insert into public.alerts (severity, charger_identity, station_id, message)
    values ('critical', s.charger_identity, s.station_id,
            format('Refund %s (PHP %s, %s) failed after %s attempts: %s', r.id, r.amount, r.kind, r.attempts, left(coalesce(p_error, 'unknown'), 120)));
    perform ocpp_private.system_audit('refund.failed', r.id::text, left(p_error, 200));
    return jsonb_build_object('ok', true, 'state', 'failed');
  end if;
  update public.refunds set error = left(coalesce(p_error, 'refund failed'), 200), updated_at = now() where id = r.id;
  return jsonb_build_object('ok', true, 'state', 'processing', 'retry', true);
end $$;

-- ---------------------------------------------------------------- reconciliation (extends 0009)
-- Sessions whose settlement was queued less than 1 hour ago are not flagged: the job settles them.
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

-- Payments for admins, with refunds; provider references and checkout URLs stay out of the console.
create or replace function public.cf_control_payments(p_token text, p_limit integer default 200)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, true);
begin
  return coalesce((select jsonb_agg(to_jsonb(x) - 'provider_ref' - 'checkout_url' || jsonb_build_object(
             'refunds', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'amount', r.amount, 'state', r.state, 'kind', r.kind,
                                    'reason', r.reason, 'error', r.error, 'createdAt', r.created_at) order by r.created_at)
                                  from public.refunds r where r.payment_id = x.id), '[]'::jsonb),
             'refundable', case when x.state in ('captured','partially_refunded')
                                then greatest(coalesce(x.captured_amount, 0) - ocpp_private.refunded_total(x.id, false), 0) else 0 end)
             order by x.created_at desc)
    from (select * from public.payment_transactions order by created_at desc limit greatest(1, least(coalesce(p_limit, 200), 200))) x), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------- public: enabled methods
-- Enabled payment methods with their gateway and mode. No credentials live in the database.
create or replace function public.cf_payment_methods()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('method', m.method, 'gateway', g.gateway, 'mode', g.mode, 'supportsHold', g.supports_hold)
                            order by m.method, g.mode desc, g.gateway), '[]'::jsonb)
    from ocpp_private.payment_gateways g cross join lateral unnest(g.methods) as m(method)
   where g.enabled;
$$;

-- ---------------------------------------------------------------- grants
revoke all on function public.cf_payment_methods() from public;
grant execute on function public.cf_payment_methods() to anon, authenticated, service_role;
revoke all on function public.cf_admin_refund(text, uuid, numeric, text, text) from public, anon, authenticated;
grant execute on function public.cf_admin_refund(text, uuid, numeric, text, text) to authenticated;
do $$
declare f text;
begin
  foreach f in array array[
    'public.ocpp_worker_payment_attach(text, uuid, text, text, text)',
    'public.ocpp_worker_payment_event(text, text, text, text, text, numeric, text)',
    'public.ocpp_worker_payment_sweep(text)',
    'public.ocpp_worker_settlements_due(text, integer)',
    'public.ocpp_worker_payment_settled(text, uuid, boolean, text)',
    'public.ocpp_worker_refunds_due(text, integer)',
    'public.ocpp_worker_refund_result(text, uuid, boolean, text, text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to anon, service_role', f);
  end loop;
end $$;
-- cf_control_reconciliation and cf_control_payments keep the grants from 0009 (create or replace).

-- 0015: connector reservations (OCPP 1.6 ReserveNow / CancelReservation) for the Cloudflare backend.
--
-- Flow:
--   cf_reservation_create   one open reservation per driver and per connector; the connector
--                           must be Available on a connected charger. No fee (default): state
--                           'requested', the Worker's charger DO sends ReserveNow. A fee is paid
--                           only through the payment backbone (0012): DEMO hold on test chargers
--                           (or allow_demo_on_live), or a gateway checkout ('authorizing' until the
--                           signed 'paid' webhook, which answers action 'reserve').
--   DO reply                ocpp_worker_reservation_event: Accepted → 'active' (connector shown
--                           Reserved); anything else or no answer → 'failed', fee released.
--   holder starts charging  cf_session_create gives the holder's session the reservation's idTag
--                           (the charger only accepts that idTag on a reserved connector); other
--                           accounts are refused. The session reaching 'charging' marks it 'used'.
--   cancel                  cf_reservation_cancel → the DO sends CancelReservation; only the
--                           charger's answer ends it ('cancelled'); no answer keeps it active.
--   expiry                  the DO alarm reports 'expired' at expires_at; the payment job's
--                           ocpp_worker_reservation_sweep catches anything the alarm missed.
--
-- Fee rule (shown to the driver before paying): nothing is charged unless the charger confirmed
-- the reservation. Once confirmed, the fee is kept whether the reservation is used, expires or is
-- cancelled. Fee and length are settings: ocpp_private.billing_settings.reservation_fee_php
-- (default 0, at most PHP 200) and reservation_minutes (default 15, 5-30).

alter table ocpp_private.billing_settings
  add column if not exists reservation_fee_php numeric(10,2) not null default 0 check (reservation_fee_php between 0 and 200),
  add column if not exists reservation_minutes integer not null default 15 check (reservation_minutes between 5 and 30);

create sequence if not exists ocpp_private.reservation_id_seq as integer start with 1001 minvalue 1001;
revoke all on sequence ocpp_private.reservation_id_seq from public, anon, authenticated;

create table if not exists public.reservations (
  id                    uuid primary key default gen_random_uuid(),
  user_id               uuid not null references public.profiles(id) on delete restrict,
  station_id            text not null references public.stations(id),
  connector_id          text not null references public.connectors(id),
  charger_identity      text not null,
  ocpp_reservation_id   integer not null unique default nextval('ocpp_private.reservation_id_seq'),
  id_tag                text not null unique check (id_tag ~ '^AR[0-9A-F]{12}$'),
  state                 text not null check (state in ('authorizing','requested','active','used','cancelled','expired','failed')),
  minutes               integer not null check (minutes between 5 and 30),
  fee_php               numeric(10,2) not null default 0 check (fee_php between 0 and 200),
  payment_transaction_id uuid references public.payment_transactions(id),
  idempotency_key       text not null unique,
  expires_at            timestamptz,
  cancel_requested_at   timestamptz,
  error                 text check (length(error) <= 200),
  is_test               boolean not null default false,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  ended_at              timestamptz,
  constraint reservations_fee_paid check (fee_php = 0 or payment_transaction_id is not null)
);
create unique index if not exists reservations_open_connector_uidx on public.reservations(connector_id) where state in ('authorizing','requested','active');
create unique index if not exists reservations_open_user_uidx on public.reservations(user_id) where state in ('authorizing','requested','active');
create index if not exists reservations_user_idx on public.reservations(user_id, created_at desc);
create index if not exists reservations_due_idx on public.reservations(expires_at) where state in ('requested','active');
alter table public.reservations enable row level security;
revoke all on public.reservations from public, anon, authenticated;
grant select on public.reservations to authenticated;
drop policy if exists reservations_own_read on public.reservations;
create policy reservations_own_read on public.reservations for select to authenticated using (user_id = auth.uid());

alter table public.payment_transactions add column if not exists reservation_id uuid references public.reservations(id);
alter table public.charging_sessions add column if not exists reservation_id uuid references public.reservations(id);

-- ---------------------------------------------------------------- helpers (private)
-- Ends an open reservation and settles its fee by the fee rule. Returns false if it was not open.
create or replace function ocpp_private.reservation_end(p_id uuid, p_state text, p_error text default null)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare
  r   public.reservations%rowtype;
  p   public.payment_transactions%rowtype;
  v_keep boolean;
begin
  if p_state not in ('used','cancelled','expired','failed') then
    raise exception 'invalid reservation end state' using errcode = '22023';
  end if;
  select x.* into r from public.reservations x where x.id = p_id for update;
  if not found or r.state not in ('authorizing','requested','active') then return false; end if;
  v_keep := r.state = 'active' and p_state in ('used','cancelled','expired');

  update public.reservations
     set state = p_state, ended_at = now(), updated_at = now(), cancel_requested_at = null,
         error = case when p_state in ('failed','cancelled') then left(p_error, 200) else null end
   where id = r.id;

  if r.payment_transaction_id is not null then
    select x.* into p from public.payment_transactions x where x.id = r.payment_transaction_id for update;
    if p.state = 'authorized' then
      if p.provider = 'demo' then
        if v_keep then
          update public.payment_transactions set state = 'captured', captured_amount = r.fee_php where id = p.id;
        else
          update public.payment_transactions set state = 'voided', captured_amount = 0 where id = p.id;
        end if;
      elsif p.gateway is not null then
        -- The payment job settles it: capture the fee, or release / refund all of it.
        update public.payment_transactions
           set settle_amount = case when v_keep then r.fee_php else 0 end, settle_requested_at = now()
         where id = p.id;
      end if;
    end if;
    -- A pending checkout is left to the payment sweep; a late 'paid' is then refunded in full.
  end if;

  -- The charger confirmed the end (cancel accepted, expiry or start): it no longer holds the connector.
  if r.state = 'active' and p_state in ('cancelled','expired') then
    update public.connectors k set status = 'Available', status_updated_at = now()
     where k.id = r.connector_id and k.status = 'Reserved';
  end if;
  perform ocpp_private.system_audit('reservation.' || p_state, r.id::text,
    format('%s reservation %s%s', r.charger_identity, r.ocpp_reservation_id,
           case when r.fee_php > 0 then format(', fee PHP %s %s', r.fee_php, case when v_keep then 'kept' else 'released' end) else '' end));
  return true;
end $$;
revoke all on function ocpp_private.reservation_end(uuid, text, text) from public, anon, authenticated;

create or replace function ocpp_private.reservation_json(r public.reservations)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', r.id, 'state', r.state, 'stationId', r.station_id, 'connectorId', r.connector_id,
    'stationName', (select s.name from public.stations s where s.id = r.station_id),
    'ocppConnectorId', (select k.ocpp_connector_id from public.connectors k where k.id = r.connector_id),
    'minutes', r.minutes, 'feePhp', r.fee_php, 'expiresAt', r.expires_at,
    'cancelRequested', r.cancel_requested_at is not null, 'error', r.error, 'isTest', r.is_test,
    'createdAt', r.created_at, 'endedAt', r.ended_at,
    'payment', (select jsonb_build_object('id', p.id, 'provider', p.provider, 'state', p.state, 'isDemo', p.is_demo,
                                          'holdAmount', p.hold_amount, 'capturedAmount', p.captured_amount)
                  from public.payment_transactions p where p.id = r.payment_transaction_id))
$$;
revoke all on function ocpp_private.reservation_json(public.reservations) from public, anon, authenticated;

-- A session reaching 'charging' on its holder's reservation uses the reservation.
create or replace function ocpp_private.on_session_reservation()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.reservation_id is not null and new.state = 'charging' and old.state is distinct from 'charging' then
    perform ocpp_private.reservation_end(new.reservation_id, 'used');
  end if;
  return new;
end $$;
revoke all on function ocpp_private.on_session_reservation() from public, anon, authenticated;
drop trigger if exists sessions_reservation_used on public.charging_sessions;
create trigger sessions_reservation_used after update of state on public.charging_sessions
  for each row execute function ocpp_private.on_session_reservation();

-- ---------------------------------------------------------------- customer
create or replace function public.cf_reservation_create(p_token text, p_connector_id text, p_provider text, p_idempotency_key text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid   uuid := auth.uid();
  v_role  text;
  v_key   text;
  k       public.connectors%rowtype;
  ch      public.chargers%rowtype;
  st      public.stations%rowtype;
  r       public.reservations%rowtype;
  gw      ocpp_private.payment_gateways%rowtype;
  v_test  boolean := false;
  v_demo_live boolean := false;
  v_fee   numeric := 0;
  v_min   integer := 15;
  v_id    uuid := gen_random_uuid();
  v_pay   uuid;
  v_tag   text := 'AR' || upper(left(replace(gen_random_uuid()::text, '-', ''), 12));
  v_state text;
  v_checkout_exp timestamptz;
begin
  perform ocpp_private.assert_worker_token(p_token);
  if v_uid is null then raise exception 'sign in to reserve a connector' using errcode = '28000'; end if;
  select p.role::text into v_role from public.profiles p where p.id = v_uid;
  if v_role is null or v_role not in ('driver', 'owner', 'super_admin') then
    raise exception 'this account cannot reserve connectors' using errcode = '42501';
  end if;
  if p_idempotency_key is null or p_idempotency_key !~ '^[A-Za-z0-9_-]{8,64}$' then
    raise exception 'idempotency key is required' using errcode = '22023';
  end if;
  v_key := 'r:' || v_uid::text || ':' || p_idempotency_key;
  select x.* into r from public.reservations x where x.idempotency_key = v_key;
  if found then
    return ocpp_private.reservation_json(r) || jsonb_build_object('created', false,
      'checkoutUrl', (select p.checkout_url from public.payment_transactions p
                       where p.id = r.payment_transaction_id and p.state = 'pending' and p.checkout_expires_at > now()));
  end if;

  if exists (select 1 from public.reservations x where x.user_id = v_uid and x.state in ('authorizing','requested','active')) then
    raise exception 'you already have a reservation' using errcode = '55000';
  end if;
  if (select count(*) from public.reservations x where x.user_id = v_uid and x.created_at > now() - interval '10 minutes') >= 3 then
    raise exception 'too many reservations; wait a few minutes' using errcode = '54000';
  end if;

  select x.* into k from public.connectors x where x.id = p_connector_id;
  if not found then raise exception 'connector not found' using errcode = 'P0002'; end if;
  select c.* into ch from public.chargers c where c.id = k.charger_id for update;
  select t.* into st from public.stations t where t.id = k.station_id;
  v_test := ch.ocpp_identity ~ '^CF-TEST-[A-Za-z0-9-]{1,32}$'
            and st.listing_status = 'draft'
            and exists (select 1 from ocpp_private.test_settings t where t.singleton and t.test_user_id = v_uid);
  if st.listing_status <> 'approved' and not v_test then
    raise exception 'station is not approved for charging yet' using errcode = '55000';
  end if;
  if ch.is_simulated then raise exception 'simulated chargers are not served by this backend' using errcode = '55000'; end if;
  if not ch.commissioned and not v_test then raise exception 'charger has not been commissioned' using errcode = '55000'; end if;
  if not ch.connected then raise exception 'charger is offline' using errcode = '55000'; end if;
  if k.status <> 'Available' then raise exception 'connector is %', lower(k.status) using errcode = '55000'; end if;
  if exists (select 1 from public.charging_sessions cs
              where cs.connector_id = k.id and cs.state in ('created','authorizing','authorized','starting','charging','stopping')) then
    raise exception 'connector already has an active session' using errcode = '55000';
  end if;
  if exists (select 1 from public.reservations x where x.connector_id = k.id and x.state in ('authorizing','requested','active')) then
    raise exception 'connector is reserved' using errcode = '55000';
  end if;

  select coalesce(b.allow_demo_on_live, false), coalesce(b.reservation_fee_php, 0), coalesce(b.reservation_minutes, 15)
    into v_demo_live, v_fee, v_min from ocpp_private.billing_settings b where b.singleton;
  v_demo_live := coalesce(v_demo_live, false);
  v_fee := coalesce(v_fee, 0);
  v_min := coalesce(v_min, 15);

  if v_fee = 0 then
    v_state := 'requested';
  elsif p_provider = 'demo' then
    if not v_test and not v_demo_live then
      raise exception 'demo payments cannot be used on a live charger; a real payment provider is required' using errcode = '55000';
    end if;
    v_pay := gen_random_uuid();
    insert into public.payment_transactions (id, user_id, provider, state, hold_amount, idempotency_key, provider_ref, is_demo)
    values (v_pay, v_uid, 'demo', 'authorized', v_fee, v_key, case when v_test then 'DEMO-CF-TEST' else 'DEMO' end, true);
    v_state := 'requested';
  elsif p_provider in ('gcash', 'maya', 'card', 'qrph') then
    select g.* into gw from ocpp_private.payment_gateways g
     where g.enabled and p_provider = any (g.methods)
       and case when v_test then g.mode = 'sandbox' else (g.mode = 'live' or v_demo_live) end
     order by (g.mode = 'live') desc, g.gateway limit 1;
    if not found then raise exception 'this payment method is not available' using errcode = '22023'; end if;
    v_pay := gen_random_uuid();
    v_checkout_exp := now() + interval '15 minutes';
    insert into public.payment_transactions (id, user_id, provider, state, hold_amount, idempotency_key, is_demo, gateway, checkout_expires_at)
    values (v_pay, v_uid, p_provider, 'pending', v_fee, v_key, gw.mode = 'sandbox', gw.gateway, v_checkout_exp);
    v_state := 'authorizing';
  else
    raise exception 'choose how to pay the PHP % reservation fee', v_fee using errcode = '22023';
  end if;

  insert into public.reservations (id, user_id, station_id, connector_id, charger_identity, id_tag, state, minutes, fee_php,
                                   payment_transaction_id, idempotency_key, expires_at, is_test)
  values (v_id, v_uid, st.id, k.id, ch.ocpp_identity, v_tag, v_state, v_min, v_fee, v_pay, v_key,
          case when v_state = 'requested' then now() + make_interval(mins => v_min) end, v_test)
  returning * into r;
  if v_pay is not null then
    update public.payment_transactions set reservation_id = v_id where id = v_pay;
  end if;
  insert into public.audit_logs (actor_id, actor_role, action, target, detail)
  values (v_uid::text, v_role, 'reservation.create', v_id::text,
          format('%s#%s for %s min, fee PHP %s%s', ch.ocpp_identity, k.ocpp_connector_id, v_min, v_fee,
                 case when v_pay is not null then ' (' || p_provider || ')' else '' end));

  return ocpp_private.reservation_json(r) || jsonb_build_object(
    'created', true, 'idTag', r.id_tag, 'chargerIdentity', r.charger_identity, 'ocppReservationId', r.ocpp_reservation_id,
    'paymentId', v_pay, 'gateway', gw.gateway, 'method', case when v_state = 'authorizing' then p_provider end,
    'amount', case when v_state = 'authorizing' then v_fee end, 'currency', 'PHP', 'checkoutExpiresAt', v_checkout_exp,
    'gatewayIsDemo', gw.mode = 'sandbox');
end $$;
revoke all on function public.cf_reservation_create(text, text, text, text) from public, anon, authenticated;
grant execute on function public.cf_reservation_create(text, text, text, text) to authenticated, service_role;

-- The caller's reservations (newest first). The idTag stays server-side.
create or replace function public.cf_reservations(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  perform ocpp_private.assert_worker_token(p_token);
  if v_uid is null then raise exception 'sign in' using errcode = '28000'; end if;
  return coalesce((select jsonb_agg(ocpp_private.reservation_json(r) order by r.created_at desc)
                     from (select * from public.reservations x where x.user_id = v_uid order by x.created_at desc limit 20) r), '[]'::jsonb);
end $$;
revoke all on function public.cf_reservations(text) from public, anon, authenticated;
grant execute on function public.cf_reservations(text) to authenticated, service_role;

-- Cancel: waiting for payment → cancelled at once; otherwise the charger must answer.
create or replace function public.cf_reservation_cancel(p_token text, p_reservation_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); r public.reservations%rowtype; k public.connectors%rowtype;
begin
  perform ocpp_private.assert_worker_token(p_token);
  if v_uid is null then raise exception 'sign in' using errcode = '28000'; end if;
  select x.* into r from public.reservations x where x.id = p_reservation_id and x.user_id = v_uid for update;
  if not found then raise exception 'reservation not found' using errcode = 'P0002'; end if;
  if r.state = 'authorizing' then
    perform ocpp_private.reservation_end(r.id, 'cancelled', 'Cancelled before payment. Nothing was charged.');
    select x.* into r from public.reservations x where x.id = r.id;
    return ocpp_private.reservation_json(r) || jsonb_build_object('action', 'none');
  end if;
  if r.state not in ('requested','active') then
    raise exception 'reservation is already over' using errcode = '55000';
  end if;
  update public.reservations set cancel_requested_at = now(), updated_at = now() where id = r.id returning * into r;
  select x.* into k from public.connectors x where x.id = r.connector_id;
  insert into public.audit_logs (actor_id, actor_role, action, target, detail)
  values (v_uid::text, (select p.role::text from public.profiles p where p.id = v_uid), 'reservation.cancel_requested', r.id::text,
          format('%s reservation %s', r.charger_identity, r.ocpp_reservation_id));
  return ocpp_private.reservation_json(r) || jsonb_build_object('action', 'cancel', 'chargerIdentity', r.charger_identity,
                                                               'ocppReservationId', r.ocpp_reservation_id);
end $$;
revoke all on function public.cf_reservation_cancel(text, uuid) from public, anon, authenticated;
grant execute on function public.cf_reservation_cancel(text, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------- Worker
-- What the charger answered (or that it did not). Kinds: accepted, rejected, cancelled,
-- cancel_failed, expired. Only the charger that holds the reservation can report on it.
create or replace function public.ocpp_worker_reservation_event(p_token text, p_identity text, p_reservation_id uuid, p_kind text, p_detail text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare r public.reservations%rowtype; v_ok boolean := false;
begin
  perform ocpp_private.assert_worker_token(p_token);
  select x.* into r from public.reservations x where x.id = p_reservation_id and x.charger_identity = p_identity for update;
  if not found then raise exception 'reservation not found' using errcode = 'P0002'; end if;
  case p_kind
  when 'accepted' then
    if r.state = 'requested' then
      update public.reservations set state = 'active', error = null, updated_at = now() where id = r.id;
      update public.connectors set status = 'Reserved', status_updated_at = now() where id = r.connector_id and status = 'Available';
      perform ocpp_private.system_audit('reservation.active', r.id::text, format('%s reservation %s', r.charger_identity, r.ocpp_reservation_id));
      v_ok := true;
    end if;
  when 'rejected' then
    if r.state = 'requested' then
      v_ok := ocpp_private.reservation_end(r.id, 'failed', left(coalesce(p_detail, 'The charger did not accept the reservation.'), 200));
    end if;
  when 'cancelled' then
    v_ok := ocpp_private.reservation_end(r.id, 'cancelled', 'Cancelled by you.');
  when 'cancel_failed' then
    if r.state in ('requested','active') then
      update public.reservations set cancel_requested_at = null, error = left(coalesce(p_detail, 'The charger did not confirm the cancellation.'), 200), updated_at = now()
       where id = r.id;
      v_ok := true;
    end if;
  when 'expired' then
    if r.state in ('requested','active') and r.expires_at <= now() + interval '5 seconds' then
      v_ok := ocpp_private.reservation_end(r.id, case when r.state = 'active' then 'expired' else 'failed' end,
                                           case when r.state = 'requested' then 'The charger never confirmed the reservation.' end);
    end if;
  else
    raise exception 'unknown kind' using errcode = '22023';
  end case;
  select x.* into r from public.reservations x where x.id = r.id;
  return jsonb_build_object('ok', true, 'changed', v_ok, 'state', r.state);
end $$;
revoke all on function public.ocpp_worker_reservation_event(text, text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.ocpp_worker_reservation_event(text, text, uuid, text, text) to anon, service_role;

-- Backstop for the DO alarm (run by the payment job): ends overdue reservations, and
-- reservations whose checkout expired.
create or replace function public.ocpp_worker_reservation_sweep(p_token text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare r record; v_expired integer := 0; v_cancelled integer := 0;
begin
  perform ocpp_private.assert_worker_token(p_token);
  for r in select x.id, x.state from public.reservations x
            where x.state in ('requested','active') and x.expires_at < now() - interval '1 minute'
            order by x.expires_at limit 200 loop
    if ocpp_private.reservation_end(r.id, case when r.state = 'active' then 'expired' else 'failed' end,
                                    case when r.state = 'requested' then 'The charger never confirmed the reservation.' end) then
      v_expired := v_expired + 1;
    end if;
  end loop;
  for r in select x.id from public.reservations x join public.payment_transactions p on p.id = x.payment_transaction_id
            where x.state = 'authorizing' and p.checkout_expires_at < now() limit 200 loop
    if ocpp_private.reservation_end(r.id, 'cancelled', 'Payment not completed in time. Nothing was charged.') then
      v_cancelled := v_cancelled + 1;
    end if;
  end loop;
  return jsonb_build_object('expired', v_expired, 'cancelled', v_cancelled);
end $$;
revoke all on function public.ocpp_worker_reservation_sweep(text) from public, anon, authenticated;
grant execute on function public.ocpp_worker_reservation_sweep(text) to anon, service_role;

-- Copied from 0012; changed: an open reservation holds the connector for its holder (0015).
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
  rv       public.reservations%rowtype;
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
revoke all on function public.cf_session_create(text, text, numeric, text, text) from public, anon, authenticated;
grant execute on function public.cf_session_create(text, text, numeric, text, text) to authenticated;

-- Copied from 0012; changed: a failed reservation checkout cancels the reservation.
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
    if p.reservation_id is not null then
      perform ocpp_private.reservation_end(p.reservation_id, 'cancelled', 'Payment could not be started. Nothing was charged.');
    end if;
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

-- Copied from 0012; changed: reservation fee payments ('reserve' action, cancel on failure).
create or replace function public.ocpp_worker_payment_event(p_token text, p_gateway text, p_event_id text, p_type text,
                                                            p_provider_ref text, p_amount numeric, p_currency text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  p   public.payment_transactions%rowtype;
  s   public.charging_sessions%rowtype;
  k   public.connectors%rowtype;
  v_station text;
  v_amount  numeric := round(p_amount, 2);
  rv        public.reservations%rowtype;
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
  if p.reservation_id is not null then
    select * into rv from public.reservations where id = p.reservation_id for update;
    v_station := rv.station_id;
    s.charger_identity := rv.charger_identity;
  end if;

  if p_type = 'other' then
    return jsonb_build_object('result', 'ignored');
  end if;

  if p_type in ('failed','expired') then
    if p.state <> 'pending' then return jsonb_build_object('result', 'ignored', 'state', p.state); end if;
    update public.payment_transactions set state = 'failed', settle_error = 'checkout ' || p_type where id = p.id;
    update public.charging_sessions set state = 'cancelled', stopped_at = now(),
           error = case when p_type = 'expired' then 'Payment window expired. Nothing was charged.' else 'Payment failed. Nothing was charged.' end
     where id = s.id and state = 'authorizing';
    if rv.id is not null then
      perform ocpp_private.reservation_end(rv.id, 'cancelled',
        case when p_type = 'expired' then 'Payment window expired. Nothing was charged.' else 'Payment failed. Nothing was charged.' end);
    end if;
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

  if rv.id is not null and rv.state = 'authorizing' then
    select * into k from public.connectors where id = rv.connector_id;
    update public.reservations set state = 'requested', expires_at = now() + make_interval(mins => rv.minutes), error = null, updated_at = now()
     where id = rv.id returning * into rv;
    return jsonb_build_object('result', 'reserve', 'action', 'reserve', 'identity', rv.charger_identity,
                              'ocppConnectorId', k.ocpp_connector_id, 'idTag', rv.id_tag, 'reservationId', rv.id,
                              'ocppReservationId', rv.ocpp_reservation_id, 'expiresAt', rv.expires_at);
  end if;
  if rv.id is null and s.state = 'authorizing' then
    update public.charging_sessions set state = 'starting', error = null where id = s.id;
    select * into k from public.connectors where id = s.connector_id;
    return jsonb_build_object('result', 'start', 'action', 'start', 'identity', s.charger_identity,
                              'ocppConnectorId', k.ocpp_connector_id, 'idTag', s.id_tag, 'sessionId', s.id);
  end if;

  -- Paid after the session was cancelled or failed: give it all back.
  update public.payment_transactions set settle_amount = 0, settle_requested_at = now() where id = p.id;
  return jsonb_build_object('result', 'refund');
end $$;

-- Copied from 0006; changed: the reservation terms the app shows before a driver reserves.
create or replace function public.cf_public_config()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'allowDemoOnLive', coalesce((select b.allow_demo_on_live from ocpp_private.billing_settings b where b.singleton), false),
    'reservationFeePhp', coalesce((select b.reservation_fee_php from ocpp_private.billing_settings b where b.singleton), 0),
    'reservationMinutes', coalesce((select b.reservation_minutes from ocpp_private.billing_settings b where b.singleton), 15)
  );
$$;
revoke all on function public.cf_public_config() from public;
grant execute on function public.cf_public_config() to anon, authenticated, service_role;

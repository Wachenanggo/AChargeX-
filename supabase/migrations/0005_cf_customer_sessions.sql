-- 0005: customer charging sessions on the Cloudflare backend.
--
-- The Worker forwards the customer's own Supabase access token (Authorization)
-- plus the Worker token (p_token). PostgREST verifies the JWT, so auth.uid() is
-- the real signed-in user: the Worker is never trusted for the user's identity,
-- and the Worker token stops users from calling these directly (which would
-- create sessions with no RemoteStart behind them).
--
-- Money: numeric with 2 decimal places (exact decimal arithmetic in Postgres,
-- never floating point). Holds and captures are rounded to centavos here.
--
-- Eligibility mirrors packages/shared canStartCharging + the Node CSMS:
-- role may start sessions, station approved, charger commissioned, connected,
-- not simulated, connector Available/Preparing, not busy, tariff present,
-- payment provider usable for this charger. One exception for testing: the
-- account in ocpp_private.test_settings may use CF-TEST-* chargers at a draft
-- station with the demo provider (0004).
--
-- Only the demo payment provider exists. It is refused on live chargers unless
-- ocpp_private.billing_settings.allow_demo_on_live is true (owner pilot only).
-- Real providers (GCash, Maya, card, QR Ph) need adapters + credentials.

create table if not exists ocpp_private.billing_settings (
  singleton           boolean primary key default true check (singleton),
  allow_demo_on_live  boolean not null default false,
  max_starts_per_min  integer not null default 5 check (max_starts_per_min between 1 and 60)
);
revoke all on ocpp_private.billing_settings from public, anon, authenticated;
alter table ocpp_private.billing_settings enable row level security;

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
    return jsonb_build_object('created', false, 'sessionId', s.id, 'state', s.state, 'idTag', s.id_tag,
                              'chargerIdentity', s.charger_identity);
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

  if p_provider is distinct from 'demo' then
    raise exception 'this payment method is not available' using errcode = '22023';
  end if;
  if not v_test and not v_demo_live then
    raise exception 'demo payments cannot be used on a live charger; a real payment provider is required' using errcode = '55000';
  end if;

  insert into public.payment_transactions (id, user_id, provider, state, hold_amount, idempotency_key, provider_ref, is_demo)
  values (v_pay, v_uid, 'demo', 'authorized', v_limit, v_key, case when v_test then 'DEMO-CF-TEST' else 'DEMO' end, true);

  insert into public.charging_sessions (id, user_id, station_id, connector_id, charger_identity, state, limit_php,
                                        price_per_kwh, payment_transaction_id, id_tag, is_simulated)
  values (v_sess, v_uid, st.id, k.id, ch.ocpp_identity, 'starting', v_limit, v_price, v_pay, v_tag, false);

  update public.payment_transactions set session_id = v_sess where id = v_pay;

  insert into public.audit_logs (actor_id, actor_role, action, target, detail)
  values (v_uid::text, v_role, 'session.start', v_sess::text,
          format('%s#%s limit PHP %s via Cloudflare', ch.ocpp_identity, k.ocpp_connector_id, v_limit));

  return jsonb_build_object('created', true, 'sessionId', v_sess, 'state', 'starting', 'idTag', v_tag,
                            'chargerIdentity', ch.ocpp_identity, 'ocppConnectorId', k.ocpp_connector_id);
end
$$;
revoke all on function public.cf_session_create(text, text, numeric, text, text) from public, anon, authenticated;
grant execute on function public.cf_session_create(text, text, numeric, text, text) to authenticated;

-- Customer (own session) or staff with remote-command rights.
--   starting  -> cancelled, hold voided           => {action:'cancelled'}
--   charging  -> stopping, Worker sends RemoteStop => {action:'stop', transactionId, chargerIdentity}
--   stopping  -> unchanged, RemoteStop may be resent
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

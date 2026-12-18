-- 0004: DEMO test charges for the Cloudflare OCPP Worker's browser simulator (/sim).
--
-- Real sessions are still created by the web API. This adds a narrow, test-only
-- way to create one so a CF-TEST-* charger can run a full charge end to end:
--   * only for chargers whose identity is CF-TEST-*, not simulated, at a station
--     whose listing_status is 'draft' (never listed to drivers);
--   * the session belongs to the one account in ocpp_private.test_settings
--     (set by the maintainer; empty means the feature is off);
--   * payment is provider 'demo', is_demo = true: no money moves;
--   * gated by the same Worker token as 0002/0003; anon cannot read anything.
-- The session is then started by the charger (RemoteStart → StartTransaction)
-- and settled by the unchanged 0003 paths (meter, limit stop, demo capture).
-- Existing tables, policies and RLS are unchanged.

create table if not exists ocpp_private.test_settings (
  singleton    boolean primary key default true check (singleton),
  test_user_id uuid not null references public.profiles (id) on delete cascade,
  price_per_kwh numeric not null default 20 check (price_per_kwh > 0 and price_per_kwh <= 100)
);
revoke all on ocpp_private.test_settings from public, anon, authenticated;
alter table ocpp_private.test_settings enable row level security;

create or replace function public.ocpp_worker_test_session(p_token text, p_identity text, p_limit_php numeric)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  ch      public.chargers%rowtype;
  cfg     ocpp_private.test_settings%rowtype;
  k       public.connectors%rowtype;
  v_pay   uuid := gen_random_uuid();
  v_sess  uuid := gen_random_uuid();
  v_tag   text := 'AXT' || upper(left(replace(gen_random_uuid()::text, '-', ''), 12));
begin
  perform ocpp_private.assert_worker_token(p_token);

  if p_identity is null or p_identity !~ '^CF-TEST-[A-Za-z0-9-]{1,32}$' then
    raise exception 'test sessions are only for CF-TEST-* chargers' using errcode = '42501';
  end if;
  if p_limit_php is null or p_limit_php < 1 or p_limit_php > 200 then
    raise exception 'limit must be between 1 and 200 PHP' using errcode = '22023';
  end if;

  select c.* into ch from public.chargers c where c.ocpp_identity = p_identity for update;
  if not found then
    raise exception 'unknown charger' using errcode = 'P0002';
  end if;
  if ch.is_simulated or not exists (
    select 1 from public.stations st where st.id = ch.station_id and st.listing_status = 'draft'
  ) then
    raise exception 'test sessions need a non-simulated charger at a draft station' using errcode = '42501';
  end if;

  select t.* into cfg from ocpp_private.test_settings t where t.singleton;
  if not found then
    raise exception 'test sessions are not enabled' using errcode = '42501';
  end if;

  select x.* into k from public.connectors x where x.charger_id = ch.id order by x.ocpp_connector_id limit 1;
  if not found then
    raise exception 'charger has no connector' using errcode = 'P0002';
  end if;
  if exists (
    select 1 from public.charging_sessions cs
     where cs.connector_id = k.id and cs.state in ('created','authorizing','authorized','starting','charging','stopping')
  ) then
    return jsonb_build_object('ok', false, 'reason', 'busy');
  end if;

  insert into public.payment_transactions (id, user_id, provider, state, hold_amount, idempotency_key, provider_ref, is_demo)
  values (v_pay, cfg.test_user_id, 'demo', 'authorized', round(p_limit_php, 2), 'cf-test-' || v_sess::text, 'DEMO-CF-TEST', true);

  insert into public.charging_sessions (id, user_id, station_id, connector_id, charger_identity, state, limit_php,
                                        price_per_kwh, payment_transaction_id, id_tag, is_simulated)
  values (v_sess, cfg.test_user_id, ch.station_id, k.id, p_identity, 'starting', round(p_limit_php, 2),
          cfg.price_per_kwh, v_pay, v_tag, false);

  update public.payment_transactions set session_id = v_sess where id = v_pay;

  return jsonb_build_object('ok', true, 'sessionId', v_sess, 'idTag', v_tag, 'connectorId', k.ocpp_connector_id,
                            'limitPhp', round(p_limit_php, 2), 'pricePerKwh', cfg.price_per_kwh);
end
$$;
revoke all on function public.ocpp_worker_test_session(text, text, numeric) from public, anon, authenticated;
grant execute on function public.ocpp_worker_test_session(text, text, numeric) to anon, service_role;

-- A start the charger rejected, never answered, or never followed with
-- StartTransaction. Only touches a session of this charger still in 'starting';
-- a demo hold is voided. Repeating it is harmless.
create or replace function public.ocpp_worker_start_failed(p_token text, p_identity text, p_session_id uuid, p_error text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  s public.charging_sessions%rowtype;
begin
  perform ocpp_private.assert_worker_token(p_token);

  select cs.* into s from public.charging_sessions cs
   where cs.id = p_session_id and cs.charger_identity = p_identity and cs.state = 'starting'
   for update;
  if not found then
    return jsonb_build_object('ok', true, 'failed', false);
  end if;

  update public.charging_sessions
     set state = 'failed', error = left(coalesce(p_error, 'Charger did not start'), 200), stopped_at = now()
   where id = s.id;
  update public.payment_transactions
     set state = 'voided', captured_amount = 0
   where id = s.payment_transaction_id and state = 'authorized' and provider = 'demo';
  insert into public.alerts (severity, charger_identity, station_id, message)
  values ('warning', p_identity, s.station_id, format('Session %s did not start: %s', s.id, left(coalesce(p_error, 'unknown'), 120)));
  return jsonb_build_object('ok', true, 'failed', true);
end
$$;
revoke all on function public.ocpp_worker_start_failed(text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.ocpp_worker_start_failed(text, text, uuid, text) to anon, service_role;

-- Turned on by the maintainer (not part of the schema; the account is environment data):
--   insert into ocpp_private.test_settings (test_user_id) values ('<profile uuid>');
-- Turned off:
--   delete from ocpp_private.test_settings;

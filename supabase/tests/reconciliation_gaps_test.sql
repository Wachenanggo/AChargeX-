-- Reconciliation checks added in 0025: captured_without_completed_session, refunds_exceed_capture,
-- demo_on_live_charger, and capture_differs_from_cost on refunded payments. The DEMO-on-live session goes
-- through the real flow (cf_session_create → Worker start/meter/stop); the two "should never happen" states
-- are written directly, as a bug or a manual change would leave them. One transaction, rolled back.
\set ON_ERROR_STOP 1
begin;

\ir helpers.psql

insert into ctx values ('T', 'tttttttttttttttttttttttttttttttttttttttt'),
  ('D',  'd0000000-0000-0000-0000-000000000025'),
  ('OP', 'c0000000-0000-0000-0000-000000000025'),
  ('AD', 'e0000000-0000-0000-0000-000000000025'),
  ('PX', '35000000-0000-4000-8000-000000000001'),
  ('SX', '36000000-0000-4000-8000-000000000001'),
  ('PY', '35000000-0000-4000-8000-000000000002'),
  ('SY', '36000000-0000-4000-8000-000000000002');
insert into auth.users (id, email) select v::uuid, k || '@recon.test.ph' from ctx where k in ('D','OP','AD');
update public.profiles set role = 'operator' where id = pg_temp.c('OP')::uuid;
update public.profiles set role = 'admin' where id = pg_temp.c('AD')::uuid;
insert into ocpp_private.billing_settings (singleton, allow_demo_on_live, max_starts_per_min) values (true, true, 60)
  on conflict (singleton) do update set allow_demo_on_live = true, max_starts_per_min = 60;
insert into ocpp_private.test_settings (singleton, test_user_id, price_per_kwh) values (true, pg_temp.c('D')::uuid, 20)
  on conflict (singleton) do update set test_user_id = excluded.test_user_id, price_per_kwh = 20;

insert into public.stations (id, name, address, city, lat, lng, listing_status) values
  ('stn-rc-live', 'Recon live', 'Live address', 'Davao', 7.08, 125.61, 'approved'),
  ('stn-rc-test', 'Recon test', 'Test address', 'Davao', 7.07, 125.6, 'draft');
insert into public.tariffs (id, station_id, price_per_kwh) values ('trf-rc-live', 'stn-rc-live', 25);
insert into public.chargers (id, station_id, ocpp_identity, connected, commissioned) values
  ('chg-rc-live', 'stn-rc-live', 'CP-RC-LIVE', true, true),
  ('chg-rc-test', 'stn-rc-test', 'CF-TEST-RC', true, false);
insert into public.connectors (id, charger_id, station_id, ocpp_connector_id, label, type, current_type, power_kw, status, tariff_id) values
  ('con-rc-live', 'chg-rc-live', 'stn-rc-live', 1, 'L1', 'Type2', 'AC', 7.4, 'Available', 'trf-rc-live'),
  ('con-rc-test', 'chg-rc-test', 'stn-rc-test', 1, 'T1', 'Type2', 'AC', 7.4, 'Available', null);

create function pg_temp.w(p_sql text) returns text language sql as $$
  select pg_temp.try_as('anon', null, replace(p_sql, '$T', quote_literal(pg_temp.c('T'))));
$$;
create function pg_temp.recon(p_who text) returns text language sql as $$
  select pg_temp.try_as('authenticated', pg_temp.c(p_who), format('select public.cf_control_reconciliation(%L)::text', pg_temp.c('T')));
$$;
create function pg_temp.kinds(p_kind text) returns text language sql as $$
  select coalesce(string_agg(coalesce(e ->> 'chargerIdentity', e ->> 'paymentId'), ',' order by e ->> 'at'), '')
    from jsonb_array_elements(pg_temp.recon('AD')::jsonb) e where e ->> 'kind' = p_kind;
$$;
-- One DEMO session through the real flow: create as the driver, then start / meter / stop from the charger.
create function pg_temp.demo_session(p_conn text, p_identity text, p_key text) returns text language plpgsql as $$
declare r jsonb; tx text;
begin
  r := pg_temp.try_as('authenticated', pg_temp.c('D'),
         format('select public.cf_session_create(%L, %L, 100, %L, %L)::text', pg_temp.c('T'), p_conn, 'demo', p_key))::jsonb;
  tx := (pg_temp.w(format('select public.ocpp_worker_call($T, %L, ''start'', %L::jsonb)::text', p_identity,
          jsonb_build_object('idTag', r ->> 'idTag', 'connectorId', 1, 'meterStart', 1000)))::jsonb ->> 'transactionId');
  perform pg_temp.w(format('select public.ocpp_worker_call($T, %L, ''stop'', %L::jsonb)::text', p_identity,
          jsonb_build_object('transactionId', tx, 'meterStop', 3000)));
  return r ->> 'sessionId';
end $$;

-- Gate ----------------------------------------------------------------------------
select pg_temp.chk('operator cannot read reconciliation', pg_temp.recon('OP'), 'ERR 42501%');
select pg_temp.chk('admin reads it, nothing flagged yet', pg_temp.recon('AD'), '[]');

-- demo_on_live_charger --------------------------------------------------------------
insert into ctx values ('S1', pg_temp.demo_session('con-rc-live', 'CP-RC-LIVE', 'recon-key-0001'));
insert into ctx values ('S2', pg_temp.demo_session('con-rc-test', 'CF-TEST-RC', 'recon-key-0002'));
select pg_temp.chk('DEMO session on the live charger completed and was captured (allow_demo_on_live)',
  (select cs.state || '/' || pt.state || '/' || pt.captured_amount from public.charging_sessions cs join public.payment_transactions pt on pt.id = cs.payment_transaction_id where cs.id = pg_temp.c('S1')::uuid),
  'completed/captured/50.00');
select pg_temp.chk('demo_on_live_charger lists the real charger only (not CF-TEST)', pg_temp.kinds('demo_on_live_charger'), 'CP-RC-LIVE');
select pg_temp.chk('the DEMO sessions raise no other kind', (select count(*)::text from jsonb_array_elements(pg_temp.recon('AD')::jsonb) e where e ->> 'kind' <> 'demo_on_live_charger'), '0');
update public.charging_sessions set created_at = now() - interval '31 days' where id = pg_temp.c('S1')::uuid;
select pg_temp.chk('only the last 30 days are listed', pg_temp.kinds('demo_on_live_charger'), '');
update public.charging_sessions set created_at = now() where id = pg_temp.c('S1')::uuid;
-- Simulated chargers need the SIM- prefix (constraint chargers_sim_prefix), which the check excludes by name.

-- capture_differs_from_cost on a refunded payment -----------------------------------------
update public.payment_transactions set state = 'partially_refunded', captured_amount = 40
 where id = (select payment_transaction_id from public.charging_sessions where id = pg_temp.c('S1')::uuid);
select pg_temp.chk('capture ≠ cost is flagged on a partially refunded payment too',
  (select count(*)::text from jsonb_array_elements(pg_temp.recon('AD')::jsonb) e where e ->> 'kind' = 'capture_differs_from_cost' and e ->> 'sessionId' = pg_temp.c('S1')), '1');

-- captured_without_completed_session --------------------------------------------------
insert into public.payment_transactions (id, user_id, provider, state, hold_amount, idempotency_key, is_demo, gateway)
values (pg_temp.c('PX')::uuid, pg_temp.c('D')::uuid, 'gcash', 'created', 200, 'recon-px', false, 'sandbox');
update public.payment_transactions set state = 'pending' where id = pg_temp.c('PX')::uuid;
update public.payment_transactions set state = 'authorized' where id = pg_temp.c('PX')::uuid;
insert into public.charging_sessions (id, user_id, station_id, connector_id, charger_identity, state, limit_php, price_per_kwh, payment_transaction_id, id_tag, created_at, stopped_at)
values (pg_temp.c('SX')::uuid, pg_temp.c('D')::uuid, 'stn-rc-live', 'con-rc-live', 'CP-RC-LIVE', 'cancelled', 200, 25, pg_temp.c('PX')::uuid, 'AXRECONX', now(), now());
update public.payment_transactions set session_id = pg_temp.c('SX')::uuid where id = pg_temp.c('PX')::uuid;
select pg_temp.chk('a cancelled session whose hold is not captured is not flagged by this check',
  (select count(*)::text from jsonb_array_elements(pg_temp.recon('AD')::jsonb) e where e ->> 'kind' = 'captured_without_completed_session'), '0');
update public.payment_transactions set state = 'voided', captured_amount = 0 where id = pg_temp.c('PX')::uuid;
select pg_temp.chk('voided with 0 captured is not flagged', pg_temp.kinds('captured_without_completed_session'), '');
insert into public.payment_transactions (id, user_id, provider, state, hold_amount, idempotency_key, is_demo, gateway)
values (pg_temp.c('PY')::uuid, pg_temp.c('D')::uuid, 'gcash', 'created', 150, 'recon-py', false, 'sandbox');
update public.payment_transactions set state = 'pending' where id = pg_temp.c('PY')::uuid;
update public.payment_transactions set state = 'authorized' where id = pg_temp.c('PY')::uuid;
update public.payment_transactions set state = 'captured', captured_amount = 150 where id = pg_temp.c('PY')::uuid;
insert into public.charging_sessions (id, user_id, station_id, connector_id, charger_identity, state, limit_php, price_per_kwh, payment_transaction_id, id_tag, created_at, stopped_at)
values (pg_temp.c('SY')::uuid, pg_temp.c('D')::uuid, 'stn-rc-live', 'con-rc-live', 'CP-RC-LIVE', 'failed', 150, 25, pg_temp.c('PY')::uuid, 'AXRECONY', now(), now());
update public.payment_transactions set session_id = pg_temp.c('SY')::uuid where id = pg_temp.c('PY')::uuid;
select pg_temp.chk('money captured on a failed session is flagged', pg_temp.kinds('captured_without_completed_session'), pg_temp.c('PY'));

-- refunds_exceed_capture ----------------------------------------------------------------
insert into public.refunds (payment_id, amount, state, kind, idempotency_key, reason)
values (pg_temp.c('PY')::uuid, 100, 'succeeded', 'refund', 'recon-r1', 'test');
select pg_temp.chk('refunds within the capture are not flagged', pg_temp.kinds('refunds_exceed_capture'), '');
insert into public.refunds (payment_id, amount, state, kind, idempotency_key, reason)
values (pg_temp.c('PY')::uuid, 60, 'succeeded', 'refund', 'recon-r2', 'test');
select pg_temp.chk('refunds above the capture are flagged', pg_temp.kinds('refunds_exceed_capture'), pg_temp.c('PY'));
select pg_temp.chk('the entry carries captured and refunded amounts',
  (select (e ->> 'capturedPhp') || '/' || (e ->> 'amountPhp') from jsonb_array_elements(pg_temp.recon('AD')::jsonb) e where e ->> 'kind' = 'refunds_exceed_capture'), '150.00/160.00');
insert into public.refunds (payment_id, amount, state, kind, idempotency_key, reason)
values (pg_temp.c('PY')::uuid, 500, 'failed', 'refund', 'recon-r3', 'test');
select pg_temp.chk('failed refunds do not count', (select e ->> 'amountPhp' from jsonb_array_elements(pg_temp.recon('AD')::jsonb) e where e ->> 'kind' = 'refunds_exceed_capture'), '160.00');

\ir report.psql
rollback;

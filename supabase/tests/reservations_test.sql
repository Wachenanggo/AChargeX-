-- Reservations (0015) as anon (Worker token) and drivers: create rules, one open reservation per
-- driver and connector, charger answers (accepted/rejected/no answer), cancel only on the charger's
-- answer, expiry, the holder's session using the reservation's idTag, other drivers refused, and the
-- fee rule through the payment backbone (DEMO hold and gateway checkout). One transaction, rolled back.
\set ON_ERROR_STOP 1
begin;

\ir helpers.psql

insert into ctx values ('T', 'tttttttttttttttttttttttttttttttttttttttt'),
  ('D',  'd0000000-0000-0000-0000-000000000031'),
  ('D2', 'd0000000-0000-0000-0000-000000000032');
insert into auth.users (id, email) select v::uuid, k || '@resv.test.ph' from ctx where k in ('D','D2');
insert into ocpp_private.billing_settings (singleton, allow_demo_on_live, max_starts_per_min) values (true, false, 60)
  on conflict (singleton) do update set allow_demo_on_live = false, max_starts_per_min = 60, reservation_fee_php = 0, reservation_minutes = 15;
insert into ocpp_private.test_settings (singleton, test_user_id, price_per_kwh) values (true, pg_temp.c('D')::uuid, 20)
  on conflict (singleton) do update set test_user_id = excluded.test_user_id, price_per_kwh = 20;

insert into public.stations (id, name, address, city, lat, lng, listing_status) values
  ('stn-resv-live', 'Reserve live', 'Live address', 'Davao', 7.08, 125.61, 'approved'),
  ('stn-resv-test', 'Reserve test', 'Test address', 'Davao', 7.07, 125.6, 'draft');
insert into public.tariffs (id, station_id, price_per_kwh) values ('trf-resv-live', 'stn-resv-live', 25);
insert into public.chargers (id, station_id, ocpp_identity, connected, commissioned) values
  ('chg-resv-live', 'stn-resv-live', 'CP-RESV-LIVE', true, true),
  ('chg-resv-test', 'stn-resv-test', 'CF-TEST-RESV', true, false);
insert into public.connectors (id, charger_id, station_id, ocpp_connector_id, label, type, current_type, power_kw, status, tariff_id)
select 'con-rl-' || n, 'chg-resv-live', 'stn-resv-live', n, 'L' || n, 'Type2', 'AC', 7.4, 'Available', 'trf-resv-live' from generate_series(1, 3) n;
insert into public.connectors (id, charger_id, station_id, ocpp_connector_id, label, type, current_type, power_kw, status, tariff_id)
select 'con-rt-' || n, 'chg-resv-test', 'stn-resv-test', n, 'T' || n, 'Type2', 'AC', 7.4, 'Available', null from generate_series(1, 2) n;

create function pg_temp.d(p_who text, p_sql text) returns text language sql as $$
  select pg_temp.try_as('authenticated', pg_temp.c(p_who), replace(p_sql, '$T', quote_literal(pg_temp.c('T'))));
$$;
create function pg_temp.w(p_sql text) returns text language sql as $$
  select pg_temp.try_as('anon', null, replace(p_sql, '$T', quote_literal(pg_temp.c('T'))));
$$;
create function pg_temp.mk(p_who text, p_conn text, p_provider text, p_key text) returns text language sql as $$
  select pg_temp.d(p_who, format('select public.cf_reservation_create($T, %L, %L, %L)::text', p_conn, p_provider, p_key));
$$;
create function pg_temp.ev(p_identity text, p_id text, p_kind text) returns text language sql as $$
  select pg_temp.w(format('select (public.ocpp_worker_reservation_event($T, %L, %L, %L, null) ->> ''state'')', p_identity, p_id, p_kind));
$$;
create function pg_temp.j(p_k text, p_f text) returns text language sql as $$ select pg_temp.c(p_k)::jsonb ->> p_f $$;
create function pg_temp.rs(p_k text) returns text language sql as $$ select state from public.reservations where id = pg_temp.j(p_k, 'id')::uuid $$;

-- Gates -------------------------------------------------------------------------------
select pg_temp.chk('anon cannot reserve', pg_temp.w('select public.cf_reservation_create($T, ''con-rl-1'', null, ''k-anon-0001'')::text'), 'ERR 42501 permission denied%');
select pg_temp.chk('browser cannot call ' || f, pg_temp.d('D', format('select public.%s::text', f)), 'ERR 42501 permission denied%')
from (values ('ocpp_worker_reservation_sweep($T)'), ('ocpp_worker_reservation_event($T, ''CP-RESV-LIVE'', gen_random_uuid(), ''accepted'', null)')) x(f);
select pg_temp.chk('needs the Worker token', pg_temp.d('D', format('select public.cf_reservations(%L)::text', repeat('x', 40))), 'ERR 42501 forbidden%');
select pg_temp.chk('browser cannot insert a reservation', pg_temp.d('D',
  format('insert into public.reservations (user_id, station_id, connector_id, charger_identity, id_tag, state, minutes, idempotency_key) values (%L, ''stn-resv-live'', ''con-rl-1'', ''CP-RESV-LIVE'', ''AR000000000000'', ''active'', 15, ''x'') returning id::text', pg_temp.c('D'))), 'ERR 42501 permission denied%');
select pg_temp.chk('idempotency key required', pg_temp.mk('D', 'con-rl-1', null, 'short'), 'ERR 22023 idempotency key%');
update public.connectors set status = 'Charging' where id = 'con-rl-3';
select pg_temp.chk('busy connector refused', pg_temp.mk('D', 'con-rl-3', null, 'k-busy-0001'), 'ERR 55000 connector is charging%');
update public.connectors set status = 'Available' where id = 'con-rl-3';
update public.chargers set connected = false where id = 'chg-resv-live';
select pg_temp.chk('offline charger refused', pg_temp.mk('D', 'con-rl-1', null, 'k-off-00001'), 'ERR 55000 charger is offline%');
update public.chargers set connected = true where id = 'chg-resv-live';
select pg_temp.chk('CF-TEST charger refused for a non-test driver', pg_temp.mk('D2', 'con-rt-1', null, 'k-test-0001'), 'ERR 55000 station is not approved%');

-- Free reservation: requested → accepted → holder starts → used ----------------------
insert into ctx values ('R1', pg_temp.mk('D', 'con-rl-1', null, 'k-free-0001'));
select pg_temp.chk('free reservation requested, 15 min, no payment',
  pg_temp.j('R1', 'state') || '/' || pg_temp.j('R1', 'minutes') || '/' || pg_temp.j('R1', 'feePhp') || '/' || coalesce(pg_temp.j('R1', 'payment'), 'none'), 'requested/15/0.00/none');
select pg_temp.chk('idTag is an AR tag for the DO', (pg_temp.j('R1', 'idTag') ~ '^AR[0-9A-F]{12}$' and (pg_temp.j('R1', 'ocppReservationId'))::int >= 1001)::text, 'true');
select pg_temp.chk('same key returns the same reservation', pg_temp.mk('D', 'con-rl-1', null, 'k-free-0001')::jsonb ->> 'id', pg_temp.j('R1', 'id'));
select pg_temp.chk('one open reservation per driver', pg_temp.mk('D', 'con-rl-2', null, 'k-free-0002'), 'ERR 55000 you already have a reservation%');
select pg_temp.chk('another driver cannot reserve the same connector', pg_temp.mk('D2', 'con-rl-1', null, 'k-d2-00001'), 'ERR 55000 connector is reserved%');
select pg_temp.chk('holder cannot start before the charger confirms',
  pg_temp.d('D', 'select public.cf_session_create($T, ''con-rl-1'', 100, ''demo'', ''k-sess-0001'')::text'), 'ERR 55000 your reservation is not confirmed%');
select pg_temp.chk('the listing does not leak the idTag', (pg_temp.d('D', 'select public.cf_reservations($T)::text') not like '%' || pg_temp.j('R1', 'idTag') || '%')::text, 'true');
select pg_temp.chk('another charger cannot report on it', pg_temp.ev('CF-TEST-RESV', pg_temp.j('R1', 'id'), 'accepted'), 'ERR P0002 reservation not found%');
select pg_temp.chk('charger accepted → active', pg_temp.ev('CP-RESV-LIVE', pg_temp.j('R1', 'id'), 'accepted'), 'active');
select pg_temp.chk('connector shown Reserved', (select status from public.connectors where id = 'con-rl-1'), 'Reserved');
select pg_temp.chk('a late reject changes nothing', pg_temp.ev('CP-RESV-LIVE', pg_temp.j('R1', 'id'), 'rejected'), 'active');
select pg_temp.chk('early expiry report ignored', pg_temp.ev('CP-RESV-LIVE', pg_temp.j('R1', 'id'), 'expired'), 'active');
update ocpp_private.billing_settings set allow_demo_on_live = true;
select pg_temp.chk('another driver cannot start on the reserved connector',
  pg_temp.d('D2', 'select public.cf_session_create($T, ''con-rl-1'', 100, ''demo'', ''k-d2s-0001'')::text'), 'ERR 55000 connector is reserved%');
insert into ctx values ('S1', pg_temp.d('D', 'select public.cf_session_create($T, ''con-rl-1'', 100, ''demo'', ''k-sess-0002'')::text'));
select pg_temp.chk('holder starts on the Reserved connector with the reservation idTag',
  pg_temp.j('S1', 'state') || '/' || (pg_temp.j('S1', 'idTag') = pg_temp.j('R1', 'idTag'))::text, 'starting/true');
select pg_temp.chk('session linked to the reservation', (select reservation_id::text from public.charging_sessions where id = pg_temp.j('S1', 'sessionId')::uuid), pg_temp.j('R1', 'id'));
select pg_temp.chk('charger StartTransaction with that idTag → Accepted',
  pg_temp.w(format('select (public.ocpp_worker_call($T, ''CP-RESV-LIVE'', ''start'', %L::jsonb) ->> ''status'')',
                   jsonb_build_object('idTag', pg_temp.j('R1', 'idTag'), 'connectorId', 1, 'meterStart', 100, 'reservationId', (pg_temp.j('R1', 'ocppReservationId'))::int))), 'Accepted');
select pg_temp.chk('charging uses the reservation', pg_temp.rs('R1'), 'used');
select pg_temp.chk('used: a cancel is refused', pg_temp.d('D', format('select public.cf_reservation_cancel($T, %L)::text', pg_temp.j('R1', 'id'))), 'ERR 55000 reservation is already over%');

-- Rejected by the charger; cancel needs the charger's answer; expiry -------------------
insert into ctx values ('R2', pg_temp.mk('D2', 'con-rl-2', null, 'k-d2-00002'));
select pg_temp.chk('charger rejected → failed', pg_temp.ev('CP-RESV-LIVE', pg_temp.j('R2', 'id'), 'rejected'), 'failed');
select pg_temp.chk('the reason is stored', (select error from public.reservations where id = pg_temp.j('R2', 'id')::uuid), 'The charger did not accept the reservation.');
insert into ctx values ('R3', pg_temp.mk('D2', 'con-rl-2', null, 'k-d2-00003'));
select pg_temp.ev('CP-RESV-LIVE', pg_temp.j('R3', 'id'), 'accepted');
select pg_temp.chk('other drivers cannot cancel it', pg_temp.d('D', format('select public.cf_reservation_cancel($T, %L)::text', pg_temp.j('R3', 'id'))), 'ERR P0002 reservation not found%');
select pg_temp.chk('cancel asks the charger; still active',
  (select (x::jsonb ->> 'action') || '/' || (x::jsonb ->> 'state') || '/' || (x::jsonb ->> 'cancelRequested')
     from pg_temp.d('D2', format('select public.cf_reservation_cancel($T, %L)::text', pg_temp.j('R3', 'id'))) x), 'cancel/active/true');
select pg_temp.chk('no answer: stays active', pg_temp.ev('CP-RESV-LIVE', pg_temp.j('R3', 'id'), 'cancel_failed'), 'active');
select pg_temp.chk('no answer: cancel request cleared, error kept', (select (cancel_requested_at is null)::text || '/' || error from public.reservations where id = pg_temp.j('R3', 'id')::uuid), 'true/The charger did not confirm the cancellation.');
select pg_temp.chk('charger accepted the cancel → cancelled', pg_temp.ev('CP-RESV-LIVE', pg_temp.j('R3', 'id'), 'cancelled'), 'cancelled');
select pg_temp.chk('connector Available again', (select status from public.connectors where id = 'con-rl-2'), 'Available');
insert into ctx values ('R4', pg_temp.mk('D2', 'con-rl-2', null, 'k-d2-00004'));
select pg_temp.chk('one open reservation per driver (again)', pg_temp.mk('D2', 'con-rl-3', null, 'k-d2-00005'), 'ERR 55000 you already have a reservation%');
select pg_temp.ev('CP-RESV-LIVE', pg_temp.j('R4', 'id'), 'accepted');
update public.reservations set expires_at = now() - interval '1 second' where id = pg_temp.j('R4', 'id')::uuid;
select pg_temp.chk('DO alarm: expired', pg_temp.ev('CP-RESV-LIVE', pg_temp.j('R4', 'id'), 'expired'), 'expired');
select pg_temp.chk('connector Available after expiry', (select status from public.connectors where id = 'con-rl-2'), 'Available');
select pg_temp.chk('rate limit: 3 reservations per 10 minutes', pg_temp.mk('D2', 'con-rl-3', null, 'k-d2-00006'), 'ERR 54000 too many reservations%');

-- Fee through the backbone -----------------------------------------------------------------
update ocpp_private.billing_settings set reservation_fee_php = 30, allow_demo_on_live = false;
select pg_temp.chk('public config shows the reservation terms', pg_temp.w('select public.cf_public_config()::text')::jsonb - 'allowDemoOnLive' #>> '{}', '{"reservationFeePhp": 30.00, "reservationMinutes": 15}');
select pg_temp.chk('a fee needs a payment method', pg_temp.mk('D', 'con-rl-3', null, 'k-fee-0001'), 'ERR 22023 choose how to pay the PHP 30.00 reservation fee%');
select pg_temp.chk('DEMO fee refused on a live charger', pg_temp.mk('D', 'con-rl-3', 'demo', 'k-fee-0002'), 'ERR 55000 demo payments cannot be used on a live charger%');
-- DEMO on the CF-TEST charger, confirmed then expired: fee kept.
insert into ctx values ('F1', pg_temp.mk('D', 'con-rt-1', 'demo', 'k-fee-0003'));
select pg_temp.chk('DEMO hold of the fee', pg_temp.j('F1', 'state') || '/' || (pg_temp.c('F1')::jsonb #>> '{payment,state}') || '/' || (pg_temp.c('F1')::jsonb #>> '{payment,holdAmount}')
  || '/' || (pg_temp.c('F1')::jsonb #>> '{payment,isDemo}') || '/' || pg_temp.j('F1', 'isTest'), 'requested/authorized/30.00/true/true');
select pg_temp.ev('CF-TEST-RESV', pg_temp.j('F1', 'id'), 'accepted');
update public.reservations set expires_at = now() - interval '2 minutes' where id = pg_temp.j('F1', 'id')::uuid;
select pg_temp.chk('sweep expires overdue reservations', pg_temp.w('select public.ocpp_worker_reservation_sweep($T)::text')::jsonb ->> 'expired', '1');
select pg_temp.chk('confirmed then expired: DEMO fee captured',
  (select p.state || '/' || p.captured_amount from public.payment_transactions p where p.reservation_id = pg_temp.j('F1', 'id')::uuid), 'captured/30.00');
-- Never confirmed (no answer): fee released.
update public.reservations set created_at = now() - interval '1 hour' where user_id = pg_temp.c('D')::uuid;
insert into ctx values ('F2', pg_temp.mk('D', 'con-rt-1', 'demo', 'k-fee-0004'));
update public.reservations set expires_at = now() - interval '2 minutes' where id = pg_temp.j('F2', 'id')::uuid;
select pg_temp.w('select public.ocpp_worker_reservation_sweep($T)::text');
select pg_temp.chk('never confirmed: failed and DEMO hold voided',
  pg_temp.rs('F2') || '/' || (select p.state || '/' || p.captured_amount from public.payment_transactions p where p.reservation_id = pg_temp.j('F2', 'id')::uuid), 'failed/voided/0.00');
-- Gateway checkout (sandbox on CF-TEST): paid webhook → 'reserve' action; confirmed then cancelled: fee kept.
update ocpp_private.payment_gateways set enabled = true where gateway = 'sandbox';
insert into ctx values ('G1', pg_temp.mk('D', 'con-rt-2', 'gcash', 'k-gw-00001'));
select pg_temp.chk('gateway: authorizing, checkout fields for the Worker',
  pg_temp.j('G1', 'state') || '/' || pg_temp.j('G1', 'gateway') || '/' || pg_temp.j('G1', 'amount') || '/' || (pg_temp.j('G1', 'expiresAt') is null)::text, 'authorizing/sandbox/30.00/true');
select pg_temp.chk('holder cannot start while the fee is unpaid',
  pg_temp.d('D', 'select public.cf_session_create($T, ''con-rt-2'', 50, ''demo'', ''k-gws-0001'')::text'), 'ERR 55000 your reservation is not confirmed%');
select pg_temp.w(format('select public.ocpp_worker_payment_attach($T, %L, ''SBX-RESV-0001'', ''https://pay.test/x'', null)::text', pg_temp.j('G1', 'paymentId')));
insert into ctx values ('GP', pg_temp.w('select public.ocpp_worker_payment_event($T, ''sandbox'', ''evt-resv-1'', ''paid'', ''SBX-RESV-0001'', 30, ''PHP'')::text'));
select pg_temp.chk('paid → reserve action with the DO fields',
  pg_temp.j('GP', 'action') || '/' || pg_temp.j('GP', 'identity') || '/' || pg_temp.j('GP', 'ocppConnectorId') || '/' || (pg_temp.j('GP', 'idTag') = pg_temp.j('G1', 'idTag'))::text
  || '/' || (pg_temp.j('GP', 'expiresAt') is not null)::text || '/' || pg_temp.rs('G1'), 'reserve/CF-TEST-RESV/2/true/true/requested');
select pg_temp.chk('duplicate webhook changes nothing', pg_temp.w('select public.ocpp_worker_payment_event($T, ''sandbox'', ''evt-resv-1'', ''paid'', ''SBX-RESV-0001'', 30, ''PHP'')::jsonb ->> ''result'''), 'duplicate');
select pg_temp.ev('CF-TEST-RESV', pg_temp.j('G1', 'id'), 'accepted');
select pg_temp.d('D', format('select public.cf_reservation_cancel($T, %L)::text', pg_temp.j('G1', 'id')));
select pg_temp.ev('CF-TEST-RESV', pg_temp.j('G1', 'id'), 'cancelled');
select pg_temp.chk('confirmed then cancelled: settlement of the full fee queued',
  (select p.state || '/' || p.settle_amount || '/' || (p.settle_requested_at is not null)::text from public.payment_transactions p where p.reservation_id = pg_temp.j('G1', 'id')::uuid), 'authorized/30.00/true');
-- Gateway checkout that fails: cancelled, nothing charged.
update public.reservations set created_at = now() - interval '1 hour' where user_id = pg_temp.c('D')::uuid;
insert into ctx values ('G2', pg_temp.mk('D', 'con-rt-2', 'maya', 'k-gw-00002'));
select pg_temp.w(format('select public.ocpp_worker_payment_attach($T, %L, null, null, ''adapter down'')::text', pg_temp.j('G2', 'paymentId')));
select pg_temp.chk('checkout failed → reservation cancelled', pg_temp.rs('G2') || '/' || (select error from public.reservations where id = pg_temp.j('G2', 'id')::uuid),
  'cancelled/Payment could not be started. Nothing was charged.');
-- Checkout never paid: the sweep cancels it.
insert into ctx values ('G3', pg_temp.mk('D', 'con-rt-2', 'gcash', 'k-gw-00003'));
update public.payment_transactions set checkout_expires_at = now() - interval '1 second' where id = pg_temp.j('G3', 'paymentId')::uuid;
select pg_temp.chk('unpaid checkout: sweep cancels', (pg_temp.w('select public.ocpp_worker_reservation_sweep($T)::text')::jsonb ->> 'cancelled') || '/' || pg_temp.rs('G3'), '1/cancelled');
-- Cancel while waiting for payment: at once, nothing charged.
insert into ctx values ('G4', pg_temp.mk('D', 'con-rt-2', 'gcash', 'k-gw-00004'));
select pg_temp.chk('cancel before payment: cancelled at once', pg_temp.d('D', format('select (public.cf_reservation_cancel($T, %L) ->> ''state'')', pg_temp.j('G4', 'id'))), 'cancelled');
insert into ctx values ('GL', pg_temp.w(format('select public.ocpp_worker_payment_attach($T, %L, ''SBX-RESV-0004'', ''https://pay.test/y'', null)::text', pg_temp.j('G4', 'paymentId'))));
select pg_temp.chk('late paid after cancel → refund, no reserve',
  pg_temp.w('select public.ocpp_worker_payment_event($T, ''sandbox'', ''evt-resv-4'', ''paid'', ''SBX-RESV-0004'', 30, ''PHP'')::jsonb ->> ''result'''), 'refund');
select pg_temp.chk('all of it is queued to go back', (select p.settle_amount::text from public.payment_transactions p where p.id = pg_temp.j('G4', 'paymentId')::uuid), '0.00');

-- Audit --------------------------------------------------------------------------------
select pg_temp.chk('audit trail for create, active, used, failed, cancelled, expired',
  (select string_agg(distinct action, ',' order by action) from public.audit_logs where action like 'reservation.%'),
  'reservation.active,reservation.cancel_requested,reservation.cancelled,reservation.create,reservation.expired,reservation.failed,reservation.used');
select pg_temp.chk('audit never holds an idTag', (select count(*)::text from public.audit_logs where detail ~ 'AR[0-9A-F]{12}'), '0');

\ir report.psql
rollback;

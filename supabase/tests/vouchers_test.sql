-- Vouchers (0016): admin create/off, validity rules, one per user, redemption freed when a session
-- never charges, discount derived at stop (fixed, percent with cap, full), capture = min(cost - discount, hold),
-- reconciliation, roles. DEMO payments on a CF-TEST charger. One transaction, rolled back.
\set ON_ERROR_STOP 1
begin;

\ir helpers.psql

insert into ctx values ('T', 'tttttttttttttttttttttttttttttttttttttttt'),
  ('D',  'd0000000-0000-0000-0000-000000000041'),
  ('D2', 'd0000000-0000-0000-0000-000000000042'),
  ('OP', 'c0000000-0000-0000-0000-000000000041'),
  ('AD', 'e0000000-0000-0000-0000-000000000041');
insert into auth.users (id, email) select v::uuid, k || '@vch.test.ph' from ctx where k in ('D','D2','OP','AD');
update public.profiles set role = 'operator' where id = pg_temp.c('OP')::uuid;
update public.profiles set role = 'admin' where id = pg_temp.c('AD')::uuid;
insert into ocpp_private.billing_settings (singleton, allow_demo_on_live, max_starts_per_min) values (true, false, 60)
  on conflict (singleton) do update set allow_demo_on_live = false, max_starts_per_min = 60;
insert into ocpp_private.test_settings (singleton, test_user_id, price_per_kwh) values (true, pg_temp.c('D')::uuid, 20)
  on conflict (singleton) do update set test_user_id = excluded.test_user_id, price_per_kwh = 20;
insert into public.stations (id, name, address, city, lat, lng, listing_status) values ('stn-vch-test', 'Voucher test', 'Test address', 'Davao', 7.07, 125.6, 'draft');
insert into public.chargers (id, station_id, ocpp_identity, connected, commissioned) values ('chg-vch', 'stn-vch-test', 'CF-TEST-VCH', true, false);
insert into public.connectors (id, charger_id, station_id, ocpp_connector_id, label, type, current_type, power_kw, status, tariff_id)
select 'con-vch-' || n, 'chg-vch', 'stn-vch-test', n, 'V' || n, 'Type2', 'AC', 7.4, 'Available', null from generate_series(1, 4) n;

create function pg_temp.w(p_sql text) returns text language sql as $$ select pg_temp.try_as('anon', null, replace(p_sql, '$T', quote_literal(pg_temp.c('T')))) $$;
create function pg_temp.as_(p_who text, p_sql text) returns text language sql as $$
  select pg_temp.try_as('authenticated', pg_temp.c(p_who), replace(p_sql, '$T', quote_literal(pg_temp.c('T')))) $$;
create function pg_temp.start(p_who text, p_conn text, p_limit numeric, p_key text, p_code text) returns text language sql as $$
  select pg_temp.as_(p_who, format('select public.cf_session_create($T, %L, %s, ''demo'', %L, %L)::text', p_conn, p_limit, p_key, p_code)) $$;
create function pg_temp.j(p_k text, p_f text) returns text language sql as $$ select pg_temp.c(p_k)::jsonb ->> p_f $$;
create function pg_temp.vc(p_code text, p_kind text, p_amt numeric, p_cap numeric, p_days int, p_max int) returns text language sql as $$
  select pg_temp.as_('AD', format('select public.cf_admin_voucher_create($T, %L, %L, %s, %s, now() + interval ''%s days'', %s)::text', p_code, p_kind, p_amt, coalesce(p_cap::text, 'null'), p_days, coalesce(p_max::text, 'null'))) $$;
-- Start on a connector with a code, let the charger start, stop at meterStop; returns the stop result.
create function pg_temp.run(p_who text, p_conn text, p_limit numeric, p_key text, p_code text, p_meter int) returns text language plpgsql as $$
declare r text; s jsonb;
begin
  r := pg_temp.start(p_who, p_conn, p_limit, p_key, p_code);
  s := r::jsonb;
  perform pg_temp.w(format('select public.ocpp_worker_call($T, ''CF-TEST-VCH'', ''start'', %L::jsonb)::text',
    jsonb_build_object('idTag', s ->> 'idTag', 'connectorId', right(p_conn, 1)::int, 'meterStart', 0)));
  return pg_temp.w(format('select public.ocpp_worker_call($T, ''CF-TEST-VCH'', ''stop'', %L::jsonb)::text',
    jsonb_build_object('transactionId', (select ocpp_transaction_id from public.charging_sessions where id = (s ->> 'sessionId')::uuid), 'meterStop', p_meter)));
end $$;

-- Roles and validation ------------------------------------------------------------
select pg_temp.chk('driver cannot create vouchers', pg_temp.as_('D', 'select public.cf_admin_voucher_create($T, ''HACK1234'', ''fixed'', 50, null, now() + interval ''1 day'', null)::text'), 'ERR 42501 administrators only%');
select pg_temp.chk('operator cannot create vouchers', pg_temp.as_('OP', 'select public.cf_admin_voucher_create($T, ''HACK1234'', ''fixed'', 50, null, now() + interval ''1 day'', null)::text'), 'ERR 42501 administrators only%');
select pg_temp.chk('browser cannot read vouchers', pg_temp.as_('D', 'select count(*)::text from public.vouchers'), 'ERR 42501 permission denied%');
select pg_temp.chk('percent needs a cap', pg_temp.vc('PCT10NOCAP', 'percent', 10, null, 5, null), 'ERR 22023 invalid voucher terms%');
select pg_temp.chk('fixed above PHP 500 refused', pg_temp.vc('BIGFIXED1', 'fixed', 900, null, 5, null), 'ERR 22023 invalid voucher terms%');
select pg_temp.chk('past expiry refused', pg_temp.vc('PASTEXP01', 'fixed', 10, null, -1, null), 'ERR 22023 expiry must be in the future%');
select pg_temp.chk('bad code refused', pg_temp.vc('a b', 'fixed', 10, null, 5, null), 'ERR 22023 invalid voucher terms%');
select pg_temp.chk('create fixed PHP 10', pg_temp.vc('FIX10OFF', 'fixed', 10, null, 5, null)::jsonb ->> 'code', 'FIX10OFF');
select pg_temp.chk('duplicate code refused', pg_temp.vc('FIX10OFF', 'fixed', 10, null, 5, null), 'ERR 23505 voucher code already exists%');
select pg_temp.vc('PCT50CAP15', 'percent', 50, 15, 5, null);
select pg_temp.vc('FULL500', 'fixed', 500, null, 5, null);
select pg_temp.vc('ONEUSE01', 'fixed', 5, null, 5, 1);
select pg_temp.vc('SOON0001', 'fixed', 5, null, 5, null);
update public.vouchers set starts_at = now() + interval '1 day', expires_at = now() + interval '2 days' where code = 'SOON0001';
select pg_temp.vc('DEAD0001', 'fixed', 5, null, 5, null);
update public.vouchers set expires_at = now() - interval '1 second', starts_at = now() - interval '1 day' where code = 'DEAD0001';
select pg_temp.chk('admin list', pg_temp.as_('AD', 'select jsonb_array_length(public.cf_admin_vouchers($T))::text'), '6');

-- Validity at session create ------------------------------------------------------
select pg_temp.chk('unknown code', pg_temp.start('D', 'con-vch-1', 100, 'vch-key-0001', 'NOPE1234'), 'ERR 22023 voucher code not valid%');
select pg_temp.chk('expired code', pg_temp.start('D', 'con-vch-1', 100, 'vch-key-0002', 'DEAD0001'), 'ERR 22023 voucher has expired%');
select pg_temp.chk('not active yet', pg_temp.start('D', 'con-vch-1', 100, 'vch-key-0003', 'SOON0001'), 'ERR 22023 voucher is not active yet%');
select pg_temp.chk('refused start leaves no session or redemption', (select (select count(*) from public.charging_sessions) || '/' || (select count(*) from public.voucher_redemptions)), '0/0');

-- Fixed: cost 30 (1.5 kWh x 20) - 10 = 20 captured ---------------------------------
insert into ctx values ('R1', pg_temp.run('D', 'con-vch-1', 100, 'vch-key-0004', 'fix10off', 1500));
select pg_temp.chk('fixed: cost 30, discount 10', pg_temp.j('R1', 'costPhp') || '/' || pg_temp.j('R1', 'discountPhp'), '30.00/10.00');
select pg_temp.chk('fixed: captured 20.00', (select p.state || '/' || p.captured_amount from public.payment_transactions p where p.user_id = pg_temp.c('D')::uuid order by p.created_at limit 1), 'captured/20.00');
select pg_temp.chk('one redemption kept', (select count(*)::text from public.voucher_redemptions), '1');
select pg_temp.chk('same user cannot reuse it', pg_temp.start('D', 'con-vch-2', 100, 'vch-key-0005', 'FIX10OFF'), 'ERR 22023 you have already used this voucher%');
select pg_temp.chk('reconciliation: capture matches cost - discount', (select count(*)::text from jsonb_array_elements(pg_temp.as_('AD', 'select public.cf_control_reconciliation($T)::text')::jsonb) e where e ->> 'kind' = 'capture_differs_from_cost'), '0');

-- Percent with cap: cost 40 -> 50% = 20, capped 15 -> captured 25 --------------------
insert into ctx values ('R2', pg_temp.run('D', 'con-vch-2', 100, 'vch-key-0006', 'PCT50CAP15', 2000));
select pg_temp.chk('percent: cost 40, discount capped at 15', pg_temp.j('R2', 'costPhp') || '/' || pg_temp.j('R2', 'discountPhp'), '40.00/15.00');
select pg_temp.chk('percent: captured 25.00', (select p.captured_amount::text from public.payment_transactions p join public.charging_sessions cs on cs.payment_transaction_id = p.id where cs.discount_php = 15), '25.00');

-- Never more than the cost: PHP 500 voucher on cost 20 -> free, hold voided, cost kept ----
update ocpp_private.test_settings set test_user_id = pg_temp.c('D2')::uuid;  -- the CF-TEST account is D2 from here on
insert into ctx values ('R3', pg_temp.run('D2', 'con-vch-3', 100, 'vch-key-0007', 'FULL500', 1000));
select pg_temp.chk('full: discount equals cost, cost kept', pg_temp.j('R3', 'costPhp') || '/' || pg_temp.j('R3', 'discountPhp'), '20.00/20.00');
select pg_temp.chk('full: nothing captured, hold voided', (select p.state || '/' || p.captured_amount from public.payment_transactions p join public.charging_sessions cs on cs.payment_transaction_id = p.id where cs.discount_php = 20), 'voided/0.00');

-- max_redemptions and release on failure ----------------------------------------------
update ocpp_private.test_settings set test_user_id = pg_temp.c('D')::uuid;
insert into ctx values ('R4', pg_temp.start('D', 'con-vch-4', 100, 'vch-key-0008', 'ONEUSE01'));
update ocpp_private.test_settings set test_user_id = pg_temp.c('D2')::uuid;
select pg_temp.chk('max 1 redemption: second user refused', pg_temp.start('D2', 'con-vch-3', 100, 'vch-key-0009', 'ONEUSE01'), 'ERR 22023 voucher is fully redeemed%');
select pg_temp.chk('start_failed fails the session', pg_temp.w(format('select (public.ocpp_worker_start_failed($T, ''CF-TEST-VCH'', %L, ''no start'')::jsonb ->> ''failed'')', pg_temp.j('R4', 'sessionId'))), 'true');
select pg_temp.chk('a session that never charges releases its redemption', (select count(*)::text from public.voucher_redemptions r join public.vouchers v on v.id = r.voucher_id where v.code = 'ONEUSE01'), '0');
select pg_temp.chk('then another user can use it', (pg_temp.start('D2', 'con-vch-3', 100, 'vch-key-0010', 'ONEUSE01') like '{%')::text, 'true');
select pg_temp.as_('AD', 'select public.cf_admin_voucher_off($T, ''FIX10OFF'')::text');
select pg_temp.chk('switched off', pg_temp.start('D2', 'con-vch-2', 100, 'vch-key-0011', 'FIX10OFF'), 'ERR 22023 voucher code not valid%');
select pg_temp.chk('audit has create and off, no card or user data', (select string_agg(distinct action, ',' order by action) from public.audit_logs where action like 'voucher.%'), 'voucher.create,voucher.off');

\ir report.psql
rollback;

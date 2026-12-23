-- 0027: owner ledger, commission, payouts. One transaction, rolled back. Run through supabase/tests/sql_check.sh.
\set ON_ERROR_STOP 1
begin;
\ir helpers.psql

insert into ctx values ('T', 'tttttttttttttttttttttttttttttttttttttttt'),
  ('D',  'd0000000-0000-0000-0000-000000000037'), ('OA', 'a0000000-0000-0000-0000-000000000037'), ('OB', 'b0000000-0000-0000-0000-000000000037'),
  ('OP', 'c0000000-0000-0000-0000-000000000037'), ('A1', 'e0000000-0000-0000-0000-000000000037'), ('A2', 'e0000000-0000-0000-0000-000000000038');
insert into auth.users (id, email) select v::uuid, k || '@ledger.test.ph' from ctx where k in ('D','OA','OB','OP','A1','A2');
update public.profiles set role = 'operator' where id = pg_temp.c('OP')::uuid;
update public.profiles set role = 'admin' where id in (pg_temp.c('A1')::uuid, pg_temp.c('A2')::uuid);
update public.profiles set role = 'owner' where id in (pg_temp.c('OA')::uuid, pg_temp.c('OB')::uuid);
insert into public.owners (user_id, business_name) values (pg_temp.c('OA')::uuid, 'Owner A'), (pg_temp.c('OB')::uuid, 'Owner B');
insert into public.stations (id, owner_id, name, address, city, lat, lng, listing_status) values
  ('stn-l-a', pg_temp.c('OA')::uuid, 'Ledger A', 'Test address', 'Davao', 7, 125, 'approved'), ('stn-l-b', pg_temp.c('OB')::uuid, 'Ledger B', 'Test address', 'Davao', 7, 125, 'approved');
insert into public.chargers (id, station_id, ocpp_identity, connected, commissioned) values ('ch-l-a', 'stn-l-a', 'CP-L-A', true, true), ('ch-l-b', 'stn-l-b', 'CP-L-B', true, true);
insert into public.connectors (id, charger_id, station_id, ocpp_connector_id, label, type, current_type, power_kw, status)
  values ('co-l-a', 'ch-l-a', 'stn-l-a', 1, 'A', 'Type2', 'AC', 7, 'Available'), ('co-l-b', 'ch-l-b', 'stn-l-b', 1, 'B', 'Type2', 'AC', 7, 'Available');
insert into ocpp_private.billing_settings (singleton) values (true) on conflict (singleton) do nothing;

create function pg_temp.u(p_who text, p_fn text, p_args text) returns text language sql as $$
  select pg_temp.try_as('authenticated', pg_temp.c(p_who), format('select public.%s(%L%s)::text', p_fn, pg_temp.c('T'), case when p_args = '' then '' else ', ' || p_args end));
$$;
create function pg_temp.post() returns text language sql as $$
  select pg_temp.try_as('anon', null, format('select public.ocpp_worker_ledger_post(%L)::text', pg_temp.c('T')))::jsonb ->> 'posted';
$$;
-- A finished gateway sale. Triggers that guard live transitions are not under test here.
create function pg_temp.sale(p_k text, p_side text, p_paid numeric, p_voucher numeric, p_fee numeric, p_demo boolean, p_state text default 'completed') returns void language plpgsql as $$
declare v_pay uuid := gen_random_uuid(); v_ses uuid := gen_random_uuid();
begin
  insert into ctx values (p_k, v_pay::text);
  set local session_replication_role = replica;
  insert into public.payment_transactions (id, user_id, provider, state, hold_amount, captured_amount, idempotency_key, is_demo, gateway, gateway_fee)
  values (v_pay, pg_temp.c('D')::uuid, 'qrph', case when p_paid > 0 then 'captured' else 'voided' end::public.payment_state, greatest(p_paid, 100), p_paid, 'l-' || v_pay, p_demo, case when p_demo then 'paymongo_test' else 'paymongo' end, p_fee);
  insert into public.charging_sessions (id, user_id, station_id, connector_id, charger_identity, id_tag, state, price_per_kwh, limit_php, cost_php, discount_php, payment_transaction_id, is_simulated)
  values (v_ses, pg_temp.c('D')::uuid, 'stn-l-' || p_side, 'co-l-' || p_side, 'CP-L-' || upper(p_side), 'T' || left(replace(v_ses::text, '-', ''), 15), p_state::public.session_state, 20, 100, p_paid + p_voucher, p_voucher, v_pay, false);
  set local session_replication_role = origin;
end $$;
create function pg_temp.lines(p_k text) returns text language sql as $$
  select string_agg(kind || ':' || amount, ',' order by id) from ocpp_private.owner_ledger where payment_id = pg_temp.c(p_k)::uuid;
$$;
create function pg_temp.bal(p_who text) returns text language sql as $$
  select available || '/' || pending || '/' || payable from ocpp_private.owner_balance(pg_temp.c(p_who)::uuid, false);
$$;

-- Gates ------------------------------------------------------------------------------
select pg_temp.chk(w || ' cannot use ' || f, pg_temp.u(w, f, a), 'ERR 42501%') from (values ('OP'), ('OA'), ('D')) r(w), (values
  ('cf_control_settlements', ''), ('cf_admin_payouts_create', ''), ('cf_admin_payout_set', 'gen_random_uuid(), ''approve'', null'),
  ('cf_admin_owner_terms', 'gen_random_uuid(), 10, ''owner'', 7, 500, null'), ('cf_admin_ledger_adjust', 'gen_random_uuid(), 1, ''reason'', ''key-00001''')) x(f, a);
select pg_temp.chk('browser cannot post to the ledger', pg_temp.u('A1', 'ocpp_worker_ledger_post', ''), 'ERR 42501 permission denied%');
select pg_temp.chk('tables are not readable', pg_temp.try_as('authenticated', pg_temp.c('A1'), 'select count(*)::text from ocpp_private.owner_ledger'), 'ERR 42501%');

-- Terms ------------------------------------------------------------------------------
select pg_temp.sale('S1', 'a', 50, 0, 1.34, false);
select pg_temp.chk('no terms: nothing is posted, no commission is invented', pg_temp.post(), '0');
select pg_temp.chk('and Control reports the unposted sale', (select e ->> 'unposted' from jsonb_array_elements(pg_temp.u('A1', 'cf_control_settlements', '')::jsonb -> 'owners') e where e ->> 'name' = 'Owner A'), '1');
select pg_temp.chk('a full account number is refused', pg_temp.u('A1', 'cf_admin_owner_terms', format('%L, 10, ''owner'', 0, 20, ''BPI 1234 5678 90''', pg_temp.c('OA'))), 'ERR 22023%');
select pg_temp.chk('commission above 50% refused', pg_temp.u('A1', 'cf_admin_owner_terms', format('%L, 51, ''owner'', 0, 20, null', pg_temp.c('OA'))), 'ERR 22023%');
select pg_temp.chk('a driver is not an owner', pg_temp.u('A1', 'cf_admin_owner_terms', format('%L, 10, ''owner'', 0, 20, null', pg_temp.c('D'))), 'ERR P0002%');
select pg_temp.chk('terms A: 10%, owner pays the fee', pg_temp.u('A1', 'cf_admin_owner_terms', format('%L, 10, ''owner'', 0, 20, ''BPI 1234''', pg_temp.c('OA'))), '{"ok": true}');
select pg_temp.chk('terms B: 12.5%, AChargeX pays the fee, 7 days', pg_temp.u('A1', 'cf_admin_owner_terms', format('%L, 12.5, ''platform'', 7, 20, ''GCash 9876''', pg_temp.c('OB'))), '{"ok": true}');

-- Posting ----------------------------------------------------------------------------
select pg_temp.sale('S2', 'b', 40.01, 10, 2, false);
select pg_temp.sale('S3', 'b', 0, 30, null, false);
select pg_temp.sale('S4', 'a', 99, 0, null, true);
select pg_temp.sale('S5', 'a', 70, 0, null, false, 'failed');
select pg_temp.chk('4 sales and 1 fee posted', pg_temp.post(), '5');
select pg_temp.chk('posting again changes nothing', pg_temp.post(), '0');
select pg_temp.chk('sale: gross, commission, gateway fee', pg_temp.lines('S1'), 'charging:50.00,commission:-5.00,gateway_fee:-1.34');
select pg_temp.chk('voucher credited; commission on the full price; AChargeX bears the fee', pg_temp.lines('S2'), 'charging:40.01,voucher:10.00,commission:-6.25');
select pg_temp.chk('a fully discounted session still pays the owner', pg_temp.lines('S3'), 'voucher:30.00,commission:-3.75');
select pg_temp.chk('money kept on a failed session is not income', coalesce(pg_temp.lines('S5'), 'none'), 'none');
select pg_temp.chk('A: payable now, DEMO not included', pg_temp.bal('OA'), '43.66/0.00/43.66');
select pg_temp.chk('B: held for 7 days', pg_temp.bal('OB'), '0/70.01/0');
select pg_temp.chk('new terms do not change old sales', pg_temp.u('A1', 'cf_admin_owner_terms', format('%L, 20, ''owner'', 0, 20, ''BPI 1234''', pg_temp.c('OA'))) || pg_temp.post() || pg_temp.lines('S1'), '{"ok": true}0charging:50.00,commission:-5.00,gateway_fee:-1.34');

-- Refunds: 3 partial refunds of 33.35 at 12.5% give back exactly the commission of one -------------------
insert into public.refunds (payment_id, amount, state, kind, idempotency_key) values
  (pg_temp.c('S2')::uuid, 13.33, 'succeeded', 'refund', 'l-r1'), (pg_temp.c('S2')::uuid, 13.33, 'succeeded', 'refund', 'l-r2'),
  (pg_temp.c('S2')::uuid, 6.69, 'requested', 'refund', 'l-r3'), (pg_temp.c('S2')::uuid, 60, 'succeeded', 'unused_prepayment', 'l-r4');
select pg_temp.chk('only succeeded customer refunds are posted', pg_temp.post(), '2');
update public.refunds set state = 'succeeded' where idempotency_key = 'l-r3';
select pg_temp.chk('the third one when it succeeds', pg_temp.post(), '1');
select pg_temp.chk('commission returned = 12.5% of 33.35', (select sum(amount) filter (where kind = 'refund') || '/' || sum(amount) filter (where kind = 'commission_reversal') from ocpp_private.owner_ledger where payment_id = pg_temp.c('S2')::uuid), '-33.35/4.17');
select pg_temp.chk('B: refunds count at once, sales still held', pg_temp.bal('OB'), '-29.18/70.01/0');

-- Append only ------------------------------------------------------------------------
select pg_temp.chk('no ' || s, pg_temp.try_as('postgres', null, q), 'ERR 55000 the owner ledger is append-only%') from (values
  ('update', 'update ocpp_private.owner_ledger set amount = 1 returning ''x'''), ('delete', 'delete from ocpp_private.owner_ledger returning ''x''')) x(s, q);

-- Payouts ----------------------------------------------------------------------------
select pg_temp.chk('payouts are off by default', pg_temp.u('A1', 'cf_admin_payouts_create', ''), 'ERR 55000 payouts are switched off%');
update ocpp_private.billing_settings set payouts_enabled = true;
select pg_temp.chk('one draft: A only', pg_temp.u('A1', 'cf_admin_payouts_create', ''), '{"created": 1, "totalPhp": 43.66}');
select pg_temp.chk('the money leaves the balance at once', pg_temp.bal('OA'), '0.00/0.00/0.00');
select pg_temp.chk('no second draft', pg_temp.u('A1', 'cf_admin_payouts_create', ''), '{"created": 0, "totalPhp": 0}');
insert into ctx select 'P1', id::text from ocpp_private.owner_payouts;
select pg_temp.chk('cannot be paid before approval', pg_temp.u('A2', 'cf_admin_payout_set', format('%L, ''paid'', ''REF-0001''', pg_temp.c('P1'))), 'ERR 55000%');
select pg_temp.chk('the maker cannot approve', pg_temp.u('A1', 'cf_admin_payout_set', format('%L, ''approve'', null', pg_temp.c('P1'))), 'ERR 42501 another administrator%');
select pg_temp.chk('a second admin approves', pg_temp.u('A2', 'cf_admin_payout_set', format('%L, ''approve'', null', pg_temp.c('P1')))::jsonb ->> 'state', 'approved');
select pg_temp.chk('paid needs a bank reference', pg_temp.u('A1', 'cf_admin_payout_set', format('%L, ''paid'', null', pg_temp.c('P1'))), 'ERR 22023%');
select pg_temp.chk('paid', pg_temp.u('A1', 'cf_admin_payout_set', format('%L, ''paid'', ''REF-0001''', pg_temp.c('P1')))::jsonb ->> 'state', 'paid');
select pg_temp.chk('a paid payout cannot be cancelled', pg_temp.u('A1', 'cf_admin_payout_set', format('%L, ''cancel'', ''mistake''', pg_temp.c('P1'))), 'ERR 55000%');
select pg_temp.chk('returned by the bank', pg_temp.u('A1', 'cf_admin_payout_set', format('%L, ''returned'', ''wrong account''', pg_temp.c('P1')))::jsonb ->> 'state', 'returned');
select pg_temp.chk('the money is owed again', pg_temp.bal('OA'), '43.66/0.00/43.66');
select pg_temp.u('A1', 'cf_admin_payouts_create', '') \gset x_
insert into ctx select 'P2', id::text from ocpp_private.owner_payouts where state = 'draft';
select pg_temp.u('A2', 'cf_admin_payout_set', format('%L, ''approve'', null', pg_temp.c('P2'))) \gset x_
select pg_temp.chk('one bank reference cannot pay two payouts', pg_temp.u('A1', 'cf_admin_payout_set', format('%L, ''paid'', ''REF-0001''', pg_temp.c('P2'))), 'ERR 22023 this bank reference%');
select pg_temp.chk('an owner with an open payout cannot be deleted', array_to_string(ocpp_private.deletion_blockers(pg_temp.c('OA')::uuid), ','), 'owns_stations,open_payout');
select pg_temp.chk('approved can be cancelled', pg_temp.u('A1', 'cf_admin_payout_set', format('%L, ''cancel'', ''owner asked''', pg_temp.c('P2')))::jsonb ->> 'state', 'cancelled');
select pg_temp.chk('an owner who is owed money cannot be deleted', array_to_string(ocpp_private.deletion_blockers(pg_temp.c('OA')::uuid), ','), 'owns_stations,owner_balance');

-- Adjustments ------------------------------------------------------------------------
select pg_temp.chk('adjustment', pg_temp.u('A1', 'cf_admin_ledger_adjust', format('%L, -3.66, ''Charger visit'', ''key-00001''', pg_temp.c('OA')))::jsonb ->> 'created', 'true');
select pg_temp.chk('the same key adjusts once', pg_temp.u('A1', 'cf_admin_ledger_adjust', format('%L, -3.66, ''Charger visit'', ''key-00001''', pg_temp.c('OA')))::jsonb ->> 'created', 'false');
select pg_temp.chk('balance', pg_temp.bal('OA'), '40.00/0.00/40.00');

-- 0030: the balance falls while a draft waits --------------------------------------------
savepoint before_guard;
select pg_temp.u('A1', 'cf_admin_payouts_create', '') \gset x_
create temp table guard as select id::text p from ocpp_private.owner_payouts where state = 'draft';
select pg_temp.u('A1', 'cf_admin_ledger_adjust', format('%L, -10, ''Refund'', ''key-00002''', pg_temp.c('OA'))) \gset x_
select pg_temp.u('A2', 'cf_admin_payout_set', format('%L, ''approve'', null', p)) guard_answer from guard \gset
select pg_temp.u('A1', 'cf_admin_payout_set', format('%L, ''cancel'', ''balance fell''', p)) guard_cancel from guard \gset
select pg_temp.bal('OA') guard_balance \gset
rollback to savepoint before_guard;
select pg_temp.chk('0030: a draft above the balance cannot be approved', :'guard_answer', 'ERR 55000 the balance fell%');
select pg_temp.chk('0030: it can be cancelled, and the rest is payable', (:'guard_cancel'::jsonb ->> 'state') || ' ' || :'guard_balance', 'cancelled 30.00/0.00/30.00');

-- What an owner sees -----------------------------------------------------------------
select pg_temp.chk('owner A sees own balance, DEMO apart', (v ->> 'available') || '/' || (v ->> 'demoBalance'), '40.00/89.10') from (select pg_temp.u('OA', 'cf_owner_earnings', '')::jsonb v) x;
select pg_temp.chk('owner A sees nothing of B', (pg_temp.u('OA', 'cf_owner_earnings', '') like '%Ledger B%')::text, 'false');
select pg_temp.chk('a driver sees an empty ledger', pg_temp.u('D', 'cf_owner_earnings', '')::jsonb ->> 'lines', '[]');
select pg_temp.chk('the books add up: every balance equals its lines', (select sum(amount)::text from ocpp_private.owner_ledger where not is_demo),
  (select sum(available + pending)::text from (values (pg_temp.c('OA')::uuid), (pg_temp.c('OB')::uuid)) o(id) cross join lateral ocpp_private.owner_balance(o.id, false)));
select pg_temp.chk('payout steps are in the audit log', (select count(distinct action)::text from public.audit_logs where action like 'payout.%'), '5');

\ir report.psql
rollback;

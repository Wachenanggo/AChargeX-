-- Payments backbone from 0012, exercised as anon (Worker token) / driver / operator / admin.
-- Covers: gateway selection rules, checkout attach, signed-event paths (paid, duplicate, amount and
-- currency mismatch, paid after cancel, paid after failure, failed/expired), sweep, settlement
-- (capture, void, unused prepayment refund, retry/backoff, give-up alert), admin refunds (bounds,
-- idempotency, demo immediate, gateway queued, failure), reconciliation kinds and role gates.
-- One transaction, rolled back. Run through supabase/tests/sql_check.sh.
\set ON_ERROR_STOP 1
begin;

\ir helpers.psql

-- Fixtures ------------------------------------------------------------------
insert into ctx values ('T', 'tttttttttttttttttttttttttttttttttttttttt'),
  ('D',  'd0000000-0000-0000-0000-000000000012'),
  ('D2', 'd0000000-0000-0000-0000-000000000013'),
  ('OP', 'c0000000-0000-0000-0000-000000000012'),
  ('AD', 'e0000000-0000-0000-0000-000000000012');
insert into auth.users (id, email) select v::uuid, k || '@pay.test.ph' from ctx where k in ('D','D2','OP','AD');
update public.profiles set role = 'operator' where id = pg_temp.c('OP')::uuid;
update public.profiles set role = 'admin' where id = pg_temp.c('AD')::uuid;
insert into ocpp_private.billing_settings (singleton, allow_demo_on_live, max_starts_per_min) values (true, false, 60)
  on conflict (singleton) do update set allow_demo_on_live = false, max_starts_per_min = 60;
insert into ocpp_private.test_settings (singleton, test_user_id, price_per_kwh) values (true, pg_temp.c('D')::uuid, 20)
  on conflict (singleton) do update set test_user_id = excluded.test_user_id, price_per_kwh = 20;

-- CF-TEST charger (draft station, test account) with 4 connectors; a live charger with 2.
insert into public.stations (id, name, address, city, lat, lng, listing_status) values
  ('stn-pay-test', 'Pay test', 'Test address', 'Davao', 7.07, 125.6, 'draft'),
  ('stn-pay-live', 'Pay live', 'Live address', 'Davao', 7.08, 125.61, 'approved');
insert into public.tariffs (id, station_id, price_per_kwh) values ('trf-pay-live', 'stn-pay-live', 25);
insert into public.chargers (id, station_id, ocpp_identity, connected, commissioned) values
  ('chg-pay-test', 'stn-pay-test', 'CF-TEST-PAY', true, false),
  ('chg-pay-live', 'stn-pay-live', 'CP-PAY-LIVE', true, true);
insert into public.connectors (id, charger_id, station_id, ocpp_connector_id, label, type, current_type, power_kw, status, tariff_id)
select 'con-pt-' || n, 'chg-pay-test', 'stn-pay-test', n, 'T' || n, 'Type2', 'AC', 7.4, 'Available', null from generate_series(1, 4) n;
insert into public.connectors (id, charger_id, station_id, ocpp_connector_id, label, type, current_type, power_kw, status, tariff_id)
select 'con-pl-' || n, 'chg-pay-live', 'stn-pay-live', n, 'L' || n, 'Type2', 'AC', 7.4, 'Available', 'trf-pay-live' from generate_series(1, 2) n;

-- Helpers: start as a driver; Worker-only calls as anon with the Worker token; JSON field of a ctx value.
create function pg_temp.start(p_who text, p_conn text, p_limit numeric, p_provider text, p_key text) returns text language sql as $$
  select pg_temp.try_as('authenticated', pg_temp.c(p_who),
    format('select public.cf_session_create(%L, %L, %s, %L, %L)::text', pg_temp.c('T'), p_conn, p_limit, p_provider, p_key));
$$;
create function pg_temp.w(p_sql text) returns text language sql as $$
  select pg_temp.try_as('anon', null, replace(p_sql, '$T', quote_literal(pg_temp.c('T'))));
$$;
create function pg_temp.j(p_k text, p_f text) returns text language sql as $$ select pg_temp.c(p_k)::jsonb ->> p_f $$;
create function pg_temp.event(p_id text, p_type text, p_ref text, p_amount numeric, p_cur text) returns text language sql as $$
  select pg_temp.w(format('select public.ocpp_worker_payment_event($T, %L, %L, %L, %L, %s, %L)::text', 'sandbox', p_id, p_type, p_ref, p_amount, p_cur));
$$;
create function pg_temp.pay(p_k text) returns public.payment_transactions language sql as $$
  select * from public.payment_transactions where id = (pg_temp.j(p_k, 'sessionId'))::uuid
     or id = (select payment_transaction_id from public.charging_sessions where id = (pg_temp.j(p_k, 'sessionId'))::uuid);
$$;
-- Tries failed → authorized with this settlement, then undoes it.
create function pg_temp.reopen(p_amount numeric) returns text language plpgsql as $$
begin
  insert into public.payment_transactions (user_id, provider, gateway, state, hold_amount, idempotency_key) values (pg_temp.c('D')::uuid, 'qrph', 'sandbox', 'failed', 60, 'reopen-test');
  update public.payment_transactions set state = 'authorized', settle_amount = p_amount, settle_requested_at = now() where state = 'failed' and idempotency_key = 'reopen-test';
  return 'ok';
exception when others then return 'ERR ' || sqlstate || ' ' || sqlerrm;
end $$;
create function pg_temp.recon() returns text language sql as $$
  select pg_temp.try_as('authenticated', pg_temp.c('AD'), format('select public.cf_control_reconciliation(%L)::text', pg_temp.c('T')));
$$;
create function pg_temp.has_kind(p_kind text, p_payment uuid) returns text language sql as $$
  select (exists (select 1 from jsonb_array_elements(pg_temp.recon()::jsonb) e where e ->> 'kind' = p_kind and e ->> 'paymentId' = p_payment::text))::text;
$$;

-- Role gates -------------------------------------------------------------------
select pg_temp.chk('browser cannot call ' || f, pg_temp.try_as('authenticated', pg_temp.c('D'), format('select public.%s::text', f || a)), 'ERR 42501 permission denied%')
from (values
  ('ocpp_worker_payment_attach', format('(%L, gen_random_uuid(), %L, %L, null)', pg_temp.c('T'), 'ref_x', 'https://x.test/')),
  ('ocpp_worker_payment_event', format('(%L, %L, %L, %L, %L, 1, %L)', pg_temp.c('T'), 'sandbox', 'ev', 'paid', 'ref_x', 'PHP')),
  ('ocpp_worker_payment_sweep', format('(%L)', pg_temp.c('T'))),
  ('ocpp_worker_settlements_due', format('(%L, 5)', pg_temp.c('T'))),
  ('ocpp_worker_payment_settled', format('(%L, gen_random_uuid(), true, null)', pg_temp.c('T'))),
  ('ocpp_worker_refunds_due', format('(%L, 5)', pg_temp.c('T'))),
  ('ocpp_worker_refund_result', format('(%L, gen_random_uuid(), true, null, null)', pg_temp.c('T')))
) x(f, a);
select pg_temp.chk('Worker functions refuse a wrong token', pg_temp.try_as('anon', null, format('select public.ocpp_worker_payment_sweep(%L)::text', repeat('x', 40))), 'ERR 42501 forbidden%');
select pg_temp.chk('anon cannot call the admin refund', pg_temp.try_as('anon', null,
  format('select public.cf_admin_refund(%L, gen_random_uuid(), 1, %L, %L)::text', pg_temp.c('T'), 'reason', 'refund-key-0001')), 'ERR 42501 permission denied%');
select pg_temp.chk('browser cannot read gateways', pg_temp.try_as('authenticated', pg_temp.c('AD'), 'select count(*)::text from ocpp_private.payment_gateways'), 'ERR 42501 permission denied%');

-- Gateway selection ------------------------------------------------------------
select pg_temp.chk('seeded sandbox is disabled', (select enabled::text || '/' || mode || '/' || supports_hold::text from ocpp_private.payment_gateways where gateway = 'sandbox'), 'false/sandbox/false');
select pg_temp.chk('no enabled methods → empty list', pg_temp.try_as('anon', null, 'select public.cf_payment_methods()::text'), '[]');
select pg_temp.chk('disabled gateway: method refused', pg_temp.start('D', 'con-pt-1', 100, 'gcash', 'pay-key-000'), 'ERR 22023 this payment method is not available%');
select pg_temp.chk('unknown method refused', pg_temp.start('D', 'con-pt-1', 100, 'paypal', 'pay-key-001'), 'ERR 22023 this payment method is not available%');
update ocpp_private.payment_gateways set enabled = true where gateway = 'sandbox';
select pg_temp.chk('enabled methods list mode, no secrets', pg_temp.try_as('anon', null,
  $q$select string_agg((e ->> 'method') || ':' || (e ->> 'mode'), ',' order by e ->> 'method') from jsonb_array_elements(public.cf_payment_methods()) e$q$),
  'card:sandbox,gcash:sandbox,maya:sandbox,qrph:sandbox');
select pg_temp.chk('sandbox refused on a live charger', pg_temp.start('D2', 'con-pl-1', 100, 'gcash', 'pay-key-002'), 'ERR 55000 sandbox payments cannot be used on a live charger%');
insert into ocpp_private.payment_gateways (gateway, enabled, mode, methods, supports_hold) values ('livegw', true, 'live', array['card'], true);
update ocpp_private.payment_gateways set enabled = false where gateway = 'sandbox';
select pg_temp.chk('live gateway refused on CF-TEST', pg_temp.start('D', 'con-pt-1', 100, 'card', 'pay-key-003'), 'ERR 55000 live payment gateways cannot be used on test chargers%');
update ocpp_private.payment_gateways set enabled = true where gateway = 'sandbox';
select pg_temp.chk('limit bounds still apply', pg_temp.start('D', 'con-pt-1', 1500.01, 'gcash', 'pay-key-004'), 'ERR 22023 charging limit%');
select pg_temp.chk('refused starts left no rows', (select count(*)::text from public.payment_transactions where gateway is not null), '0');

-- S1: sandbox gcash on CF-TEST, paid → start → stop → settle (no hold: capture + unused prepayment refund)
insert into ctx select 'S1', pg_temp.start('D', 'con-pt-1', 100, 'gcash', 'pay-key-s1');
select pg_temp.chk('S1 created authorizing, DEMO, 15 min checkout', pg_temp.j('S1', 'created') || '/' || pg_temp.j('S1', 'state') || '/' || pg_temp.j('S1', 'isDemo') || '/' ||
  pg_temp.j('S1', 'gateway') || '/' || pg_temp.j('S1', 'amount') || '/' || ((pg_temp.j('S1', 'checkoutExpiresAt'))::timestamptz = now() + interval '15 minutes')::text,
  'true/authorizing/true/sandbox/100.00/true');
insert into ctx values ('P1', pg_temp.j('S1', 'paymentId')), ('ID1', pg_temp.j('S1', 'idTag'));
select pg_temp.chk('S1 payment pending, provider gcash', (select state || '/' || provider || '/' || is_demo::text from public.payment_transactions where id = pg_temp.c('P1')::uuid), 'pending/gcash/true');
select pg_temp.chk('S1 idTag not authorized while waiting for payment', pg_temp.w(format('select public.ocpp_worker_call($T, %L, %L, %L::jsonb) ->> %L', 'CF-TEST-PAY', 'authorize', jsonb_build_object('idTag', pg_temp.c('ID1')), 'status')), 'Invalid');
select pg_temp.chk('replay before attach: no checkout yet', coalesce(pg_temp.start('D', 'con-pt-1', 100, 'gcash', 'pay-key-s1')::jsonb ->> 'checkoutUrl', 'none'), 'none');
select pg_temp.chk('attach: bad reference refused', pg_temp.w(format('select public.ocpp_worker_payment_attach($T, %L, %L, %L, null)::text', pg_temp.c('P1'), 'bad ref!', 'https://w.test/pay')), 'ERR 22023%');
select pg_temp.chk('attach stores the checkout', pg_temp.w(format('select public.ocpp_worker_payment_attach($T, %L, %L, %L, null) ->> %L', pg_temp.c('P1'), 'sbx_ref_s1', 'https://w.test/pay/sandbox/sbx_ref_s1?sig=x', 'state')), 'pending');
select pg_temp.chk('replay returns the stored checkoutUrl, no second session', (pg_temp.start('D', 'con-pt-1', 100, 'gcash', 'pay-key-s1')::jsonb ->> 'checkoutUrl') || '/' ||
  (select count(*)::text from public.charging_sessions where user_id = pg_temp.c('D')::uuid), 'https://w.test/pay/sandbox/sbx_ref_s1?sig=x/1');
select pg_temp.chk('unknown reference writes nothing', pg_temp.event('ev-unknown', 'paid', 'sbx_nope', 100, 'PHP') || '/' || (select count(*)::text from public.webhook_events), '{"result": "unknown_payment"}/0');
select pg_temp.chk('S1 paid → start', (pg_temp.event('ev-s1-paid', 'paid', 'sbx_ref_s1', 100, 'PHP'))::jsonb - 'sessionId' - 'idTag' #>> '{}',
  '{"action": "start", "result": "start", "identity": "CF-TEST-PAY", "ocppConnectorId": 1}');
select pg_temp.chk('S1 session starting, payment authorized', (select cs.state || '/' || p.state from public.charging_sessions cs join public.payment_transactions p on p.id = cs.payment_transaction_id where p.id = pg_temp.c('P1')::uuid), 'starting/authorized');
select pg_temp.chk('duplicate event id → duplicate', pg_temp.event('ev-s1-paid', 'paid', 'sbx_ref_s1', 100, 'PHP'), '{"result": "duplicate"}');
select pg_temp.chk('second paid event → already_paid', pg_temp.event('ev-s1-paid-2', 'paid', 'sbx_ref_s1', 100, 'PHP')::jsonb ->> 'result', 'already_paid');
select pg_temp.chk('browser sees no webhook events (RLS, no policy)', pg_temp.try_as('authenticated', pg_temp.c('AD'), 'select count(*)::text from public.webhook_events'), '0');
select pg_temp.chk('event payload is sanitized', (select string_agg(k, ',' order by k) from public.webhook_events w, jsonb_object_keys(w.payload) k where w.event_id = 'ev-s1-paid'), 'amount,currency,paymentId,providerRef,type');
select pg_temp.chk('S1 charger starts', pg_temp.w(format('select public.ocpp_worker_call($T, %L, %L, %L::jsonb) ->> %L', 'CF-TEST-PAY', 'start',
  jsonb_build_object('idTag', pg_temp.c('ID1'), 'connectorId', 1, 'meterStart', 1000), 'status')), 'Accepted');
insert into ctx select 'TX1', (select ocpp_transaction_id from public.charging_sessions where payment_transaction_id = pg_temp.c('P1')::uuid);
select pg_temp.chk('S1 stop: completed at PHP 40', pg_temp.w(format('select public.ocpp_worker_call($T, %L, %L, %L::jsonb) ->> %L', 'CF-TEST-PAY', 'stop',
  jsonb_build_object('transactionId', pg_temp.c('TX1'), 'meterStop', 3000), 'costPhp')), '40.00');
select pg_temp.chk('no "not captured" alert for a gateway payment', (select count(*)::text from public.alerts where message like '%' || pg_temp.c('P1') || '%not captured%'), '0');
select pg_temp.chk('S1 settlement queued: 40 of 100', (select state || '/' || settle_amount || '/' || (settle_requested_at is not null)::text from public.payment_transactions where id = pg_temp.c('P1')::uuid), 'authorized/40.00/true');
select pg_temp.chk('queued < 1 h is not flagged', pg_temp.has_kind('completed_not_captured', pg_temp.c('P1')::uuid), 'false');
select pg_temp.chk('settlements_due claims S1', pg_temp.w($q$select (select e::text from jsonb_array_elements(public.ocpp_worker_settlements_due($T, 10)) e where e ->> 'gateway' = 'sandbox')$q$)::jsonb - 'paymentId' #>> '{}',
  '{"hold": 100.00, "amount": 40.00, "attempt": 1, "gateway": "sandbox", "providerRef": "sbx_ref_s1", "supportsHold": false}');
select pg_temp.chk('backoff: not due again at once', pg_temp.w('select jsonb_array_length(public.ocpp_worker_settlements_due($T, 10))::text'), '0');
select pg_temp.chk('settle failure kept, retry', pg_temp.w(format('select public.ocpp_worker_payment_settled($T, %L, false, %L) ->> %L', pg_temp.c('P1'), 'gateway timeout', 'retry')), 'true');
select pg_temp.chk('reconciliation: settlement_retrying', pg_temp.has_kind('settlement_retrying', pg_temp.c('P1')::uuid), 'true');
update public.payment_transactions set settle_last_attempt_at = now() - interval '3 minutes' where id = pg_temp.c('P1')::uuid;
select pg_temp.chk('due again after backoff (attempt 2)', pg_temp.w('select (public.ocpp_worker_settlements_due($T, 10) -> 0 ->> $$attempt$$)'), '2');
select pg_temp.chk('settled → captured, unused prepayment queued', pg_temp.w(format('select public.ocpp_worker_payment_settled($T, %L, true, null)::text', pg_temp.c('P1'))),
  '{"ok": true, "state": "captured", "unusedPrepayment": 60.00}');
select pg_temp.chk('S1 captured 40, refund row 60 unused_prepayment', (select p.state || '/' || p.captured_amount || '/' || r.amount || '/' || r.kind || '/' || r.state
  from public.payment_transactions p join public.refunds r on r.payment_id = p.id where p.id = pg_temp.c('P1')::uuid), 'captured/40.00/60.00/unused_prepayment/requested');
select pg_temp.chk('system audit for the capture', (select count(*)::text from public.audit_logs where actor_id = 'system' and action = 'payment.captured' and target = pg_temp.c('P1')), '1');
select pg_temp.chk('settled again is ignored', pg_temp.w(format('select public.ocpp_worker_payment_settled($T, %L, true, null) ->> %L', pg_temp.c('P1'), 'ignored')), 'true');
select pg_temp.chk('driver sees own refund rows', pg_temp.try_as('authenticated', pg_temp.c('D'), format('select count(*)::text from public.refunds where payment_id = %L', pg_temp.c('P1'))), '1');
select pg_temp.chk('other driver does not', pg_temp.try_as('authenticated', pg_temp.c('D2'), format('select count(*)::text from public.refunds where payment_id = %L', pg_temp.c('P1'))), '0');
insert into ctx select 'RD1', pg_temp.w('select public.ocpp_worker_refunds_due($T, 10)::text');
select pg_temp.chk('refunds_due: the prepayment refund', (pg_temp.c('RD1')::jsonb -> 0) - 'refundId' - 'paymentId' #>> '{}',
  '{"kind": "unused_prepayment", "amount": 60.00, "attempt": 1, "gateway": "sandbox", "providerRef": "sbx_ref_s1", "idempotencyKey": "prepay:' || pg_temp.c('P1') || '"}');
select pg_temp.chk('refund result ok, payment stays captured', pg_temp.w(format('select public.ocpp_worker_refund_result($T, %L, true, %L, null)::text', pg_temp.c('RD1')::jsonb -> 0 ->> 'refundId', 'sbx_rf_1')),
  '{"ok": true, "state": "succeeded", "paymentState": null}');

-- Admin refunds on S1 (captured 40) -----------------------------------------------
create function pg_temp.refund(p_who text, p_pay text, p_amount numeric, p_key text) returns text language sql as $$
  select pg_temp.try_as('authenticated', pg_temp.c(p_who), format('select public.cf_admin_refund(%L, %L, %s, %L, %L)::text', pg_temp.c('T'), p_pay, p_amount, 'Customer complaint', p_key));
$$;
select pg_temp.chk(x.who || ' cannot refund', pg_temp.refund(x.who, pg_temp.c('P1'), 1, 'refund-key-r0'), 'ERR 42501 administrators only%') from (values ('D'), ('OP')) x(who);
select pg_temp.chk('refund needs a reason', pg_temp.try_as('authenticated', pg_temp.c('AD'), format('select public.cf_admin_refund(%L, %L, 1, %L, %L)::text', pg_temp.c('T'), pg_temp.c('P1'), ' ', 'refund-key-r0')), 'ERR 22023%');
select pg_temp.chk('refund above captured refused', pg_temp.refund('AD', pg_temp.c('P1'), 40.01, 'refund-key-r0'), 'ERR 22023 refund exceeds the refundable amount (PHP 40.00)%');
select pg_temp.chk('zero refund refused', pg_temp.refund('AD', pg_temp.c('P1'), 0, 'refund-key-r0'), 'ERR 22023%');
insert into ctx select 'R1', pg_temp.refund('AD', pg_temp.c('P1'), 15, 'refund-key-r1');
select pg_temp.chk('gateway refund queued', pg_temp.j('R1', 'created') || '/' || pg_temp.j('R1', 'state') || '/' || pg_temp.j('R1', 'paymentState'), 'true/requested/captured');
select pg_temp.chk('replay returns the same refund', ((pg_temp.refund('AD', pg_temp.c('P1'), 15, 'refund-key-r1')::jsonb ->> 'refundId') = pg_temp.j('R1', 'refundId'))::text, 'true');
select pg_temp.chk('key reused for another payment refused', pg_temp.refund('AD', gen_random_uuid()::text, 15, 'refund-key-r1'), 'ERR 22023 idempotency key already used%');
insert into ctx select 'R2', pg_temp.refund('AD', pg_temp.c('P1'), 25, 'refund-key-r2');
select pg_temp.chk('requested refunds count against the bound', pg_temp.refund('AD', pg_temp.c('P1'), 0.01, 'refund-key-r3'), 'ERR 22023 refund exceeds the refundable amount (PHP 0.00)%');
select pg_temp.chk('refund audited with the admin', (select count(*)::text from public.audit_logs where action = 'payment.refund' and target = pg_temp.c('P1') and actor_id = pg_temp.c('AD')), '2');
select pg_temp.chk('refunds_due: two admin refunds', pg_temp.w($q$select string_agg(e ->> 'amount', ',' order by (e ->> 'amount')::numeric) from jsonb_array_elements(public.ocpp_worker_refunds_due($T, 10)) e$q$), '15.00,25.00');
select pg_temp.chk('R1 succeeded → partially_refunded', pg_temp.w(format('select public.ocpp_worker_refund_result($T, %L, true, %L, null) ->> %L', pg_temp.j('R1', 'refundId'), 'sbx_rf_r1', 'paymentState')), 'partially_refunded');
select pg_temp.chk('R2 failure retries', pg_temp.w(format('select public.ocpp_worker_refund_result($T, %L, false, null, %L) ->> %L', pg_temp.j('R2', 'refundId'), 'declined', 'state')), 'processing');
update public.refunds set attempts = 10 where id = pg_temp.j('R2', 'refundId')::uuid;
select pg_temp.chk('R2 10th failure → failed', pg_temp.w(format('select public.ocpp_worker_refund_result($T, %L, false, null, %L) ->> %L', pg_temp.j('R2', 'refundId'), 'declined', 'state')), 'failed');
select pg_temp.chk('critical alert for the failed refund', (select count(*)::text from public.alerts where severity = 'critical' and message like 'Refund ' || pg_temp.j('R2', 'refundId') || '%failed after 10 attempts%'), '1');
select pg_temp.chk('reconciliation: refund_failed', pg_temp.has_kind('refund_failed', pg_temp.c('P1')::uuid), 'true');
select pg_temp.chk('failed refund frees the bound', pg_temp.refund('AD', pg_temp.c('P1'), 25.01, 'refund-key-r4'), 'ERR 22023 refund exceeds the refundable amount (PHP 25.00)%');
insert into ctx select 'R4', pg_temp.refund('AD', pg_temp.c('P1'), 25, 'refund-key-r4');
select pg_temp.chk('R4 succeeded → refunded', pg_temp.w(format('select public.ocpp_worker_refund_result($T, %L, true, %L, null) ->> %L',
  (select id::text from public.refunds where idempotency_key = 'admin:refund-key-r4'), 'sbx_rf_r4', 'paymentState')), 'refunded');
select pg_temp.chk('refunded payment cannot be refunded again', pg_temp.refund('AD', pg_temp.c('P1'), 1, 'refund-key-r5'), 'ERR 55000 only captured payments%');
update public.refunds set created_at = now() - interval '25 hours', state = 'requested' where idempotency_key = 'admin:refund-key-r1';
select pg_temp.chk('reconciliation: refund_pending_over_24h', pg_temp.has_kind('refund_pending_over_24h', pg_temp.c('P1')::uuid), 'true');
update public.refunds set created_at = now(), state = 'succeeded' where idempotency_key = 'admin:refund-key-r1';
select pg_temp.chk('payments view: refunds listed, no provider ref or checkout URL', pg_temp.try_as('authenticated', pg_temp.c('AD'),
  format($q$select ((e -> 'refunds') @? '$[*] ? (@.kind == "unused_prepayment")' and not (e ? 'provider_ref') and not (e ? 'checkout_url') and (e ->> 'refundable') = '0')::text
            from jsonb_array_elements(public.cf_control_payments(%L)) e where e ->> 'id' = %L$q$, pg_temp.c('T'), pg_temp.c('P1'))), 'true');

-- S2: cancelled while waiting for payment, then paid late → full refund through void + prepayment
insert into ctx select 'S2', pg_temp.start('D', 'con-pt-2', 80, 'maya', 'pay-key-s2');
insert into ctx values ('P2', pg_temp.j('S2', 'paymentId'));
select pg_temp.w(format('select public.ocpp_worker_payment_attach($T, %L, %L, %L, null)::text', pg_temp.c('P2'), 'sbx_ref_s2', 'https://w.test/pay/sandbox/sbx_ref_s2'));
select pg_temp.chk('other driver cannot cancel', pg_temp.try_as('authenticated', pg_temp.c('D2'), format('select public.cf_session_stop(%L, %L)::text', pg_temp.c('T'), pg_temp.j('S2', 'sessionId'))), 'ERR P0002%');
select pg_temp.chk('authorizing session can be cancelled', pg_temp.try_as('authenticated', pg_temp.c('D'), format('select public.cf_session_stop(%L, %L) ->> %L', pg_temp.c('T'), pg_temp.j('S2', 'sessionId'), 'action')), 'cancelled');
select pg_temp.chk('cancel leaves the unpaid payment pending', (select state::text || '/' || (settle_requested_at is null)::text from public.payment_transactions where id = pg_temp.c('P2')::uuid), 'pending/true');
select pg_temp.chk('late paid after cancel → refund', pg_temp.event('ev-s2-paid', 'paid', 'sbx_ref_s2', 80, 'PHP'), '{"result": "refund"}');
select pg_temp.chk('S2 authorized with settle 0, session stays cancelled', (select p.state || '/' || p.settle_amount || '/' || cs.state from public.payment_transactions p join public.charging_sessions cs on cs.id = p.session_id where p.id = pg_temp.c('P2')::uuid), 'authorized/0.00/cancelled');
select pg_temp.chk('S2 void + full prepayment refund', (pg_temp.w(format('select public.ocpp_worker_settlements_due($T, 10)::text || public.ocpp_worker_payment_settled($T, %L, true, null)::text', pg_temp.c('P2'))) like '%"amount": 0.00%{"ok": true, "state": "voided", "unusedPrepayment": 80.00}')::text, 'true');
select pg_temp.chk('S2 refund row 80', (select amount::text || '/' || kind from public.refunds where payment_id = pg_temp.c('P2')::uuid), '80.00/unused_prepayment');
select pg_temp.chk('admin cannot refund a voided payment', pg_temp.refund('AD', pg_temp.c('P2'), 1, 'refund-key-s2'), 'ERR 55000%');

-- S3: amount and currency mismatch → review, no start
insert into ctx select 'S3', pg_temp.start('D', 'con-pt-3', 120, 'card', 'pay-key-s3');
insert into ctx values ('P3', pg_temp.j('S3', 'paymentId'));
select pg_temp.w(format('select public.ocpp_worker_payment_attach($T, %L, %L, %L, null)::text', pg_temp.c('P3'), 'sbx_ref_s3', 'https://w.test/pay/sandbox/sbx_ref_s3'));
select pg_temp.chk('amount mismatch → review', pg_temp.event('ev-s3-a', 'paid', 'sbx_ref_s3', 119.99, 'PHP'), '{"result": "review"}');
select pg_temp.chk('currency mismatch → review', pg_temp.event('ev-s3-b', 'paid', 'sbx_ref_s3', 120, 'USD'), '{"result": "review"}');
select pg_temp.chk('S3 not started, payment still pending with a note', (select cs.state || '/' || p.state || '/' || (p.review_note like 'Paid USD 120.00; expected PHP 120.00%')::text
  from public.payment_transactions p join public.charging_sessions cs on cs.id = p.session_id where p.id = pg_temp.c('P3')::uuid), 'authorizing/pending/true');
select pg_temp.chk('two critical mismatch alerts', (select count(*)::text from public.alerts where severity = 'critical' and message like 'Payment ' || pg_temp.c('P3') || ' amount mismatch%'), '2');
select pg_temp.chk('reconciliation: payment_review', pg_temp.has_kind('payment_review', pg_temp.c('P3')::uuid), 'true');
update public.payment_transactions set checkout_expires_at = now() - interval '2 hours' where id = pg_temp.c('P3')::uuid;
select pg_temp.chk('reconciliation: checkout_pending_expired', pg_temp.has_kind('checkout_pending_expired', pg_temp.c('P3')::uuid), 'true');

-- S4: failed → paid after failure
insert into ctx select 'S4', pg_temp.start('D', 'con-pt-4', 60, 'qrph', 'pay-key-s4');
insert into ctx values ('P4', pg_temp.j('S4', 'paymentId'));
select pg_temp.w(format('select public.ocpp_worker_payment_attach($T, %L, %L, %L, null)::text', pg_temp.c('P4'), 'sbx_ref_s4', 'https://w.test/pay/sandbox/sbx_ref_s4'));
select pg_temp.chk('failed event → failed', pg_temp.event('ev-s4-f', 'failed', 'sbx_ref_s4', 60, 'PHP'), '{"result": "failed"}');
select pg_temp.chk('S4 payment failed, session cancelled', (select p.state || '/' || cs.state from public.payment_transactions p join public.charging_sessions cs on cs.id = p.session_id where p.id = pg_temp.c('P4')::uuid), 'failed/cancelled');
select pg_temp.chk('replay after failure: no checkout', coalesce(pg_temp.start('D', 'con-pt-4', 60, 'qrph', 'pay-key-s4')::jsonb ->> 'checkoutUrl', 'none'), 'none');
select pg_temp.chk('wrong amount after failure → a person, stays failed', pg_temp.event('ev-s4-w', 'paid', 'sbx_ref_s4', 59, 'PHP') || '/' || (select state::text from public.payment_transactions where id = pg_temp.c('P4')::uuid),
  '{"result": "paid_after_failure"}/failed');
select pg_temp.chk('critical "paid after failure" alert', (select count(*)::text from public.alerts where severity = 'critical' and message like 'Payment ' || pg_temp.c('P4') || ' was paid after failure%dashboard.'), '1');
select pg_temp.chk('reconciliation: paid_after_failure', pg_temp.has_kind('paid_after_failure', pg_temp.c('P4')::uuid), 'true');
select pg_temp.chk('paid after failure: returned', pg_temp.event('ev-s4-p', 'paid', 'sbx_ref_s4', 60, 'PHP'), '{"result": "refund"}');
select pg_temp.chk('paid after failure → all of it goes back, nothing starts',
  (select p.state || '/' || p.settle_amount || '/' || cs.state || '/' || cs.error from public.payment_transactions p join public.charging_sessions cs on cs.id = p.session_id where p.id = pg_temp.c('P4')::uuid),
  'authorized/0.00/cancelled/Your payment arrived too late to start charging. It is being returned in full.');
select pg_temp.chk('no longer in reconciliation', pg_temp.has_kind('paid_after_failure', pg_temp.c('P4')::uuid), 'false');
select pg_temp.chk('a second paid event changes nothing', pg_temp.event('ev-s4-q', 'paid', 'sbx_ref_s4', 60, 'PHP'), '{"state": "authorized", "result": "already_paid"}');
select pg_temp.chk('settled with 0: voided', pg_temp.w(format('select (public.ocpp_worker_payment_settled($T, %L, true, null) ->> ''state'')', pg_temp.c('P4'))), 'voided');
select pg_temp.chk('the full PHP 60 queued once',
  (select count(*) || '/' || sum(amount) || '/' || min(kind) from public.refunds where payment_id = pg_temp.c('P4')::uuid), '1/60.00/unused_prepayment');
select pg_temp.chk('a failed payment cannot be reopened to keep money', pg_temp.reopen(5), 'ERR P0001 invalid payment transition failed -> authorized');
select pg_temp.chk('other event type is recorded and ignored', pg_temp.event('ev-s4-o', 'other', 'sbx_ref_s4', 60, 'PHP'), '{"result": "ignored"}');

-- 0030: the Worker stopped after the payment was recorded and before the charger was asked --------
insert into ctx select 'S30', pg_temp.start('D', 'con-pt-4', 60, 'qrph', 'pay-key-s30');
insert into ctx values ('P30', pg_temp.j('S30', 'paymentId'));
select pg_temp.w(format('select public.ocpp_worker_payment_attach($T, %L, %L, %L, null)::text', pg_temp.c('P30'), 'sbx_ref_s30', 'https://w.test/pay/sandbox/sbx_ref_s30'));
select pg_temp.chk('0030: paid, waiting for the charger', pg_temp.event('ev-s30', 'paid', 'sbx_ref_s30', 60, 'PHP')::jsonb ->> 'result', 'start');
select pg_temp.w('select public.ocpp_worker_payment_sweep($T)::text');
select pg_temp.chk('0030: a start in progress is left alone', (select state::text from public.charging_sessions where payment_transaction_id = pg_temp.c('P30')::uuid), 'starting');
set local session_replication_role = replica;
update public.payment_transactions set updated_at = now() - interval '6 minutes' where id = pg_temp.c('P30')::uuid;
update public.charging_sessions set created_at = now() - interval '6 minutes' where payment_transaction_id = pg_temp.c('P30')::uuid;
set local session_replication_role = origin;
select pg_temp.w('select public.ocpp_worker_payment_sweep($T)::text');
select pg_temp.chk('0030: after 5 minutes it fails and all the money is queued to go back',
  (select cs.state || '/' || p.settle_amount || '/' || (p.settle_requested_at is not null) from public.payment_transactions p join public.charging_sessions cs on cs.id = p.session_id where p.id = pg_temp.c('P30')::uuid), 'failed/0.00/true');

-- S5: expiry sweep, then late paid inside the 30-minute window → refund; S6: failed 30 min after expiry
insert into ctx select 'S5', pg_temp.start('D', 'con-pt-4', 70, 'gcash', 'pay-key-s5');
insert into ctx values ('P5', pg_temp.j('S5', 'paymentId'));
select pg_temp.w(format('select public.ocpp_worker_payment_attach($T, %L, %L, %L, null)::text', pg_temp.c('P5'), 'sbx_ref_s5', 'https://w.test/pay/sandbox/sbx_ref_s5'));
update public.payment_transactions set checkout_expires_at = now() - interval '1 minute' where id = pg_temp.c('P5')::uuid;
update public.payment_transactions set checkout_expires_at = now() + interval '10 minutes' where id = pg_temp.c('P3')::uuid;
select pg_temp.chk('sweep cancels the expired session only', pg_temp.w('select public.ocpp_worker_payment_sweep($T)::text'), '{"stuck": 0, "failed": 0, "cancelled": 1}');
select pg_temp.chk('S5 cancelled, payment still pending', (select cs.state || '/' || p.state from public.payment_transactions p join public.charging_sessions cs on cs.id = p.session_id where p.id = pg_temp.c('P5')::uuid), 'cancelled/pending');
select pg_temp.chk('late paid within 30 min → refund', pg_temp.event('ev-s5-p', 'paid', 'sbx_ref_s5', 70, 'PHP'), '{"result": "refund"}');
insert into ctx select 'S6', pg_temp.start('D', 'con-pt-4', 50, 'gcash', 'pay-key-s6');
insert into ctx values ('P6', pg_temp.j('S6', 'paymentId'));
update public.payment_transactions set checkout_expires_at = now() - interval '31 minutes' where id = pg_temp.c('P6')::uuid;
select pg_temp.chk('sweep fails pending 30 min after expiry', pg_temp.w('select public.ocpp_worker_payment_sweep($T)::text'), '{"stuck": 0, "failed": 1, "cancelled": 1}');
select pg_temp.chk('S6 failed and cancelled', (select p.state || '/' || cs.state from public.payment_transactions p join public.charging_sessions cs on cs.id = p.session_id where p.id = pg_temp.c('P6')::uuid), 'failed/cancelled');

-- S7: adapter missing → payment failed, session cancelled
insert into ctx select 'S7', pg_temp.start('D', 'con-pt-1', 30, 'gcash', 'pay-key-s7');
select pg_temp.chk('attach error fails the payment', pg_temp.w(format('select public.ocpp_worker_payment_attach($T, %L, null, null, %L) ->> %L', pg_temp.j('S7', 'paymentId'), 'no adapter for gateway sandbox', 'state')), 'failed');
select pg_temp.chk('S7 session cancelled', (select state::text from public.charging_sessions where id = pg_temp.j('S7', 'sessionId')::uuid), 'cancelled');

-- Demo payment: captured at stop, admin refund is immediate
insert into ctx select 'S8', pg_temp.start('D', 'con-pt-1', 50, 'demo', 'pay-key-s8');
select pg_temp.chk('demo still starts at once', pg_temp.j('S8', 'state'), 'starting');
select pg_temp.w(format('select public.ocpp_worker_call($T, %L, %L, %L::jsonb)::text', 'CF-TEST-PAY', 'start', jsonb_build_object('idTag', pg_temp.j('S8', 'idTag'), 'connectorId', 1, 'meterStart', 0)));
select pg_temp.w(format('select public.ocpp_worker_call($T, %L, %L, %L::jsonb)::text', 'CF-TEST-PAY', 'stop',
  jsonb_build_object('transactionId', (select ocpp_transaction_id from public.charging_sessions where id = pg_temp.j('S8', 'sessionId')::uuid), 'meterStop', 1000)));
insert into ctx select 'P8', (select payment_transaction_id::text from public.charging_sessions where id = pg_temp.j('S8', 'sessionId')::uuid);
select pg_temp.chk('demo captured 20 at stop', (select state || '/' || captured_amount from public.payment_transactions where id = pg_temp.c('P8')::uuid), 'captured/20.00');
select pg_temp.chk('demo refund is immediate', pg_temp.refund('AD', pg_temp.c('P8'), 5, 'refund-key-d1')::jsonb - 'refundId' #>> '{}',
  '{"state": "succeeded", "amount": 5.00, "isDemo": true, "created": true, "paymentState": "partially_refunded"}');
select pg_temp.chk('demo refund in full → refunded', pg_temp.refund('AD', pg_temp.c('P8'), 15, 'refund-key-d2')::jsonb ->> 'paymentState', 'refunded');
select pg_temp.chk('demo refunds never reach the job', pg_temp.w(format('select (public.ocpp_worker_refunds_due($T, 50)::text like %L)::text', '%' || pg_temp.c('P8') || '%')), 'false');

-- Live gateway with holds on a live charger: capture without prepayment refund; give-up alert
insert into ctx select 'S9', pg_temp.start('D2', 'con-pl-1', 200, 'card', 'pay-key-s9');
select pg_temp.chk('live gateway: not DEMO', pg_temp.j('S9', 'gateway') || '/' || pg_temp.j('S9', 'isDemo'), 'livegw/false');
insert into ctx values ('P9', pg_temp.j('S9', 'paymentId'));
select pg_temp.w(format('select public.ocpp_worker_payment_attach($T, %L, %L, %L, null)::text', pg_temp.c('P9'), 'lv_ref_s9', 'https://pay.example/checkout/lv_ref_s9'));
select pg_temp.chk('live paid → start', pg_temp.w(format('select public.ocpp_worker_payment_event($T, %L, %L, %L, %L, 200, %L) ->> %L', 'livegw', 'lv-ev-1', 'paid', 'lv_ref_s9', 'PHP', 'identity')), 'CP-PAY-LIVE');
select pg_temp.w(format('select public.ocpp_worker_call($T, %L, %L, %L::jsonb)::text', 'CP-PAY-LIVE', 'start', jsonb_build_object('idTag', pg_temp.j('S9', 'idTag'), 'connectorId', 1, 'meterStart', 500)));
select pg_temp.w(format('select public.ocpp_worker_call($T, %L, %L, %L::jsonb)::text', 'CP-PAY-LIVE', 'stop',
  jsonb_build_object('transactionId', (select ocpp_transaction_id from public.charging_sessions where id = pg_temp.j('S9', 'sessionId')::uuid), 'meterStop', 4500)));
select pg_temp.chk('S9 hold settles 100 of 200', pg_temp.w(format('select (select e ->> %L from jsonb_array_elements(public.ocpp_worker_settlements_due($T, 10)) e where e ->> %L = %L)', 'amount', 'paymentId', pg_temp.c('P9'))), '100.00');
select pg_temp.chk('S9 captured, no prepayment refund', pg_temp.w(format('select public.ocpp_worker_payment_settled($T, %L, true, null)::text', pg_temp.c('P9'))) || '/' ||
  (select count(*)::text from public.refunds where payment_id = pg_temp.c('P9')::uuid), '{"ok": true, "state": "captured", "unusedPrepayment": 0}/0');
update ocpp_private.billing_settings set allow_demo_on_live = true;
insert into ctx select 'S10', pg_temp.start('D2', 'con-pl-2', 40, 'gcash', 'pay-key-s10');
select pg_temp.chk('allow_demo_on_live: sandbox on a live charger', pg_temp.j('S10', 'gateway') || '/' || pg_temp.j('S10', 'isDemo'), 'sandbox/true');
update ocpp_private.billing_settings set allow_demo_on_live = false;
select pg_temp.try_as('authenticated', pg_temp.c('D2'), format('select public.cf_session_stop(%L, %L)::text', pg_temp.c('T'), pg_temp.j('S10', 'sessionId')));
insert into ctx select 'S11', pg_temp.start('D2', 'con-pl-2', 40, 'card', 'pay-key-s11');
insert into ctx values ('P11', pg_temp.j('S11', 'paymentId'));
select pg_temp.w(format('select public.ocpp_worker_payment_attach($T, %L, %L, %L, null)::text', pg_temp.c('P11'), 'lv_ref_s11', 'https://pay.example/checkout/lv_ref_s11'));
select pg_temp.w(format('select public.ocpp_worker_payment_event($T, %L, %L, %L, %L, 40, %L)::text', 'livegw', 'lv-ev-2', 'paid', 'lv_ref_s11', 'PHP'));
select pg_temp.try_as('authenticated', pg_temp.c('D2'), format('select public.cf_session_stop(%L, %L)::text', pg_temp.c('T'), pg_temp.j('S11', 'sessionId')));
select pg_temp.chk('cancel while starting queues a void', (select settle_amount::text from public.payment_transactions where id = pg_temp.c('P11')::uuid), '0.00');
update public.payment_transactions set settle_attempts = 9, settle_last_attempt_at = now() - interval '7 hours' where id = pg_temp.c('P11')::uuid;
select pg_temp.chk('10th attempt claimed', pg_temp.w(format('select (select e ->> %L from jsonb_array_elements(public.ocpp_worker_settlements_due($T, 10)) e where e ->> %L = %L)', 'attempt', 'paymentId', pg_temp.c('P11'))), '10');
select pg_temp.chk('10th failure: no more retries', pg_temp.w(format('select public.ocpp_worker_payment_settled($T, %L, false, %L) ->> %L', pg_temp.c('P11'), 'no adapter for gateway livegw', 'retry')), 'false');
select pg_temp.chk('critical give-up alert', (select count(*)::text from public.alerts where severity = 'critical' and message like 'Payment ' || pg_temp.c('P11') || ' could not be settled after 10 attempts%'), '1');
update public.payment_transactions set settle_last_attempt_at = now() - interval '7 hours' where id = pg_temp.c('P11')::uuid;
select pg_temp.chk('given-up settlement is not claimed again', pg_temp.w(format('select (public.ocpp_worker_settlements_due($T, 10)::text like %L)::text', '%' || pg_temp.c('P11') || '%')), 'false');
select pg_temp.chk('S11 not flagged within 1 h of queueing', pg_temp.has_kind('failed_session_hold_not_voided', pg_temp.c('P11')::uuid), 'false');
update public.payment_transactions set settle_requested_at = now() - interval '2 hours' where id = pg_temp.c('P11')::uuid;
select pg_temp.chk('S11 hold not voided is flagged after 1 h', pg_temp.has_kind('failed_session_hold_not_voided', pg_temp.c('P11')::uuid), 'true');

\ir report.psql
rollback;

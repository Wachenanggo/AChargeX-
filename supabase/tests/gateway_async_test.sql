-- 0026: refunds the gateway finishes later, claim links, re-issuing, gateway checks and fees.
-- One transaction, rolled back. Run through supabase/tests/sql_check.sh.
\set ON_ERROR_STOP 1
begin;
\ir helpers.psql

insert into ctx values ('T', 'tttttttttttttttttttttttttttttttttttttttt'),
  ('D',  'd0000000-0000-0000-0000-000000000026'), ('D2', 'd0000000-0000-0000-0000-000000000027'),
  ('OP', 'c0000000-0000-0000-0000-000000000026'), ('AD', 'e0000000-0000-0000-0000-000000000026');
insert into auth.users (id, email) select v::uuid, k || '@async.test.ph' from ctx where k in ('D','D2','OP','AD');
update public.profiles set role = 'operator' where id = pg_temp.c('OP')::uuid;
update public.profiles set role = 'admin' where id = pg_temp.c('AD')::uuid;

create function pg_temp.w(p_fn text, p_args text) returns text language sql as $$
  select pg_temp.try_as('anon', null, format('select public.%s(%L%s)::text', p_fn, pg_temp.c('T'), case when p_args = '' then '' else ', ' || p_args end));
$$;
create function pg_temp.u(p_who text, p_fn text, p_args text) returns text language sql as $$
  select pg_temp.try_as('authenticated', pg_temp.c(p_who), format('select public.%s(%L%s)::text', p_fn, pg_temp.c('T'), case when p_args = '' then '' else ', ' || p_args end));
$$;
create function pg_temp.r(p_k text) returns text language sql as $$
  select state || '/' || attempts || '/' || coalesce(provider_ref, '-') || '/' || idempotency_key from public.refunds where id = pg_temp.c(p_k)::uuid;
$$;
-- A payment in a given state, moved there through the allowed transitions.
create function pg_temp.mkpay(p_k text, p_gateway text, p_state text, p_age interval) returns void language plpgsql as $$
declare v uuid := gen_random_uuid(); st text;
begin
  insert into ctx values (p_k, v::text);
  insert into public.payment_transactions (id, user_id, provider, state, hold_amount, idempotency_key, is_demo, gateway, provider_ref, checkout_expires_at, created_at)
  values (v, pg_temp.c('D')::uuid, 'qrph', 'created', 100, 'k-' || v, true, p_gateway, 'cs_' || p_k, now() - p_age + interval '15 minutes', now() - p_age);
  foreach st in array case p_state when 'pending' then array['pending'] when 'captured' then array['pending','authorized','captured'] else array['pending','authorized','voided'] end loop
    update public.payment_transactions set state = st::public.payment_state, captured_amount = case st when 'captured' then 40 when 'voided' then 0 end where id = v;
  end loop;
end $$;

select pg_temp.chk('PayMongo rows seeded, disabled, prepaid; test keys are sandbox', (select string_agg(gateway || ':' || mode || ':' || enabled || ':' || supports_hold, ',' order by gateway)
  from ocpp_private.payment_gateways where gateway like 'paymongo%'), 'paymongo:live:false:false,paymongo_test:sandbox:false:false');

-- Gates --------------------------------------------------------------------------
select pg_temp.chk('browser cannot call ' || f, pg_temp.u('AD', f, a), 'ERR 42501 permission denied%') from (values
  ('ocpp_worker_refund_accepted', 'gen_random_uuid(), ''ref_1'', null, null'), ('ocpp_worker_refunds_pending', '5'),
  ('ocpp_worker_refund_final', 'gen_random_uuid(), true, null'), ('ocpp_worker_gateway_checks', '5'),
  ('ocpp_worker_gateway_report', 'gen_random_uuid(), 1, 1')) x(f, a);
select pg_temp.chk('nobody reads the claims table', pg_temp.try_as('authenticated', pg_temp.c('AD'), 'select count(*)::text from ocpp_private.refund_claims'), 'ERR 42501%');
select pg_temp.chk('anon cannot list claims', pg_temp.w('cf_refund_claims', ''), 'ERR 42501 permission denied%');

-- Accepted, claimed by the customer, succeeded ------------------------------------------
select pg_temp.mkpay('P1', 'paymongo_test', 'captured', interval '1 hour');
insert into ctx values ('R1', gen_random_uuid()::text);
insert into public.refunds (id, payment_id, amount, state, kind, idempotency_key) values (pg_temp.c('R1')::uuid, pg_temp.c('P1')::uuid, 60, 'requested', 'unused_prepayment', 'prepay:P1');
select pg_temp.chk('refund is due once', jsonb_array_length(pg_temp.w('ocpp_worker_refunds_due', '5')::jsonb)::text, '1');
select pg_temp.chk('a claim link must be https', pg_temp.w('ocpp_worker_refund_accepted', format('%L, ''ref_p1'', ''javascript:x'', now() + interval ''3 days''', pg_temp.c('R1'))), 'ERR 23514%');
select pg_temp.chk('a claim link needs an expiry', pg_temp.w('ocpp_worker_refund_accepted', format('%L, ''ref_p1'', ''https://pay.test/c/1'', null', pg_temp.c('R1'))), 'ERR 22023%');
select pg_temp.chk('accepted with a claim link', pg_temp.w('ocpp_worker_refund_accepted', format('%L, ''ref_p1'', ''https://pay.test/c/1'', now() + interval ''3 days''', pg_temp.c('R1'))), '{"ok": true, "state": "processing"}');
select pg_temp.chk('accepted twice changes nothing', pg_temp.w('ocpp_worker_refund_accepted', format('%L, ''ref_other'', null, null', pg_temp.c('R1')))::jsonb ->> 'ignored', 'true');
update public.refunds set last_attempt_at = now() - interval '1 day' where id = pg_temp.c('R1')::uuid;
select pg_temp.chk('an accepted refund is never sent again', pg_temp.w('ocpp_worker_refunds_due', '5'), '[]');
select pg_temp.chk('the customer sees the link', pg_temp.u('D', 'cf_refund_claims', '')::jsonb -> 0 ->> 'url', 'https://pay.test/c/1');
select pg_temp.chk('another customer does not', pg_temp.u('D2', 'cf_refund_claims', ''), '[]');
select pg_temp.chk('an admin does not', pg_temp.u('AD', 'cf_refund_claims', ''), '[]');
select pg_temp.chk('Control sees that a claim waits, without the link', ((pg_temp.u('AD', 'cf_control_payments', '')::jsonb -> 0 -> 'refunds' -> 0 ->> 'claimExpiresAt') is not null)::text
  || '/' || (pg_temp.u('AD', 'cf_control_payments', '') like '%pay.test%')::text, 'true/false');
select pg_temp.chk('one notification, without the link', (select count(*) || '/' || bool_or(data::text like '%pay.test%') from public.notifications where event = 'refund_claim'), '1/false');
select pg_temp.chk('not asked again within 10 minutes', pg_temp.w('ocpp_worker_refunds_pending', '5'), '[]');
update public.refunds set checked_at = now() - interval '11 minutes' where id = pg_temp.c('R1')::uuid;
select pg_temp.chk('then asked about, with the refund reference', pg_temp.w('ocpp_worker_refunds_pending', '5')::jsonb -> 0 ->> 'refundRef', 'ref_p1');
select pg_temp.chk('final: succeeded', pg_temp.w('ocpp_worker_refund_final', format('%L, true, null', pg_temp.c('R1')))::jsonb ->> 'state', 'succeeded');
select pg_temp.chk('reference kept, claim removed', pg_temp.r('R1') || '/' || (select count(*) from ocpp_private.refund_claims), 'succeeded/1/ref_p1/prepay:P1/0');
select pg_temp.chk('final twice changes nothing', pg_temp.w('ocpp_worker_refund_final', format('%L, false, ''x''', pg_temp.c('R1')))::jsonb ->> 'state', 'succeeded');

-- Not claimed → failed → sent again with a new key ------------------------------------------
insert into ctx values ('R2', gen_random_uuid()::text);
insert into public.refunds (id, payment_id, amount, state, kind, idempotency_key) values (pg_temp.c('R2')::uuid, pg_temp.c('P1')::uuid, 30, 'requested', 'refund', 'admin:key-2');
select pg_temp.w('ocpp_worker_refund_accepted', format('%L, ''ref_p2'', ''https://pay.test/c/2'', now() + interval ''3 days''', pg_temp.c('R2'))) \gset x_
select pg_temp.chk('not claimed: failed', pg_temp.w('ocpp_worker_refund_final', format('%L, false, ''not claimed''', pg_temp.c('R2')))::jsonb ->> 'state', 'failed');
select pg_temp.chk('an alert says the customer is still owed', (select count(*)::text from public.alerts where message like '%still owed%'), '1');
select pg_temp.chk('operator cannot re-issue', pg_temp.u('OP', 'cf_admin_refund_retry', format('%L, ''again'', true', pg_temp.c('R2'))), 'ERR 42501%');
select pg_temp.chk('a reason is required', pg_temp.u('AD', 'cf_admin_refund_retry', format('%L, ''x'', true', pg_temp.c('R2'))), 'ERR 22023%');
select pg_temp.chk('the gateway said it failed: no extra check', pg_temp.u('AD', 'cf_admin_refund_retry', format('%L, ''customer asked'', false', pg_temp.c('R2')))::jsonb ->> 'state', 'requested');
select pg_temp.chk('new key, attempts and reference reset', pg_temp.r('R2'), 'requested/0/-/admin:key-2#1');
select pg_temp.chk('an open refund cannot be re-issued', pg_temp.u('AD', 'cf_admin_refund_retry', format('%L, ''again'', true', pg_temp.c('R2'))), 'ERR 55000%');
update public.refunds set state = 'failed', attempts = 10, gateway_failed = false where id = pg_temp.c('R2')::uuid;
select pg_temp.chk('ran out of attempts: must check the gateway first', pg_temp.u('AD', 'cf_admin_refund_retry', format('%L, ''again'', false', pg_temp.c('R2'))), 'ERR 55000 check at the gateway%');
insert into public.refunds (payment_id, amount, state, kind, idempotency_key) values (pg_temp.c('P1')::uuid, 20, 'succeeded', 'refund', 'admin:key-3');
select pg_temp.chk('re-issue cannot exceed what is left (40 captured, 20 refunded, 30 asked)', pg_temp.u('AD', 'cf_admin_refund_retry', format('%L, ''again'', true', pg_temp.c('R2'))), 'ERR 22023 refund exceeds%');
update public.refunds set amount = 20 where id = pg_temp.c('R2')::uuid;
select pg_temp.chk('checked: second re-issue, second key', pg_temp.u('AD', 'cf_admin_refund_retry', format('%L, ''again'', true', pg_temp.c('R2')))::jsonb ->> 'state' || '/' || pg_temp.r('R2'), 'requested/requested/0/-/admin:key-2#2');

-- Asking the gateway -----------------------------------------------------------------
select pg_temp.mkpay('NEW', 'paymongo_test', 'pending', interval '1 minute');
select pg_temp.mkpay('OPEN', 'paymongo_test', 'pending', interval '5 minutes');
select pg_temp.mkpay('LATE', 'paymongo_test', 'pending', interval '20 minutes');
select pg_temp.mkpay('SBX', 'sandbox', 'pending', interval '20 minutes');
select pg_temp.mkpay('OLD', 'paymongo_test', 'voided', interval '8 days');
insert into ctx values ('Q', pg_temp.w('ocpp_worker_gateway_checks', '10'));
select pg_temp.chk('asks about open, overdue and fee-less payments; not new, sandbox or old ones',
  (select string_agg((e ->> 'providerRef') || ':' || (e ->> 'open') || ':' || (e ->> 'overdue'), ',' order by e ->> 'providerRef') from jsonb_array_elements(pg_temp.c('Q')::jsonb) e),
  'cs_LATE:true:true,cs_OPEN:true:false,cs_P1:false:false');
select pg_temp.chk('not again at once', pg_temp.w('ocpp_worker_gateway_checks', '10'), '[]');
select pg_temp.w('ocpp_worker_gateway_report', format('%L, 100, 1.34', pg_temp.c('P1'))) \gset x_
select pg_temp.chk('fee stored, amount agrees', (select gateway_fee || '/' || coalesce(review_note, '-') from public.payment_transactions where id = pg_temp.c('P1')::uuid), '1.34/-');
select pg_temp.w('ocpp_worker_gateway_report', format('%L, 90, 9', pg_temp.c('P1'))) \gset x_
select pg_temp.chk('first fee kept; a different amount is flagged for review', (select gateway_fee || '/' || review_note from public.payment_transactions where id = pg_temp.c('P1')::uuid), '1.34/Gateway reports PHP 90 paid; expected PHP 100.00.');

-- 0030: a payment AChargeX gave up on is still asked about until the gateway confirms it is closed ----
update public.payment_transactions set checkout_expires_at = now() - interval '31 minutes' where id = pg_temp.c('LATE')::uuid;
select pg_temp.w('ocpp_worker_payment_sweep', '') \gset x_
select pg_temp.chk('the sweep gave up on it', (select state::text from public.payment_transactions where id = pg_temp.c('LATE')::uuid), 'failed');
update public.payment_transactions set gateway_checked_at = now() - interval '50 minutes' where id = pg_temp.c('LATE')::uuid;
select pg_temp.chk('0030: asked hourly, not more often', (pg_temp.w('ocpp_worker_gateway_checks', '10') like '%cs_LATE%')::text, 'false');
update public.payment_transactions set gateway_checked_at = now() - interval '61 minutes' where id = pg_temp.c('LATE')::uuid;
select pg_temp.chk('0030: a failed payment is still asked about, as open and overdue', (select (e ->> 'open') || '/' || (e ->> 'overdue')
  from jsonb_array_elements(pg_temp.w('ocpp_worker_gateway_checks', '10')::jsonb) e where e ->> 'providerRef' = 'cs_LATE'), 'true/true');
select pg_temp.chk('0030: found paid: returned in full', pg_temp.w('ocpp_worker_payment_event', '''paymongo_test'', ''lookup:pay_late'', ''paid'', ''cs_LATE'', 100, ''PHP''')::jsonb ->> 'result', 'refund');
select pg_temp.mkpay('SHUT', 'paymongo_test', 'pending', interval '2 hours');
select pg_temp.w('ocpp_worker_payment_sweep', '') \gset x_
select pg_temp.w('ocpp_worker_payment_event', '''paymongo_test'', ''expired:cs_SHUT'', ''expired'', ''cs_SHUT'', null, ''PHP''') \gset x_
select pg_temp.chk('0030: closed at the gateway: not asked again', (pg_temp.w('ocpp_worker_gateway_checks', '10') like '%cs_SHUT%')::text, 'false');

-- 0030: the Worker stopped during the last attempt ------------------------------------------
insert into ctx values ('R9', gen_random_uuid()::text);
insert into public.refunds (id, payment_id, amount, state, kind, idempotency_key, attempts, last_attempt_at)
  values (pg_temp.c('R9')::uuid, pg_temp.c('P1')::uuid, 5, 'processing', 'unused_prepayment', 'prepay:R9', 10, now() - interval '59 minutes');
select pg_temp.w('ocpp_worker_refunds_due', '5') \gset x_
select pg_temp.chk('0030: the last attempt gets an hour to answer', pg_temp.r('R9'), 'processing/10/-/prepay:R9');
update public.refunds set last_attempt_at = now() - interval '61 minutes' where id = pg_temp.c('R9')::uuid;
select pg_temp.w('ocpp_worker_refunds_due', '5') \gset x_
select pg_temp.chk('0030: then it fails, with an alert', pg_temp.r('R9') || '/' || (select count(*) from public.alerts where message like '%' || pg_temp.c('R9') || '%'), 'failed/10/-/prepay:R9/1');
select pg_temp.chk('0030: sending it again needs a look at the gateway', pg_temp.u('AD', 'cf_admin_refund_retry', format('%L, ''again'', false', pg_temp.c('R9'))), 'ERR 55000 check at the gateway%');

\ir report.psql
rollback;

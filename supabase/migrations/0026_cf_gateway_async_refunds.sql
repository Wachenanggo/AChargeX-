-- 0026: what a real gateway needs beyond 0012 (AX-PAY-004). No gateway is enabled and no money moves here.
--
--   * Refunds that finish later. PayMongo answers "processing" for a QR Ph refund and returns a link the
--     customer must open within 3 days to say where the money goes; if they do not, the refund fails.
--       ocpp_worker_refund_accepted   the gateway accepted it: keep its reference, stop re-sending it
--       ocpp_worker_refunds_pending   accepted refunds to ask the gateway about (every 10 minutes)
--       ocpp_worker_refund_final      the gateway's final answer
--       cf_admin_refund_retry         admin re-issues a failed refund
--     Whoever opens the link can direct the money, so it is kept in ocpp_private and is readable only by
--     the customer who paid (cf_refund_claims). Staff see that a claim is waiting, never the link.
--   * Webhooks that never arrive. ocpp_worker_gateway_checks lists open checkouts the Worker should look up
--     (paid → the same ocpp_worker_payment_event path; overdue → closed at the gateway).
--   * What the gateway charged: payment_transactions.gateway_fee, from the gateway, never estimated.
--   * Gateway rows 'paymongo_test' (mode sandbox, so its payments are DEMO) and 'paymongo' (live), disabled.
--
-- Rollback: disable the gateways, then re-run ocpp_worker_refunds_due and cf_control_payments from 0012.
-- The new columns, table and functions can stay; nothing else reads them.

insert into ocpp_private.payment_gateways (gateway, enabled, mode, methods, supports_hold) values
  ('paymongo_test', false, 'sandbox', array['qrph','gcash','maya','card'], false),
  ('paymongo',      false, 'live',    array['qrph','gcash','maya','card'], false)
on conflict (gateway) do nothing;

alter table public.payment_transactions
  add column if not exists gateway_fee         numeric(10,2),
  add column if not exists gateway_checked_at  timestamptz;
alter table public.payment_transactions
  drop constraint if exists payments_gateway_fee_check,
  add constraint payments_gateway_fee_check check (gateway_fee is null or gateway_fee >= 0);

alter table public.refunds
  add column if not exists checked_at      timestamptz,
  add column if not exists gateway_failed  boolean not null default false,
  add column if not exists reissues        integer not null default 0;

create table if not exists ocpp_private.refund_claims (
  refund_id   uuid primary key references public.refunds(id) on delete cascade,
  url         text not null check (length(url) between 12 and 1000 and url ~ '^https://[^\s"''<>]+$'),
  expires_at  timestamptz not null,
  created_at  timestamptz not null default now()
);
revoke all on ocpp_private.refund_claims from public, anon, authenticated;
alter table ocpp_private.refund_claims enable row level security;

-- ---------------------------------------------------------------- refunds that finish later
-- Copied from 0012; changed: a refund the gateway already accepted (provider_ref set) is never sent again.
create or replace function public.ocpp_worker_refunds_due(p_token text, p_limit integer default 20)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v jsonb;
begin
  perform ocpp_private.assert_worker_token(p_token);
  with due as (
    select r.id from public.refunds r join public.payment_transactions p on p.id = r.payment_id
     where r.state in ('requested','processing') and r.provider_ref is null and p.gateway is not null and r.attempts < 10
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

create or replace function public.ocpp_worker_refund_accepted(p_token text, p_refund_id uuid, p_provider_ref text,
                                                              p_claim_url text, p_claim_expires_at timestamptz)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare r public.refunds%rowtype; p public.payment_transactions%rowtype;
begin
  perform ocpp_private.assert_worker_token(p_token);
  if p_provider_ref is null or p_provider_ref !~ '^[A-Za-z0-9_:.-]{4,128}$' then
    raise exception 'invalid provider reference' using errcode = '22023';
  end if;
  if p_claim_url is not null and p_claim_expires_at is null then
    raise exception 'a claim link needs an expiry' using errcode = '22023';
  end if;
  select * into r from public.refunds where id = p_refund_id for update;
  if not found then raise exception 'refund not found' using errcode = 'P0002'; end if;
  if r.state not in ('requested','processing') or r.provider_ref is not null then
    return jsonb_build_object('ok', true, 'state', r.state, 'ignored', true);
  end if;
  update public.refunds set state = 'processing', provider_ref = p_provider_ref, error = null, checked_at = now(), updated_at = now() where id = r.id;
  if p_claim_url is not null then
    insert into ocpp_private.refund_claims (refund_id, url, expires_at) values (r.id, p_claim_url, p_claim_expires_at)
      on conflict (refund_id) do update set url = excluded.url, expires_at = excluded.expires_at, created_at = now();
    select * into p from public.payment_transactions where id = r.payment_id;
    -- The message says a claim is waiting in the app. It never carries the link.
    perform ocpp_private.notify(p.user_id, 'refund_claim', r.id::text || ':' || r.reissues,
      jsonb_build_object('refundId', r.id, 'amountPhp', r.amount, 'expiresAt', p_claim_expires_at, 'demo', p.is_demo));
  end if;
  perform ocpp_private.system_audit('refund.accepted', r.id::text,
    format('PHP %s%s', r.amount, case when p_claim_url is not null then '; waiting for the customer to claim it' else '' end));
  return jsonb_build_object('ok', true, 'state', 'processing');
end $$;

create or replace function public.ocpp_worker_refunds_pending(p_token text, p_limit integer default 10)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v jsonb;
begin
  perform ocpp_private.assert_worker_token(p_token);
  with due as (
    select r.id from public.refunds r
     where r.state = 'processing' and r.provider_ref is not null
       and (r.checked_at is null or r.checked_at < now() - interval '10 minutes')
     order by r.checked_at nulls first
     limit greatest(1, least(coalesce(p_limit, 10), 50))
     for update skip locked),
  claimed as (update public.refunds r set checked_at = now() from due where r.id = due.id returning r.*)
  select coalesce(jsonb_agg(jsonb_build_object('refundId', c.id, 'gateway', p.gateway, 'refundRef', c.provider_ref)), '[]'::jsonb)
    into v from claimed c join public.payment_transactions p on p.id = c.payment_id;
  return v;
end $$;

-- The gateway's final answer: succeeded, or failed for good (refused, or not claimed in time).
create or replace function public.ocpp_worker_refund_final(p_token text, p_refund_id uuid, p_ok boolean, p_error text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare r public.refunds%rowtype; s public.charging_sessions%rowtype; v jsonb;
begin
  perform ocpp_private.assert_worker_token(p_token);
  select * into r from public.refunds where id = p_refund_id for update;
  if not found then raise exception 'refund not found' using errcode = 'P0002'; end if;
  if r.state not in ('requested','processing') then return jsonb_build_object('ok', true, 'state', r.state, 'ignored', true); end if;
  delete from ocpp_private.refund_claims where refund_id = r.id;
  if coalesce(p_ok, false) then
    v := public.ocpp_worker_refund_result(p_token, r.id, true, r.provider_ref, null);
    return v;
  end if;
  update public.refunds set state = 'failed', gateway_failed = true, error = left(coalesce(p_error, 'refund failed at the gateway'), 200), updated_at = now()
   where id = r.id;
  select cs.* into s from public.charging_sessions cs join public.payment_transactions p on p.session_id = cs.id where p.id = r.payment_id;
  insert into public.alerts (severity, charger_identity, station_id, message)
  values ('critical', s.charger_identity, s.station_id,
          format('Refund %s (PHP %s, %s) failed at the gateway: %s. The customer is still owed this amount.', r.id, r.amount, r.kind, left(coalesce(p_error, 'unknown'), 120)));
  perform ocpp_private.system_audit('refund.failed', r.id::text, left(p_error, 200));
  return jsonb_build_object('ok', true, 'state', 'failed');
end $$;

-- Re-issues a failed refund. If the gateway itself said it failed, a new idempotency key is safe. If we only
-- ran out of attempts, the gateway may have paid it: the admin must confirm having checked the gateway first.
create or replace function public.cf_admin_refund_retry(p_token text, p_refund_id uuid, p_reason text, p_checked boolean)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_role text := ocpp_private.require_staff(p_token, true);
  r public.refunds%rowtype; p public.payment_transactions%rowtype; v_left numeric;
begin
  if p_reason is null or length(trim(p_reason)) < 3 or length(p_reason) > 200 then
    raise exception 'a reason (3–200 characters) is required' using errcode = '22023';
  end if;
  select * into r from public.refunds where id = p_refund_id for update;
  if not found then raise exception 'refund not found' using errcode = 'P0002'; end if;
  if r.state <> 'failed' then raise exception 'only a failed refund can be sent again (this one is %)', r.state using errcode = '55000'; end if;
  if not r.gateway_failed and not coalesce(p_checked, false) then
    raise exception 'check at the gateway that this refund was not paid, then confirm' using errcode = '55000';
  end if;
  select * into p from public.payment_transactions where id = r.payment_id for update;
  if r.kind = 'refund' then
    v_left := coalesce(p.captured_amount, 0) - ocpp_private.refunded_total(p.id, false);
    if r.amount > v_left then raise exception 'refund exceeds the refundable amount (PHP %)', greatest(v_left, 0) using errcode = '22023'; end if;
  end if;
  update public.refunds
     set state = 'requested', attempts = 0, last_attempt_at = null, provider_ref = null, error = null, gateway_failed = false, checked_at = null,
         reissues = r.reissues + 1, idempotency_key = split_part(r.idempotency_key, '#', 1) || '#' || (r.reissues + 1), updated_at = now()
   where id = r.id;
  perform ocpp_private.audit('payment.refund_retry', r.id::text, format('PHP %s: %s', r.amount, left(trim(p_reason), 150)));
  return jsonb_build_object('refundId', r.id, 'state', 'requested', 'amount', r.amount);
end $$;

-- The signed-in customer's own refunds that wait for them.
create or replace function public.cf_refund_claims(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform ocpp_private.require_caller(p_token);
  return coalesce((select jsonb_agg(jsonb_build_object('refundId', r.id, 'sessionId', p.session_id, 'amount', r.amount, 'url', c.url,
                                                       'expiresAt', c.expires_at, 'isDemo', p.is_demo) order by c.expires_at)
    from ocpp_private.refund_claims c join public.refunds r on r.id = c.refund_id join public.payment_transactions p on p.id = r.payment_id
   where p.user_id = auth.uid() and r.state = 'processing' and c.expires_at > now()), '[]'::jsonb);
end $$;

alter table public.notifications drop constraint if exists notifications_event_check;
alter table public.notifications add constraint notifications_event_check
  check (event in ('welcome','charging_started','charging_completed','charging_failed','station_approved','station_rejected',
                   'refund_completed','maintenance_alert','refund_claim'));

-- ---------------------------------------------------------------- asking the gateway
-- Open checkouts (2 minutes old, asked every 4 minutes) and, for a week, finished payments whose fee is unknown
-- (asked hourly). The sandbox has nothing to ask.
create or replace function public.ocpp_worker_gateway_checks(p_token text, p_limit integer default 10)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v jsonb;
begin
  perform ocpp_private.assert_worker_token(p_token);
  with due as (
    select p.id from public.payment_transactions p
     where p.gateway is not null and p.gateway <> 'sandbox' and p.provider_ref is not null
       and ((p.state = 'pending' and p.review_note is null and p.created_at < now() - interval '2 minutes'
             and (p.gateway_checked_at is null or p.gateway_checked_at < now() - interval '4 minutes'))
         or (p.state in ('captured','partially_refunded','refunded','voided') and p.gateway_fee is null and p.created_at > now() - interval '7 days'
             and (p.gateway_checked_at is null or p.gateway_checked_at < now() - interval '1 hour')))
     order by (p.state = 'pending') desc, p.gateway_checked_at nulls first
     limit greatest(1, least(coalesce(p_limit, 10), 50))
     for update skip locked),
  claimed as (update public.payment_transactions p set gateway_checked_at = now() from due where p.id = due.id returning p.*)
  select coalesce(jsonb_agg(jsonb_build_object('paymentId', c.id, 'gateway', c.gateway, 'providerRef', c.provider_ref,
                                               'open', c.state = 'pending', 'overdue', c.state = 'pending' and c.checkout_expires_at < now())), '[]'::jsonb)
    into v from claimed c;
  return v;
end $$;

-- What the gateway says about a paid checkout: its fee, and a check of the amount.
create or replace function public.ocpp_worker_gateway_report(p_token text, p_payment_id uuid, p_paid numeric, p_fee numeric)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare p public.payment_transactions%rowtype;
begin
  perform ocpp_private.assert_worker_token(p_token);
  select * into p from public.payment_transactions where id = p_payment_id for update;
  if not found or p.gateway is null then raise exception 'payment not found' using errcode = 'P0002'; end if;
  update public.payment_transactions
     set gateway_fee = coalesce(gateway_fee, case when p_fee >= 0 then round(p_fee, 2) end),
         review_note = coalesce(review_note, case when p_paid is distinct from p.hold_amount
                                                  then format('Gateway reports PHP %s paid; expected PHP %s.', coalesce(p_paid::text, '?'), p.hold_amount) end)
   where id = p.id;
  return jsonb_build_object('ok', true);
end $$;

-- Copied from 0012; changed: refunds say whether they wait for the customer and can be re-issued. Still no
-- provider references, checkout URLs or claim links.
create or replace function public.cf_control_payments(p_token text, p_limit integer default 200)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, true);
begin
  return coalesce((select jsonb_agg(to_jsonb(x) - 'provider_ref' - 'checkout_url' || jsonb_build_object(
             'refunds', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'amount', r.amount, 'state', r.state, 'kind', r.kind,
                                    'reason', r.reason, 'error', r.error, 'createdAt', r.created_at,
                                    'claimExpiresAt', c.expires_at, 'gatewayFailed', r.gateway_failed) order by r.created_at)
                                  from public.refunds r left join ocpp_private.refund_claims c on c.refund_id = r.id
                                 where r.payment_id = x.id), '[]'::jsonb),
             'refundable', case when x.state in ('captured','partially_refunded')
                                then greatest(coalesce(x.captured_amount, 0) - ocpp_private.refunded_total(x.id, false), 0) else 0 end)
             order by x.created_at desc)
    from (select * from public.payment_transactions order by created_at desc limit greatest(1, least(coalesce(p_limit, 200), 200))) x), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------- grants
revoke all on function public.cf_admin_refund_retry(text, uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.cf_admin_refund_retry(text, uuid, text, boolean) to authenticated;
revoke all on function public.cf_refund_claims(text) from public, anon, authenticated;
grant execute on function public.cf_refund_claims(text) to authenticated;
do $$
declare f text;
begin
  foreach f in array array[
    'public.ocpp_worker_refund_accepted(text, uuid, text, text, timestamptz)',
    'public.ocpp_worker_refunds_pending(text, integer)',
    'public.ocpp_worker_refund_final(text, uuid, boolean, text)',
    'public.ocpp_worker_gateway_checks(text, integer)',
    'public.ocpp_worker_gateway_report(text, uuid, numeric, numeric)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to anon, service_role', f);
  end loop;
end $$;

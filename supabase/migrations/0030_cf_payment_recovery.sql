-- 0030: four gaps found when the payment code was reviewed again (AX-PAY-007). No gateway is enabled here.
--   * The sweep marks an unpaid checkout failed 30 minutes after it expires. If the gateway could not be asked before
--     that and its webhook is lost, a payment there was never noticed. Such a payment is now asked about hourly, for
--     7 days or until the gateway confirms that it is closed or paid. Paid: 0028 returns it in full.
--   * A Worker stopped during a refund's last attempt left it 'processing' for good. It now fails after an hour, with
--     an alert, and an admin can send it again.
--   * A payout draft can no longer be approved when a refund has since pushed the owner's balance below zero.
--   * A paid session whose start was never sent or confirmed, because the Worker stopped in between, stayed 'starting'.
--     It now fails after 5 minutes and the money goes back.
-- Rollback: re-run ocpp_worker_payment_sweep from 0012, ocpp_worker_gateway_checks and ocpp_worker_refunds_due from
-- 0026, and cf_admin_payout_set from 0027.

-- Copied from 0026; changed: failed payments whose checkout is not known to be closed.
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
         or (p.state = 'failed' and p.checkout_expires_at < now() and p.created_at > now() - interval '7 days'
             and (p.gateway_checked_at is null or p.gateway_checked_at < now() - interval '1 hour')
             and not exists (select 1 from public.webhook_events w where w.provider = p.gateway and w.payload ->> 'paymentId' = p.id::text
                                and w.payload ->> 'type' in ('paid','expired')))
         or (p.state in ('captured','partially_refunded','refunded','voided') and p.gateway_fee is null and p.created_at > now() - interval '7 days'
             and (p.gateway_checked_at is null or p.gateway_checked_at < now() - interval '1 hour')))
     order by (p.state = 'pending') desc, p.gateway_checked_at nulls first
     limit greatest(1, least(coalesce(p_limit, 10), 50))
     for update skip locked),
  claimed as (update public.payment_transactions p set gateway_checked_at = now() from due where p.id = due.id returning p.*)
  select coalesce(jsonb_agg(jsonb_build_object('paymentId', c.id, 'gateway', c.gateway, 'providerRef', c.provider_ref,
                                               'open', c.state in ('pending','failed'), 'overdue', c.state in ('pending','failed') and c.checkout_expires_at < now())), '[]'::jsonb)
    into v from claimed c;
  return v;
end $$;

-- Copied from 0026; changed: refunds stuck in their last attempt are failed first.
create or replace function public.ocpp_worker_refunds_due(p_token text, p_limit integer default 20)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v jsonb;
begin
  perform ocpp_private.assert_worker_token(p_token);
  -- Out of attempts and no answer recorded for an hour: the usual failure path, with its alert.
  perform public.ocpp_worker_refund_result(p_token, r.id, false, null, 'the last attempt gave no answer; check the gateway')
     from public.refunds r join public.payment_transactions p on p.id = r.payment_id
    where r.state = 'processing' and r.provider_ref is null and p.gateway is not null and r.attempts >= 10
      and r.last_attempt_at < now() - interval '1 hour';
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

-- Copied from 0027; changed: approval checks the balance again.
create or replace function public.cf_admin_payout_set(p_token text, p_payout uuid, p_action text, p_text text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, true); p ocpp_private.owner_payouts%rowtype; v_text text := nullif(trim(p_text), ''); v_state text;
begin
  perform pg_advisory_xact_lock(hashtextextended('achargex:owner_ledger', 0));
  select * into p from ocpp_private.owner_payouts where id = p_payout for update;
  if not found then raise exception 'payout not found' using errcode = 'P0002'; end if;
  if p_action not in ('approve','paid','cancel','returned') then raise exception 'unknown action' using errcode = '22023'; end if;
  if not ((p_action = 'approve' and p.state = 'draft') or (p_action = 'paid' and p.state = 'approved')
       or (p_action = 'cancel' and p.state in ('draft','approved')) or (p_action = 'returned' and p.state = 'paid')) then
    raise exception 'cannot % a payout that is %', p_action, p.state using errcode = '55000';
  end if;
  if p_action in ('approve','paid') and not coalesce((select b.payouts_enabled from ocpp_private.billing_settings b where b.singleton), false) then
    raise exception 'payouts are switched off' using errcode = '55000';
  end if;
  if p_action = 'approve' and p.created_by = auth.uid()
     and coalesce((select b.payout_second_approver from ocpp_private.billing_settings b where b.singleton), true) then
    raise exception 'another administrator must approve this payout' using errcode = '42501';
  end if;
  -- Only approval is stopped. A transfer already made must always be recorded.
  if p_action = 'approve' and exists (select 1 from ocpp_private.owner_balance(p.owner_id, false) b where least(b.available, b.available + b.pending) < 0) then
    raise exception 'the balance fell after this draft was made; cancel it and make a new one' using errcode = '55000';
  end if;
  if p_action = 'paid' and (v_text is null or v_text !~ '^[A-Za-z0-9 _.:/-]{4,64}$') then
    raise exception 'the bank transfer reference (4–64 characters) is required' using errcode = '22023';
  end if;
  if p_action in ('cancel','returned') and (v_text is null or length(v_text) not between 3 and 200) then
    raise exception 'a reason (3–200 characters) is required' using errcode = '22023';
  end if;
  v_state := case p_action when 'approve' then 'approved' when 'cancel' then 'cancelled' else p_action end;
  begin
    update ocpp_private.owner_payouts set state = v_state, updated_at = now(),
        approved_by = case when p_action = 'approve' then auth.uid() else approved_by end, approved_at = case when p_action = 'approve' then now() else approved_at end,
        paid_by = case when p_action = 'paid' then auth.uid() else paid_by end, paid_at = case when p_action = 'paid' then now() else paid_at end,
        reference = case when p_action = 'paid' then v_text else reference end, note = case when p_action in ('cancel','returned') then v_text else note end
     where id = p.id;
  exception when unique_violation then
    raise exception 'this bank reference is already used by another payout' using errcode = '22023';
  end;
  if p_action in ('cancel','returned') then
    insert into ocpp_private.owner_ledger (unique_key, owner_id, payout_id, kind, amount, is_demo, note)
    values ('payout_back:' || p.id, p.owner_id, p.id, 'payout_reversal', p.amount, false, v_text);
  end if;
  perform ocpp_private.audit('payout.' || v_state, p.id::text, format('PHP %s%s', p.amount, case when v_text is not null then ': ' || left(v_text, 150) else '' end));
  return jsonb_build_object('ok', true, 'state', v_state);
end $$;

-- Copied from 0012; changed: remote starts nobody confirmed.
create or replace function public.ocpp_worker_payment_sweep(p_token text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_cancelled integer; v_failed integer; v_stuck integer;
begin
  perform ocpp_private.assert_worker_token(p_token);
  update public.charging_sessions cs
     set state = 'cancelled', stopped_at = now(), error = 'Payment not completed in time. Nothing was charged.'
    from public.payment_transactions p
   where p.id = cs.payment_transaction_id and cs.state = 'authorizing'
     and p.state in ('pending','failed') and p.checkout_expires_at < now();
  get diagnostics v_cancelled = row_count;

  with f as (
    update public.payment_transactions p set state = 'failed', settle_error = 'checkout expired'
     where p.state = 'pending' and p.gateway is not null and p.checkout_expires_at < now() - interval '30 minutes'
    returning p.id)
  select count(*) into v_failed from f;
  -- The charger's Durable Object gives up on a start after about 2 minutes; this is for when it could not say so.
  select count(public.ocpp_worker_start_failed(p_token, cs.charger_identity, cs.id, 'The start was never confirmed')) into v_stuck
    from public.charging_sessions cs join public.payment_transactions p on p.id = cs.payment_transaction_id
   where cs.state = 'starting' and cs.start_mode = 'remote' and cs.ocpp_transaction_id is null
     and cs.created_at < now() - interval '5 minutes' and p.updated_at < now() - interval '5 minutes';
  if v_cancelled + v_failed > 0 then
    perform ocpp_private.system_audit('payment.sweep', 'payments', format('%s session(s) cancelled, %s payment(s) failed', v_cancelled, v_failed));
  end if;
  return jsonb_build_object('cancelled', v_cancelled, 'failed', v_failed, 'stuck', v_stuck);
end $$;

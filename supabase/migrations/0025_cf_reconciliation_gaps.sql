-- 0025_cf_reconciliation_gaps.sql: three reconciliation checks that 0012/0016 did not have, and the capture
-- check extended to refunded payments.
-- * captured_without_completed_session: a payment kept money (captured / refunded states, captured > 0) while its
--   session ended failed or cancelled. Every legitimate path voids or settles 0 there.
-- * refunds_exceed_capture: succeeded refunds (kind 'refund') above the captured amount.
-- * demo_on_live_charger: DEMO or sandbox payment on a real charger (not CF-TEST-*, not simulated) in the last
--   30 days. Can only happen while ocpp_private.billing_settings.allow_demo_on_live is true (it is on the live
--   test project since 2026-12-19, see docs/deployment/LIVE_STATE_VERIFICATION.md).
-- * capture_differs_from_cost now also looks at partially_refunded / refunded payments (captured_amount is kept).
-- Read-only function, admin-only as before. Rollback: re-run the cf_control_reconciliation definition from 0016.
-- Copied from 0016; changed as listed above.
create or replace function public.cf_control_reconciliation(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, true);
begin
  return coalesce((select jsonb_agg(x order by x ->> 'at' desc) from (
    select jsonb_build_object('kind', 'completed_not_captured', 'sessionId', cs.id, 'paymentId', pt.id, 'paymentState', pt.state,
             'costPhp', cs.cost_php, 'isDemo', pt.is_demo, 'at', cs.stopped_at) x
      from public.charging_sessions cs join public.payment_transactions pt on pt.id = cs.payment_transaction_id
     where cs.state = 'completed' and pt.state not in ('captured','partially_refunded','refunded')
       and not (pt.settle_requested_at is not null and pt.settle_requested_at > now() - interval '1 hour')
    union all
    select jsonb_build_object('kind', 'capture_differs_from_cost', 'sessionId', cs.id, 'paymentId', pt.id, 'costPhp', cs.cost_php,
             'capturedPhp', pt.captured_amount, 'isDemo', pt.is_demo, 'at', cs.stopped_at)
      from public.charging_sessions cs join public.payment_transactions pt on pt.id = cs.payment_transaction_id
     where cs.state = 'completed' and pt.state in ('captured','partially_refunded','refunded')
       and pt.captured_amount is distinct from cs.cost_php - cs.discount_php
    union all
    select jsonb_build_object('kind', 'hold_open_over_24h', 'sessionId', pt.session_id, 'paymentId', pt.id, 'holdPhp', pt.hold_amount,
             'isDemo', pt.is_demo, 'at', pt.created_at)
      from public.payment_transactions pt
     where pt.state = 'authorized' and pt.created_at < now() - interval '24 hours'
    union all
    select jsonb_build_object('kind', 'failed_session_hold_not_voided', 'sessionId', cs.id, 'paymentId', pt.id, 'paymentState', pt.state,
             'isDemo', pt.is_demo, 'at', cs.created_at)
      from public.charging_sessions cs join public.payment_transactions pt on pt.id = cs.payment_transaction_id
     where cs.state in ('failed','cancelled') and pt.state = 'authorized'
       and not (pt.settle_requested_at is not null and pt.settle_requested_at > now() - interval '1 hour')
    union all
    select jsonb_build_object('kind', 'charging_without_meter_30min', 'sessionId', cs.id, 'chargerIdentity', cs.charger_identity, 'at', cs.started_at)
      from public.charging_sessions cs
     where cs.state = 'charging' and coalesce((select max(mv.at) from public.meter_values mv where mv.session_id = cs.id), cs.started_at) < now() - interval '30 minutes'
    union all
    select jsonb_build_object('kind', 'settlement_retrying', 'sessionId', pt.session_id, 'paymentId', pt.id, 'gateway', pt.gateway,
             'attempts', pt.settle_attempts, 'error', pt.settle_error, 'settlePhp', pt.settle_amount, 'isDemo', pt.is_demo, 'at', pt.settle_last_attempt_at)
      from public.payment_transactions pt
     where pt.state = 'authorized' and pt.settle_requested_at is not null and pt.settle_error is not null
    union all
    select jsonb_build_object('kind', 'payment_review', 'sessionId', pt.session_id, 'paymentId', pt.id, 'gateway', pt.gateway,
             'paymentState', pt.state, 'note', pt.review_note, 'isDemo', pt.is_demo, 'at', pt.updated_at)
      from public.payment_transactions pt
     where pt.review_note is not null
    union all
    select jsonb_build_object('kind', 'refund_failed', 'paymentId', r.payment_id, 'refundId', r.id, 'refundKind', r.kind, 'amountPhp', r.amount,
             'error', r.error, 'attempts', r.attempts, 'at', r.updated_at)
      from public.refunds r
     where r.state = 'failed'
    union all
    select jsonb_build_object('kind', 'refund_pending_over_24h', 'paymentId', r.payment_id, 'refundId', r.id, 'refundKind', r.kind,
             'amountPhp', r.amount, 'attempts', r.attempts, 'at', r.created_at)
      from public.refunds r
     where r.state in ('requested','processing') and r.created_at < now() - interval '24 hours'
    union all
    select jsonb_build_object('kind', 'checkout_pending_expired', 'sessionId', pt.session_id, 'paymentId', pt.id, 'gateway', pt.gateway,
             'holdPhp', pt.hold_amount, 'isDemo', pt.is_demo, 'at', pt.checkout_expires_at)
      from public.payment_transactions pt
     where pt.state = 'pending' and pt.checkout_expires_at < now() - interval '1 hour'
    union all
    select jsonb_build_object('kind', 'paid_after_failure', 'sessionId', pt.session_id, 'paymentId', pt.id, 'gateway', pt.gateway,
             'amountPhp', w.payload -> 'amount', 'isDemo', pt.is_demo, 'at', w.received_at)
      from public.payment_transactions pt
      join public.webhook_events w on w.provider = pt.gateway and w.payload ->> 'paymentId' = pt.id::text and w.payload ->> 'type' = 'paid'
     where pt.state = 'failed'
    union all
    -- 0025: money kept although the session never completed (a late payment is settled with 0, so never legitimate).
    select jsonb_build_object('kind', 'captured_without_completed_session', 'sessionId', cs.id, 'paymentId', pt.id,
             'paymentState', pt.state, 'capturedPhp', pt.captured_amount, 'gateway', pt.gateway, 'isDemo', pt.is_demo, 'at', coalesce(cs.stopped_at, cs.created_at))
      from public.charging_sessions cs join public.payment_transactions pt on pt.id = cs.payment_transaction_id
     where cs.state in ('failed','cancelled') and pt.state in ('captured','partially_refunded','refunded') and coalesce(pt.captured_amount, 0) > 0
    union all
    -- 0025: succeeded refunds above what was captured (admin refunds are bounded when created; this re-checks the outcome).
    select jsonb_build_object('kind', 'refunds_exceed_capture', 'sessionId', pt.session_id, 'paymentId', pt.id, 'gateway', pt.gateway,
             'capturedPhp', pt.captured_amount, 'amountPhp', ocpp_private.refunded_total(pt.id, true), 'isDemo', pt.is_demo, 'at', pt.updated_at)
      from public.payment_transactions pt
     where ocpp_private.refunded_total(pt.id, true) > coalesce(pt.captured_amount, 0)
    union all
    -- 0025: DEMO / sandbox money on a real charger (only possible while billing_settings.allow_demo_on_live is on).
    -- Nothing is collected for these sessions; listed so free charging on real hardware is never silent.
    select jsonb_build_object('kind', 'demo_on_live_charger', 'sessionId', cs.id, 'paymentId', pt.id, 'chargerIdentity', cs.charger_identity,
             'costPhp', cs.cost_php, 'gateway', pt.gateway, 'isDemo', true, 'at', coalesce(cs.stopped_at, cs.created_at))
      from public.charging_sessions cs
      join public.payment_transactions pt on pt.id = cs.payment_transaction_id
      left join public.chargers ch on ch.ocpp_identity = cs.charger_identity
     where pt.is_demo and not cs.is_simulated and not coalesce(ch.is_simulated, false)
       and cs.charger_identity !~ '^(CF-TEST-|SIM-)'
       and cs.created_at > now() - interval '30 days'
  ) q limit 500), '[]'::jsonb);
end $$;
revoke all on function public.cf_control_reconciliation(text) from public, anon;
grant execute on function public.cf_control_reconciliation(text) to authenticated;

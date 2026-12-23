-- 0028: money that arrives after a payment failed goes back by itself (AX-PAY-006).
-- Before: a critical alert told staff to refund it by hand, but cf_admin_refund only accepts captured payments,
-- so AChargeX had no way to do it. Now such a payment is reopened and settled with 0, the path already used when
-- a payment arrives after its session was cancelled: the whole amount is returned and nothing starts.
-- A different amount or currency still needs a person, in the gateway's own dashboard.
-- Rollback: re-run ocpp_worker_payment_event from 0015 and enforce_payment_transition from 0001 (with the
-- search_path from 0024). Payments already reopened finish normally.

-- Copied from 0001 and 0024; changed: 'failed' can be reopened only to give a gateway payment back.
create or replace function public.enforce_payment_transition()
returns trigger language plpgsql set search_path = public as $$
declare ok boolean;
begin
  if tg_op = 'UPDATE' and new.state is distinct from old.state then
    ok := case old.state
      when 'created' then new.state in ('pending','authorized','failed')
      when 'pending' then new.state in ('authorized','failed')
      when 'authorized' then new.state in ('captured','voided','failed')
      when 'captured' then new.state in ('partially_refunded','refunded')
      when 'partially_refunded' then new.state in ('partially_refunded','refunded')
      when 'failed' then new.state = 'authorized' and new.gateway is not null and new.settle_requested_at is not null
                         and coalesce(new.settle_amount = 0, false)
      else false end;
    if not ok then raise exception 'invalid payment transition % -> %', old.state, new.state; end if;
  end if;
  new.updated_at := now();
  return new;
end $$;

-- Copied from 0015; changed: the 'paid after failure' branch.
create or replace function public.ocpp_worker_payment_event(p_token text, p_gateway text, p_event_id text, p_type text,
                                                            p_provider_ref text, p_amount numeric, p_currency text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  p   public.payment_transactions%rowtype;
  s   public.charging_sessions%rowtype;
  k   public.connectors%rowtype;
  v_station text;
  v_amount  numeric := round(p_amount, 2);
  rv        public.reservations%rowtype;
begin
  perform ocpp_private.assert_worker_token(p_token);
  if p_gateway is null or p_gateway !~ '^[a-z][a-z0-9_]{1,31}$' or p_event_id is null or p_event_id !~ '^[A-Za-z0-9_:.-]{1,128}$'
     or p_type is null or p_type not in ('paid','failed','expired','other') then
    raise exception 'invalid event' using errcode = '22023';
  end if;
  if p_provider_ref is null or p_provider_ref !~ '^[A-Za-z0-9_:.-]{4,128}$' then
    raise exception 'invalid provider reference' using errcode = '22023';
  end if;

  if exists (select 1 from public.webhook_events w where w.provider = p_gateway and w.event_id = p_event_id) then
    return jsonb_build_object('result', 'duplicate');
  end if;
  select * into p from public.payment_transactions where gateway = p_gateway and provider_ref = p_provider_ref for update;
  if not found then
    -- Nothing written: the gateway retries, and the checkout reference may not be stored yet.
    return jsonb_build_object('result', 'unknown_payment');
  end if;

  insert into public.webhook_events (provider, event_id, signature_valid, payload, processed_at)
  values (p_gateway, p_event_id, true,
          jsonb_build_object('type', p_type, 'providerRef', p_provider_ref, 'amount', v_amount, 'currency', left(p_currency, 3), 'paymentId', p.id),
          now())
  on conflict (provider, event_id) do nothing;
  if not found then return jsonb_build_object('result', 'duplicate'); end if;

  select * into s from public.charging_sessions where id = p.session_id for update;
  v_station := s.station_id;
  if p.reservation_id is not null then
    select * into rv from public.reservations where id = p.reservation_id for update;
    v_station := rv.station_id;
    s.charger_identity := rv.charger_identity;
  end if;

  if p_type = 'other' then
    return jsonb_build_object('result', 'ignored');
  end if;

  if p_type in ('failed','expired') then
    if p.state <> 'pending' then return jsonb_build_object('result', 'ignored', 'state', p.state); end if;
    update public.payment_transactions set state = 'failed', settle_error = 'checkout ' || p_type where id = p.id;
    update public.charging_sessions set state = 'cancelled', stopped_at = now(),
           error = case when p_type = 'expired' then 'Payment window expired. Nothing was charged.' else 'Payment failed. Nothing was charged.' end
     where id = s.id and state = 'authorizing';
    if rv.id is not null then
      perform ocpp_private.reservation_end(rv.id, 'cancelled',
        case when p_type = 'expired' then 'Payment window expired. Nothing was charged.' else 'Payment failed. Nothing was charged.' end);
    end if;
    perform ocpp_private.system_audit('payment.' || p_type, p.id::text, p_gateway);
    return jsonb_build_object('result', 'failed');
  end if;

  -- paid
  if p.state = 'failed' then
    if upper(coalesce(p_currency, '')) = 'PHP' and v_amount = p.hold_amount
       and not exists (select 1 from public.refunds r where r.payment_id = p.id) then
      -- The money is here but nothing was started: settle it with 0, which returns all of it.
      update public.payment_transactions
         set state = 'authorized', settle_amount = 0, settle_requested_at = now(), settle_attempts = 0, settle_last_attempt_at = null, settle_error = null
       where id = p.id;
      update public.charging_sessions set error = 'Your payment arrived too late to start charging. It is being returned in full.'
       where id = s.id and state = 'cancelled';
      update public.reservations set error = 'Your payment arrived too late for this reservation. It is being returned in full.', updated_at = now()
       where id = rv.id and state = 'cancelled';
      insert into public.alerts (severity, charger_identity, station_id, message)
      values ('info', s.charger_identity, v_station,
              format('Payment %s was paid after failure (gateway %s, PHP %s). It is being returned in full automatically.', p.id, p_gateway, v_amount));
      perform ocpp_private.system_audit('payment.paid_after_failure', p.id::text, p_gateway || '; full return queued');
      return jsonb_build_object('result', 'refund');
    end if;
    insert into public.alerts (severity, charger_identity, station_id, message)
    values ('critical', s.charger_identity, v_station,
            format('Payment %s was paid after failure (gateway %s, %s %s, expected PHP %s). Return it in the gateway''s own dashboard.',
                   p.id, p_gateway, coalesce(upper(p_currency), '?'), coalesce(v_amount::text, '?'), p.hold_amount));
    perform ocpp_private.system_audit('payment.paid_after_failure', p.id::text, p_gateway || '; needs a person');
    return jsonb_build_object('result', 'paid_after_failure');
  end if;
  if p.state <> 'pending' then
    return jsonb_build_object('result', 'already_paid', 'state', p.state);
  end if;
  if upper(coalesce(p_currency, '')) <> 'PHP' or v_amount is null or v_amount <> p.hold_amount then
    update public.payment_transactions
       set review_note = left(format('Paid %s %s; expected PHP %s. Not started.', coalesce(upper(p_currency), '?'), coalesce(v_amount::text, '?'), p.hold_amount), 200)
     where id = p.id;
    insert into public.alerts (severity, charger_identity, station_id, message)
    values ('critical', s.charger_identity, v_station,
            format('Payment %s amount mismatch (%s %s, expected PHP %s); charging not started.', p.id, coalesce(upper(p_currency), '?'), coalesce(v_amount::text, '?'), p.hold_amount));
    perform ocpp_private.system_audit('payment.review', p.id::text, p_gateway);
    return jsonb_build_object('result', 'review');
  end if;

  update public.payment_transactions set state = 'authorized', settle_error = null where id = p.id;
  perform ocpp_private.system_audit('payment.paid', p.id::text, p_gateway);

  if rv.id is not null and rv.state = 'authorizing' then
    select * into k from public.connectors where id = rv.connector_id;
    update public.reservations set state = 'requested', expires_at = now() + make_interval(mins => rv.minutes), error = null, updated_at = now()
     where id = rv.id returning * into rv;
    return jsonb_build_object('result', 'reserve', 'action', 'reserve', 'identity', rv.charger_identity,
                              'ocppConnectorId', k.ocpp_connector_id, 'idTag', rv.id_tag, 'reservationId', rv.id,
                              'ocppReservationId', rv.ocpp_reservation_id, 'expiresAt', rv.expires_at);
  end if;
  if rv.id is null and s.state = 'authorizing' then
    update public.charging_sessions set state = 'starting', error = null where id = s.id;
    select * into k from public.connectors where id = s.connector_id;
    return jsonb_build_object('result', 'start', 'action', 'start', 'identity', s.charger_identity,
                              'ocppConnectorId', k.ocpp_connector_id, 'idTag', s.id_tag, 'sessionId', s.id);
  end if;

  -- Paid after the session was cancelled or failed: give it all back.
  update public.payment_transactions set settle_amount = 0, settle_requested_at = now() where id = p.id;
  return jsonb_build_object('result', 'refund');
end $$;

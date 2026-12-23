-- 0027: commission, station-owner ledger and manual payouts (AX-PAY-005). Collect first, pay owners later.
--
-- This records what AChargeX owes each station owner. It never moves money: an admin makes the bank transfer
-- and records its reference. Payouts are OFF (billing_settings.payouts_enabled = false) until the maintainer has
-- legal approval for collecting money on behalf of owners. This is not a customer wallet.
--
--   * owner_terms     commission, who bears the gateway fee, days before a sale can be paid out, minimum payout.
--                     No default commission: sales of an owner without terms are not posted, and are reported.
--   * owner_ledger    append-only. Positive = AChargeX owes the owner. Each line has a unique key, so posting
--                     twice changes nothing. Sale lines keep the terms used, so new terms never change old sales.
--   * owner_payouts   draft → approved → paid (→ returned), or cancelled. The amount leaves the balance when the
--                     draft is made and comes back when it is cancelled or returned. By default the approver
--                     must be a different admin (billing_settings.payout_second_approver).
--   * Vouchers are paid by AChargeX: the owner is credited for the discount.
--   * DEMO and sandbox payments are posted as DEMO and can never be paid out.
--   * Only gateway payments are posted; the old DEMO wallet collects nothing.
--
-- Rollback: set payouts_enabled = false and deploy the previous Worker (nothing posts then). Re-run
-- ocpp_private.deletion_blockers from 0018. Keep the tables: they are financial records.

alter table ocpp_private.billing_settings
  add column if not exists payouts_enabled        boolean not null default false,
  add column if not exists payout_second_approver boolean not null default true;

create table if not exists ocpp_private.owner_terms (
  owner_id            uuid primary key,
  commission_percent  numeric(5,2) not null check (commission_percent between 0 and 50),
  fee_bearer          text not null check (fee_bearer in ('owner','platform')),
  hold_days           integer not null check (hold_days between 0 and 60),
  min_payout_php      numeric(10,2) not null check (min_payout_php between 1 and 100000),
  -- A label such as "BPI 1234". Full account numbers are refused: they belong in the bank, not here.
  payout_label        text check (length(payout_label) between 2 and 60 and length(regexp_replace(payout_label, '\D', '', 'g')) <= 4),
  updated_at          timestamptz not null default now()
);

create table if not exists ocpp_private.owner_payouts (
  id            uuid primary key default gen_random_uuid(),
  owner_id      uuid not null,
  amount        numeric(12,2) not null check (amount > 0),
  state         text not null default 'draft' check (state in ('draft','approved','paid','cancelled','returned')),
  payout_label  text not null,
  reference     text,
  note          text,
  created_by    uuid not null,
  approved_by   uuid,
  paid_by       uuid,
  created_at    timestamptz not null default now(),
  approved_at   timestamptz,
  paid_at       timestamptz,
  updated_at    timestamptz not null default now(),
  constraint payout_paid_has_reference check (state not in ('paid','returned') or reference is not null)
);
create unique index if not exists owner_payouts_one_open on ocpp_private.owner_payouts (owner_id) where state in ('draft','approved');
create unique index if not exists owner_payouts_reference on ocpp_private.owner_payouts (reference) where reference is not null;

-- No foreign keys to people or stations: these records must survive their deletion.
create table if not exists ocpp_private.owner_ledger (
  id                  bigint generated always as identity primary key,
  unique_key          text not null unique,
  owner_id            uuid not null,
  station_id          text,
  payment_id          uuid,
  refund_id           uuid,
  payout_id           uuid references ocpp_private.owner_payouts(id),
  kind                text not null check (kind in ('charging','reservation','voucher','commission','gateway_fee','refund',
                                                    'commission_reversal','payout','payout_reversal','adjustment')),
  amount              numeric(12,2) not null check (amount <> 0),
  is_demo             boolean not null,
  commission_percent  numeric(5,2),
  fee_bearer          text,
  note                text,
  created_at          timestamptz not null default now(),
  available_at        timestamptz not null default now()
);
create index if not exists owner_ledger_owner on ocpp_private.owner_ledger (owner_id, is_demo, id desc);
create index if not exists owner_ledger_payment on ocpp_private.owner_ledger (payment_id);

create or replace function ocpp_private.ledger_append_only() returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'the owner ledger is append-only; post an adjustment instead' using errcode = '55000';
end $$;
revoke all on function ocpp_private.ledger_append_only() from public, anon, authenticated;
drop trigger if exists owner_ledger_append_only on ocpp_private.owner_ledger;
create trigger owner_ledger_append_only before update or delete or truncate on ocpp_private.owner_ledger
  for each statement execute function ocpp_private.ledger_append_only();

revoke all on ocpp_private.owner_terms, ocpp_private.owner_payouts, ocpp_private.owner_ledger from public, anon, authenticated;
alter table ocpp_private.owner_terms enable row level security;
alter table ocpp_private.owner_payouts enable row level security;
alter table ocpp_private.owner_ledger enable row level security;

-- ---------------------------------------------------------------- balances
-- payable never exceeds the whole balance, so a refund still in the holding period is already held back.
create or replace function ocpp_private.owner_balance(p_owner uuid, p_demo boolean)
returns table (available numeric, pending numeric, payable numeric) language sql stable security definer set search_path = '' as $$
  select a, t - a, greatest(least(a, t), 0) from (
    select coalesce(sum(l.amount) filter (where l.available_at <= now()), 0) a, coalesce(sum(l.amount), 0) t
      from ocpp_private.owner_ledger l where l.owner_id = p_owner and l.is_demo = p_demo) x;
$$;
revoke all on function ocpp_private.owner_balance(uuid, boolean) from public, anon, authenticated;

-- Gateway payments that earned something for a station owner: what the customer paid and what a voucher covered.
create or replace view ocpp_private.owner_sales with (security_invoker = true) as
  select pt.id payment_id, st.owner_id, st.id station_id, pt.is_demo, 'charging'::text kind, coalesce(pt.captured_amount, 0) paid,
         coalesce(cs.discount_php, 0) voucher, pt.updated_at
    from public.payment_transactions pt
    join public.charging_sessions cs on cs.payment_transaction_id = pt.id and cs.state = 'completed'
    join public.stations st on st.id = cs.station_id
   where pt.gateway is not null and st.owner_id is not null
     and pt.state in ('captured','partially_refunded','refunded','voided') and coalesce(pt.captured_amount, 0) + coalesce(cs.discount_php, 0) > 0
  union all
  select pt.id, st.owner_id, st.id, pt.is_demo, 'reservation', pt.captured_amount, 0, pt.updated_at
    from public.payment_transactions pt
    join public.reservations r on r.payment_transaction_id = pt.id
    join public.stations st on st.id = r.station_id
   where pt.gateway is not null and st.owner_id is not null
     and pt.state in ('captured','partially_refunded','refunded') and coalesce(pt.captured_amount, 0) > 0;
revoke all on ocpp_private.owner_sales from public, anon, authenticated;

-- ---------------------------------------------------------------- posting (payment job)
create or replace function public.ocpp_worker_ledger_post(p_token text, p_limit integer default 200)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  x record; v_n integer := 0; v_avail timestamptz; v_c numeric; v_before numeric; v_lim integer := greatest(1, least(coalesce(p_limit, 200), 1000));
begin
  perform ocpp_private.assert_worker_token(p_token);
  if not pg_try_advisory_xact_lock(hashtextextended('achargex:owner_ledger', 0)) then
    return jsonb_build_object('ok', true, 'posted', 0, 'busy', true);
  end if;

  for x in select s.*, t.commission_percent pct, t.fee_bearer, t.hold_days
             from ocpp_private.owner_sales s join ocpp_private.owner_terms t on t.owner_id = s.owner_id
            where not exists (select 1 from ocpp_private.owner_ledger l where l.payment_id = s.payment_id and l.kind in ('charging','reservation','voucher'))
            order by s.updated_at limit v_lim loop
    v_avail := now() + make_interval(days => x.hold_days);
    if x.paid > 0 then
      insert into ocpp_private.owner_ledger (unique_key, owner_id, station_id, payment_id, kind, amount, is_demo, commission_percent, fee_bearer, available_at)
      values ('sale:' || x.payment_id, x.owner_id, x.station_id, x.payment_id, x.kind, x.paid, x.is_demo, x.pct, x.fee_bearer, v_avail);
    end if;
    if x.voucher > 0 then
      insert into ocpp_private.owner_ledger (unique_key, owner_id, station_id, payment_id, kind, amount, is_demo, commission_percent, fee_bearer, note, available_at)
      values ('voucher:' || x.payment_id, x.owner_id, x.station_id, x.payment_id, 'voucher', x.voucher, x.is_demo, x.pct, x.fee_bearer, 'Discount paid by AChargeX', v_avail);
    end if;
    v_c := round((x.paid + x.voucher) * x.pct / 100, 2);
    if v_c > 0 then
      insert into ocpp_private.owner_ledger (unique_key, owner_id, station_id, payment_id, kind, amount, is_demo, commission_percent, available_at)
      values ('commission:' || x.payment_id, x.owner_id, x.station_id, x.payment_id, 'commission', -v_c, x.is_demo, x.pct, v_avail);
    end if;
    v_n := v_n + 1;
  end loop;

  -- The gateway may report its fee later than the sale.
  for x in select distinct on (pt.id) l.*, pt.gateway_fee fee
             from public.payment_transactions pt
             join ocpp_private.owner_ledger l on l.payment_id = pt.id and l.kind in ('charging','reservation','voucher')
            where pt.gateway_fee > 0 and l.fee_bearer = 'owner'
              and not exists (select 1 from ocpp_private.owner_ledger f where f.unique_key = 'fee:' || pt.id)
            order by pt.id, l.id limit v_lim loop
    insert into ocpp_private.owner_ledger (unique_key, owner_id, station_id, payment_id, kind, amount, is_demo, available_at)
    values ('fee:' || x.payment_id, x.owner_id, x.station_id, x.payment_id, 'gateway_fee', -x.fee, x.is_demo, x.available_at);
    v_n := v_n + 1;
  end loop;

  -- Refunds take back the money at once, and the commission on it. Rounding is done on the running total, so
  -- several partial refunds return exactly the commission that one full refund would.
  for x in select r.id new_refund_id, r.amount ramount, l.*
             from public.refunds r
             join ocpp_private.owner_ledger l on l.unique_key = 'sale:' || r.payment_id
            where r.state = 'succeeded' and r.kind = 'refund'
              and not exists (select 1 from ocpp_private.owner_ledger d where d.unique_key = 'refund:' || r.id)
            order by r.updated_at, r.id limit v_lim loop
    select coalesce(-sum(d.amount), 0) into v_before from ocpp_private.owner_ledger d where d.payment_id = x.payment_id and d.kind = 'refund';
    insert into ocpp_private.owner_ledger (unique_key, owner_id, station_id, payment_id, refund_id, kind, amount, is_demo)
    values ('refund:' || x.new_refund_id, x.owner_id, x.station_id, x.payment_id, x.new_refund_id, 'refund', -x.ramount, x.is_demo);
    v_c := round((v_before + x.ramount) * x.commission_percent / 100, 2) - round(v_before * x.commission_percent / 100, 2);
    if v_c > 0 then
      insert into ocpp_private.owner_ledger (unique_key, owner_id, station_id, payment_id, refund_id, kind, amount, is_demo, commission_percent)
      values ('commission_back:' || x.new_refund_id, x.owner_id, x.station_id, x.payment_id, x.new_refund_id, 'commission_reversal', v_c, x.is_demo, x.commission_percent);
    end if;
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('ok', true, 'posted', v_n);
end $$;

-- ---------------------------------------------------------------- admin
create or replace function public.cf_admin_owner_terms(p_token text, p_owner uuid, p_commission numeric, p_fee_bearer text, p_hold_days integer,
                                                       p_min_payout numeric, p_payout_label text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, true);
begin
  if not exists (select 1 from public.owners o where o.user_id = p_owner) then raise exception 'owner not found' using errcode = 'P0002'; end if;
  if p_commission is null or p_fee_bearer is null or p_hold_days is null or p_min_payout is null then
    raise exception 'commission, fee bearer, hold days and minimum payout are required' using errcode = '22023';
  end if;
  begin
    insert into ocpp_private.owner_terms (owner_id, commission_percent, fee_bearer, hold_days, min_payout_php, payout_label)
    values (p_owner, p_commission, p_fee_bearer, p_hold_days, p_min_payout, nullif(trim(p_payout_label), ''))
    on conflict (owner_id) do update set commission_percent = excluded.commission_percent, fee_bearer = excluded.fee_bearer, hold_days = excluded.hold_days,
      min_payout_php = excluded.min_payout_php, payout_label = excluded.payout_label, updated_at = now();
  exception when check_violation then
    raise exception 'terms out of range (commission 0–50%%, hold 0–60 days, minimum PHP 1–100000, account label with at most 4 digits)' using errcode = '22023';
  end;
  perform ocpp_private.audit('owner.terms', p_owner::text, format('commission %s%%, gateway fee paid by %s, hold %s days, minimum PHP %s', p_commission, p_fee_bearer, p_hold_days, p_min_payout));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.cf_admin_ledger_adjust(p_token text, p_owner uuid, p_amount numeric, p_reason text, p_key text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, true); v_n integer;
begin
  if not exists (select 1 from ocpp_private.owner_terms t where t.owner_id = p_owner) then raise exception 'set the owner''s terms first' using errcode = '55000'; end if;
  if p_amount is null or round(p_amount, 2) = 0 or abs(p_amount) > 50000 then raise exception 'amount must be up to PHP 50000, and not zero' using errcode = '22023'; end if;
  if p_reason is null or length(trim(p_reason)) not between 3 and 200 then raise exception 'a reason (3–200 characters) is required' using errcode = '22023'; end if;
  if p_key is null or p_key !~ '^[A-Za-z0-9_-]{8,64}$' then raise exception 'invalid idempotency key' using errcode = '22023'; end if;
  insert into ocpp_private.owner_ledger (unique_key, owner_id, kind, amount, is_demo, note)
  values ('adjust:' || p_owner || ':' || p_key, p_owner, 'adjustment', round(p_amount, 2), false, trim(p_reason)) on conflict (unique_key) do nothing;
  get diagnostics v_n = row_count;
  if v_n = 1 then perform ocpp_private.audit('owner.adjustment', p_owner::text, format('PHP %s: %s', round(p_amount, 2), left(trim(p_reason), 150))); end if;
  return jsonb_build_object('ok', true, 'created', v_n = 1);
end $$;

-- One draft for every owner with enough payable money, an account label and no open payout.
create or replace function public.cf_admin_payouts_create(p_token text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, true); x record; v_id uuid; v_n integer := 0; v_total numeric := 0;
begin
  if not coalesce((select b.payouts_enabled from ocpp_private.billing_settings b where b.singleton), false) then
    raise exception 'payouts are switched off' using errcode = '55000';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('achargex:owner_ledger', 0));
  for x in select t.owner_id, t.payout_label, b.payable from ocpp_private.owner_terms t cross join lateral ocpp_private.owner_balance(t.owner_id, false) b
            where t.payout_label is not null and b.payable >= t.min_payout_php
              and not exists (select 1 from ocpp_private.owner_payouts p where p.owner_id = t.owner_id and p.state in ('draft','approved')) loop
    insert into ocpp_private.owner_payouts (owner_id, amount, payout_label, created_by) values (x.owner_id, x.payable, x.payout_label, auth.uid()) returning id into v_id;
    insert into ocpp_private.owner_ledger (unique_key, owner_id, payout_id, kind, amount, is_demo) values ('payout:' || v_id, x.owner_id, v_id, 'payout', -x.payable, false);
    v_n := v_n + 1; v_total := v_total + x.payable;
  end loop;
  if v_n > 0 then perform ocpp_private.audit('payout.drafts', v_n::text, format('%s payouts, PHP %s', v_n, v_total)); end if;
  return jsonb_build_object('created', v_n, 'totalPhp', v_total);
end $$;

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

create or replace function ocpp_private.payout_json(p ocpp_private.owner_payouts)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object('id', p.id, 'ownerId', p.owner_id, 'amount', p.amount, 'state', p.state, 'account', p.payout_label, 'reference', p.reference,
    'note', p.note, 'createdAt', p.created_at, 'approvedAt', p.approved_at, 'paidAt', p.paid_at));
$$;
revoke all on function ocpp_private.payout_json(ocpp_private.owner_payouts) from public, anon, authenticated;

create or replace function public.cf_control_settlements(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, true); v_on boolean; v_two boolean;
begin
  select b.payouts_enabled, b.payout_second_approver into v_on, v_two from ocpp_private.billing_settings b where b.singleton;
  return jsonb_build_object('payoutsEnabled', coalesce(v_on, false), 'secondApprover', coalesce(v_two, true),
    'owners', coalesce((select jsonb_agg(jsonb_build_object('ownerId', o.user_id, 'name', o.business_name,
        'terms', case when t.owner_id is not null then jsonb_build_object('commissionPercent', t.commission_percent, 'feeBearer', t.fee_bearer, 'holdDays', t.hold_days,
                                                                           'minPayout', t.min_payout_php, 'account', t.payout_label) end,
        'available', b.available, 'pending', b.pending, 'payable', b.payable, 'demoBalance', d.available + d.pending,
        'unposted', case when t.owner_id is null then (select count(*) from ocpp_private.owner_sales s where s.owner_id = o.user_id and not s.is_demo) else 0 end) order by o.business_name)
      from public.owners o left join ocpp_private.owner_terms t on t.owner_id = o.user_id
      cross join lateral ocpp_private.owner_balance(o.user_id, false) b cross join lateral ocpp_private.owner_balance(o.user_id, true) d), '[]'::jsonb),
    'payouts', coalesce((select jsonb_agg(ocpp_private.payout_json(p) || jsonb_build_object('name', o.business_name, 'mine', p.created_by = auth.uid()) order by p.created_at desc)
      from (select * from ocpp_private.owner_payouts order by created_at desc limit 200) q join ocpp_private.owner_payouts p on p.id = q.id left join public.owners o on o.user_id = p.owner_id), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------- owner (read only, own money only)
create or replace function public.cf_owner_earnings(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid; b record; d record; t ocpp_private.owner_terms%rowtype;
begin
  perform ocpp_private.require_caller(p_token);
  v_uid := auth.uid();
  select * into b from ocpp_private.owner_balance(v_uid, false);
  select * into d from ocpp_private.owner_balance(v_uid, true);
  select * into t from ocpp_private.owner_terms where owner_id = v_uid;
  return jsonb_build_object('available', b.available, 'pending', b.pending, 'demoBalance', d.available + d.pending,
    'terms', case when t.owner_id is not null then jsonb_build_object('commissionPercent', t.commission_percent, 'feeBearer', t.fee_bearer, 'holdDays', t.hold_days,
                                                                       'minPayout', t.min_payout_php, 'account', t.payout_label) end,
    'lines', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id', l.id, 'kind', l.kind, 'amount', l.amount, 'station', s.name, 'isDemo', l.is_demo,
                              'note', l.note, 'at', l.created_at, 'availableAt', l.available_at)) order by l.id desc)
      from (select * from ocpp_private.owner_ledger where owner_id = v_uid order by id desc limit 200) l left join public.stations s on s.id = l.station_id), '[]'::jsonb),
    'payouts', coalesce((select jsonb_agg(ocpp_private.payout_json(p) order by p.created_at desc) from ocpp_private.owner_payouts p where p.owner_id = v_uid), '[]'::jsonb));
end $$;

-- Copied from 0018; changed: an owner who is owed money, owes money or has an open payout cannot be deleted yet.
create or replace function ocpp_private.deletion_blockers(p_user uuid)
returns text[] language sql stable security definer set search_path = '' as $$
  select array_remove(array[
    case when exists (select 1 from public.charging_sessions s where s.user_id = p_user
                      and s.state in ('created','authorizing','authorized','starting','charging','stopping')) then 'active_session' end,
    case when exists (select 1 from public.reservations r where r.user_id = p_user
                      and r.state in ('authorizing','requested','active')) then 'active_reservation' end,
    case when exists (select 1 from public.stations st where st.owner_id = p_user
                      and st.listing_status <> 'suspended') then 'owns_stations' end,
    case when exists (select 1 from ocpp_private.owner_ledger l where l.owner_id = p_user and not l.is_demo
                      group by l.owner_id having sum(l.amount) <> 0) then 'owner_balance' end,
    case when exists (select 1 from ocpp_private.owner_payouts o where o.owner_id = p_user
                      and o.state in ('draft','approved')) then 'open_payout' end
  ], null);
$$;
revoke all on function ocpp_private.deletion_blockers(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- grants
do $$
declare f text;
begin
  foreach f in array array['public.cf_admin_owner_terms(text, uuid, numeric, text, integer, numeric, text)', 'public.cf_admin_ledger_adjust(text, uuid, numeric, text, text)',
    'public.cf_admin_payouts_create(text)', 'public.cf_admin_payout_set(text, uuid, text, text)', 'public.cf_control_settlements(text)', 'public.cf_owner_earnings(text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
revoke all on function public.ocpp_worker_ledger_post(text, integer) from public, anon, authenticated;
grant execute on function public.ocpp_worker_ledger_post(text, integer) to anon, service_role;

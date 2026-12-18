-- 0013_cf_id_tags.sql: RFID cards (OCPP idTags) linked to driver accounts.
--
-- Money rule unchanged: no charge starts without a hold.
--   * Live chargers: a card is accepted only for a session the driver armed in the app
--     ("tap my card"): the session is created with its hold as usual, then waits up to
--     5 minutes for Authorize/StartTransaction with that card instead of a RemoteStart.
--     A card on its own (no armed session) is answered Invalid.
--   * CF-TEST-* chargers at a draft station, with ocpp_private.test_settings present: a
--     test card (is_test) may start a local DEMO session (demo hold, test price). This is
--     what conformance suites need (Authorize/StartTransaction without an app session).
--   * Blocked or expired cards are answered Blocked / Expired.
-- Cards are linked through the Worker (Worker token + the caller's JWT). Browsers can read
-- their own cards (RLS) and write nothing directly.

create table if not exists public.id_tags (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  tag         text not null check (tag ~ '^[A-Z0-9]{4,20}$'),
  label       text check (label is null or length(label) between 1 and 40),
  status      text not null default 'active' check (status in ('active', 'blocked', 'expired')),
  expires_at  timestamptz,
  is_test     boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index if not exists id_tags_tag_key on public.id_tags (tag);
create index if not exists id_tags_user_idx on public.id_tags (user_id);
alter table public.id_tags enable row level security;
drop policy if exists id_tags_own_read on public.id_tags;
create policy id_tags_own_read on public.id_tags for select to authenticated using (user_id = auth.uid());
revoke all on public.id_tags from public, anon, authenticated;
grant select on public.id_tags to authenticated;

alter table public.charging_sessions
  add column if not exists start_mode text not null default 'remote' check (start_mode in ('remote', 'card')),
  add column if not exists card_tap_expires_at timestamptz,
  add column if not exists id_tag_id uuid references public.id_tags(id) on delete set null;

-- OCPP idTagInfo.status for a card.
create or replace function ocpp_private.id_tag_status(t public.id_tags, p_now timestamptz)
returns text language sql stable set search_path = '' as $$
  select case
    when t.status = 'blocked' then 'Blocked'
    when t.status = 'expired' or (t.expires_at is not null and t.expires_at <= p_now) then 'Expired'
    else 'Accepted' end;
$$;
revoke all on function ocpp_private.id_tag_status(public.id_tags, timestamptz) from public, anon, authenticated;

-- Local DEMO starts with a test card: CF-TEST-* charger at a draft station, test mode on.
create or replace function ocpp_private.test_local_start_ok(ch public.chargers)
returns boolean language sql stable security definer set search_path = '' as $$
  select ch.ocpp_identity ~ '^CF-TEST-[A-Za-z0-9-]{1,32}$' and not ch.is_simulated
     and exists (select 1 from public.stations st where st.id = ch.station_id and st.listing_status = 'draft')
     and exists (select 1 from ocpp_private.test_settings t where t.singleton);
$$;
revoke all on function ocpp_private.test_local_start_ok(public.chargers) from public, anon, authenticated;

-- A StartTransaction with a test card and no app session: DEMO hold of PHP 200 at the test
-- price, already charging. The caller checked test_local_start_ok and the card status.
create or replace function ocpp_private.test_local_start(ch public.chargers, tg public.id_tags, p_conn integer,
                                                         p_meter bigint, p_ts timestamptz, p_tx text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  cfg    ocpp_private.test_settings%rowtype;
  k      public.connectors%rowtype;
  v_pay  uuid := gen_random_uuid();
  v_sess uuid := gen_random_uuid();
begin
  select t.* into cfg from ocpp_private.test_settings t where t.singleton;
  select x.* into k from public.connectors x where x.charger_id = ch.id and x.ocpp_connector_id = p_conn;
  if not found or exists (
    select 1 from public.charging_sessions cs
     where cs.connector_id = k.id and cs.state in ('created','authorizing','authorized','starting','charging','stopping')
  ) then
    return jsonb_build_object('transactionId', p_tx::integer, 'status', case when k.id is null then 'Invalid' else 'ConcurrentTx' end);
  end if;
  insert into public.payment_transactions (id, user_id, provider, state, hold_amount, idempotency_key, provider_ref, is_demo)
  values (v_pay, tg.user_id, 'demo', 'authorized', 200, 'cf-test-card-' || v_sess::text, 'DEMO-CF-TEST', true);
  insert into public.charging_sessions (id, user_id, station_id, connector_id, charger_identity, state, limit_php,
                                        price_per_kwh, payment_transaction_id, id_tag, is_simulated, start_mode, id_tag_id,
                                        ocpp_transaction_id, meter_start_wh, started_at)
  values (v_sess, tg.user_id, ch.station_id, k.id, ch.ocpp_identity, 'charging', 200, cfg.price_per_kwh, v_pay, tg.tag,
          false, 'card', tg.id, p_tx, p_meter, p_ts);
  update public.payment_transactions set session_id = v_sess where id = v_pay;
  perform ocpp_private.system_audit('session.card_start', v_sess::text,
                                    format('%s#%s test card, DEMO hold PHP 200', ch.ocpp_identity, p_conn));
  return jsonb_build_object('transactionId', p_tx::integer, 'status', 'Accepted', 'sessionId', v_sess);
end $$;
revoke all on function ocpp_private.test_local_start(public.chargers, public.id_tags, integer, bigint, timestamptz, text)
  from public, anon, authenticated;

create or replace function public.cf_id_tag_json(t public.id_tags)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object('id', t.id, 'tag', t.tag, 'label', t.label, 'status', t.status,
    'expiresAt', t.expires_at, 'isTest', t.is_test, 'createdAt', t.created_at));
$$;

create or replace function public.cf_id_tags(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform ocpp_private.require_caller(p_token);
  return (select coalesce(jsonb_agg(public.cf_id_tag_json(t) order by t.created_at, t.id), '[]'::jsonb)
            from public.id_tags t where t.user_id = auth.uid());
end $$;

-- Link a card. Separators are dropped ("04:A2:3B:..." → "04A23B..."). The AX prefix is the
-- server's own session idTags, so it cannot be a card. Linking the same card again is a no-op.
create or replace function public.cf_id_tag_add(p_token text, p_tag text, p_label text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_role  text := ocpp_private.require_caller(p_token);
  v_uid   uuid := auth.uid();
  v_tag   text := upper(regexp_replace(coalesce(p_tag, ''), '[\s:.-]', '', 'g'));
  v_label text := nullif(btrim(coalesce(p_label, '')), '');
  t       public.id_tags%rowtype;
begin
  if v_tag !~ '^[A-Z0-9]{4,20}$' then
    raise exception 'card number must be 4-20 letters or digits' using errcode = '22023';
  end if;
  if v_tag like 'AX%' then
    raise exception 'this card number is reserved' using errcode = '22023';
  end if;
  if v_label is not null and length(v_label) > 40 then
    raise exception 'label must be at most 40 characters' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('cf_id_tag:' || v_uid::text, 0));
  select x.* into t from public.id_tags x where x.tag = v_tag;
  if found then
    if t.user_id <> v_uid then
      raise exception 'this card is already linked to another account' using errcode = '23505';
    end if;
    return public.cf_id_tag_json(t) || jsonb_build_object('created', false);
  end if;
  if (select count(*) from public.id_tags x where x.user_id = v_uid) >= 5 then
    raise exception 'at most 5 cards per account' using errcode = '22023';
  end if;
  insert into public.id_tags (user_id, tag, label) values (v_uid, v_tag, v_label) returning * into t;
  insert into public.audit_logs (actor_id, actor_role, action, target, detail)
  values (v_uid::text, v_role, 'id_tag.add', t.id::text, 'card ending ' || right(v_tag, 4));
  return public.cf_id_tag_json(t) || jsonb_build_object('created', true);
end $$;

-- Block, unblock or rename one's own card. Expired cards stay expired.
create or replace function public.cf_id_tag_update(p_token text, p_id uuid, p_status text, p_label text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_role text := ocpp_private.require_caller(p_token);
  v_uid  uuid := auth.uid();
  t      public.id_tags%rowtype;
begin
  select x.* into t from public.id_tags x where x.id = p_id and x.user_id = v_uid for update;
  if not found then raise exception 'card not found' using errcode = 'P0002'; end if;
  if p_status is not null and p_status not in ('active', 'blocked') then
    raise exception 'status must be active or blocked' using errcode = '22023';
  end if;
  if p_status = 'active' and t.status = 'expired' then
    raise exception 'an expired card cannot be reactivated' using errcode = '55000';
  end if;
  if p_label is not null and length(btrim(p_label)) not between 1 and 40 then
    raise exception 'label must be 1-40 characters' using errcode = '22023';
  end if;
  update public.id_tags set status = coalesce(p_status, status), label = coalesce(nullif(btrim(p_label), ''), label),
                            updated_at = now()
   where id = t.id returning * into t;
  insert into public.audit_logs (actor_id, actor_role, action, target, detail)
  values (v_uid::text, v_role, 'id_tag.update', t.id::text, 'status ' || t.status);
  return public.cf_id_tag_json(t);
end $$;

create or replace function public.cf_id_tag_delete(p_token text, p_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_role text := ocpp_private.require_caller(p_token);
  v_uid  uuid := auth.uid();
  t      public.id_tags%rowtype;
begin
  select x.* into t from public.id_tags x where x.id = p_id and x.user_id = v_uid for update;
  if not found then raise exception 'card not found' using errcode = 'P0002'; end if;
  if exists (select 1 from public.charging_sessions cs where cs.id_tag_id = t.id
              and cs.state in ('starting', 'charging', 'stopping')) then
    raise exception 'this card is in use by an active session' using errcode = '55000';
  end if;
  delete from public.id_tags where id = t.id;
  insert into public.audit_logs (actor_id, actor_role, action, target, detail)
  values (v_uid::text, v_role, 'id_tag.delete', t.id::text, 'card ending ' || right(t.tag, 4));
  return jsonb_build_object('deleted', true, 'id', t.id);
end $$;

-- "Tap my card": called by the Worker right after cf_session_create, instead of RemoteStart.
-- Only a session that is starting with an authorized hold (DEMO today; gateway sessions start
-- remotely after the paid webhook). Repeating it with the same card is a no-op.
create or replace function public.cf_session_arm_card(p_token text, p_session_id uuid, p_id_tag_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_role text := ocpp_private.require_caller(p_token);
  v_uid  uuid := auth.uid();
  s      public.charging_sessions%rowtype;
  t      public.id_tags%rowtype;
  pay    public.payment_transactions%rowtype;
  ch     public.chargers%rowtype;
begin
  select cs.* into s from public.charging_sessions cs where cs.id = p_session_id and cs.user_id = v_uid for update;
  if not found then raise exception 'session not found' using errcode = 'P0002'; end if;
  select x.* into t from public.id_tags x where x.id = p_id_tag_id and x.user_id = v_uid;
  if not found then raise exception 'card not found' using errcode = 'P0002'; end if;
  if s.start_mode = 'card' and s.id_tag_id = t.id and s.state = 'starting' then
    return jsonb_build_object('sessionId', s.id, 'state', s.state, 'startMode', 'card', 'cardTapExpiresAt', s.card_tap_expires_at, 'armed', false);
  end if;
  if s.state <> 'starting' or s.start_mode <> 'remote' or s.ocpp_transaction_id is not null then
    raise exception 'this session cannot wait for a card' using errcode = '55000';
  end if;
  select p.* into pay from public.payment_transactions p where p.id = s.payment_transaction_id;
  if pay.id is null or pay.state <> 'authorized' or pay.gateway is not null then
    raise exception 'card starts need a payment hold that is already in place' using errcode = '55000';
  end if;
  if ocpp_private.id_tag_status(t, now()) <> 'Accepted' then
    raise exception 'this card is blocked or expired' using errcode = '55000';
  end if;
  select c.* into ch from public.chargers c where c.ocpp_identity = s.charger_identity;
  if t.is_test and not ocpp_private.test_local_start_ok(ch) then
    raise exception 'test cards work only on test chargers' using errcode = '42501';
  end if;
  if exists (select 1 from public.charging_sessions cs where cs.id_tag_id = t.id and cs.id <> s.id
              and cs.state in ('starting', 'charging', 'stopping')) then
    raise exception 'this card is in use by another session' using errcode = '55000';
  end if;
  update public.charging_sessions
     set start_mode = 'card', id_tag = t.tag, id_tag_id = t.id, card_tap_expires_at = now() + interval '5 minutes'
   where id = s.id returning * into s;
  insert into public.audit_logs (actor_id, actor_role, action, target, detail)
  values (v_uid::text, v_role, 'session.arm_card', s.id::text, 'card ending ' || right(t.tag, 4));
  return jsonb_build_object('sessionId', s.id, 'state', s.state, 'startMode', 'card', 'cardTapExpiresAt', s.card_tap_expires_at, 'armed', true);
end $$;

-- Armed sessions whose card was not tapped in time: failed, DEMO hold voided.
create or replace function public.ocpp_worker_card_sweep(p_token text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  r   record;
  n   integer := 0;
begin
  perform ocpp_private.assert_worker_token(p_token);
  for r in
    select cs.id, cs.payment_transaction_id from public.charging_sessions cs
     where cs.state = 'starting' and cs.start_mode = 'card' and cs.card_tap_expires_at <= now()
       and cs.ocpp_transaction_id is null
     for update skip locked
  loop
    update public.charging_sessions set state = 'failed', error = 'The card was not tapped within 5 minutes.', stopped_at = now()
     where id = r.id;
    update public.payment_transactions set state = 'voided', updated_at = now()
     where id = r.payment_transaction_id and state = 'authorized';
    n := n + 1;
  end loop;
  if n > 0 then perform ocpp_private.system_audit('session.card_expired', 'sessions', n || ' armed card session(s) expired'); end if;
  return jsonb_build_object('expired', n);
end $$;

-- Conformance suites only (tzi-OCTT create-token): a test card for the test account, with the
-- status the suite asks for. Refuses to touch a real (non-test) card.
create or replace function public.ocpp_worker_test_id_tag(p_token text, p_tag text, p_status text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  cfg    ocpp_private.test_settings%rowtype;
  v_tag  text := upper(coalesce(p_tag, ''));
  v_st   text := case p_status when 'Accepted' then 'active' when 'Blocked' then 'blocked' when 'Expired' then 'expired' end;
  t      public.id_tags%rowtype;
begin
  perform ocpp_private.assert_worker_token(p_token);
  select x.* into cfg from ocpp_private.test_settings x where x.singleton;
  if not found then raise exception 'test sessions are not enabled' using errcode = '42501'; end if;
  if v_tag !~ '^[A-Z0-9]{4,20}$' or v_tag like 'AX%' then raise exception 'invalid idTag' using errcode = '22023'; end if;
  if v_st is null then raise exception 'status must be Accepted, Blocked or Expired' using errcode = '22023'; end if;
  select x.* into t from public.id_tags x where x.tag = v_tag for update;
  if found and not t.is_test then raise exception 'not a test card' using errcode = '42501'; end if;
  insert into public.id_tags (user_id, tag, label, status, is_test)
  values (cfg.test_user_id, v_tag, 'Conformance test card', v_st, true)
  on conflict (tag) do update set status = excluded.status, updated_at = now()
  returning * into t;
  return public.cf_id_tag_json(t);
end $$;

-- Authorize / StartTransaction with cards (0012 version + the RFID paths above).
create or replace function public.ocpp_worker_call(p_token text, p_identity text, p_kind text, p_data jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  ch        public.chargers%rowtype;
  s         public.charging_sessions%rowtype;
  pay       public.payment_transactions%rowtype;
  now_ts    timestamptz := now();
  v_conn    integer;
  v_status  text;
  v_err     text;
  v_tag     text;
  v_tx      text;
  v_meter   bigint;
  v_ts      timestamptz;
  v_energy  numeric;
  v_power   numeric;
  v_soc     numeric;
  v_cost    numeric;
  v_amount  numeric;
  v_limit   boolean := false;
  n         integer;
  tg        public.id_tags%rowtype;
  v_found   boolean;
begin
  perform ocpp_private.assert_worker_token(p_token);
  if p_data is null or jsonb_typeof(p_data) <> 'object' then
    raise exception 'data must be an object' using errcode = '22023';
  end if;

  select * into ch from public.chargers c where c.ocpp_identity = p_identity;
  if not found then
    raise exception 'unknown charger' using errcode = 'P0002';
  end if;
  if ch.is_simulated then
    raise exception 'simulated chargers do not use this endpoint' using errcode = '42501';
  end if;

  v_ts := coalesce((p_data->>'timestamp')::timestamptz, now_ts);

  case p_kind
  when 'connected' then
    update public.chargers set connected = true, ocpp_version = '1.6', last_heartbeat_at = now_ts where id = ch.id;
    return jsonb_build_object('ok', true);

  when 'boot' then
    update public.chargers
       set connected = true,
           last_heartbeat_at = now_ts,
           vendor   = coalesce(left(p_data->>'vendor', 20), vendor),
           model    = coalesce(left(p_data->>'model', 20), model),
           firmware = coalesce(left(p_data->>'firmware', 50), firmware)
     where id = ch.id;
    return jsonb_build_object('ok', true);

  when 'heartbeat' then
    update public.chargers set connected = true, last_heartbeat_at = now_ts where id = ch.id;
    return jsonb_build_object('ok', true);

  when 'status' then
    v_conn   := (p_data->>'connectorId')::integer;
    v_status := p_data->>'status';
    v_err    := left(p_data->>'errorCode', 30);
    if v_conn is null or v_conn < 0 or v_status is null or v_status not in
       ('Available','Preparing','Charging','SuspendedEV','SuspendedEVSE','Finishing','Reserved','Unavailable','Faulted') then
      raise exception 'invalid status payload' using errcode = '22023';
    end if;
    update public.chargers set connected = true, last_heartbeat_at = now_ts where id = ch.id;
    if v_conn = 0 then
      if v_status in ('Unavailable', 'Faulted') then
        update public.connectors set status = v_status, status_updated_at = now_ts where charger_id = ch.id;
      end if;
    else
      update public.connectors set status = v_status, status_updated_at = now_ts
       where charger_id = ch.id and ocpp_connector_id = v_conn;
    end if;
    get diagnostics n = row_count;
    if v_status = 'Faulted' then
      insert into public.alerts (severity, charger_identity, station_id, message)
      values ('critical', p_identity, ch.station_id,
              format('Connector %s faulted%s.', v_conn, case when v_err is not null and v_err <> 'NoError' then format(' (%s)', v_err) else '' end));
    end if;
    return jsonb_build_object('ok', true, 'connectorsUpdated', n);

  when 'disconnected' then
    update public.chargers set connected = false where id = ch.id;
    update public.connectors set status = 'Offline', status_updated_at = now_ts where charger_id = ch.id;
    select count(*) into n from public.charging_sessions cs
     where cs.charger_identity = p_identity and cs.state in ('starting', 'charging', 'stopping');
    if n > 0 then
      insert into public.alerts (severity, charger_identity, station_id, message)
      values ('critical', p_identity, ch.station_id, format('Charger %s disconnected with %s active session(s).', p_identity, n));
    end if;
    return jsonb_build_object('ok', true, 'activeSessions', n);

  when 'authorize' then
    -- 0013: app sessions first (remote starts and armed card taps), then RFID cards.
    v_tag := upper(p_data->>'idTag');
    select cs.* into s from public.charging_sessions cs
     where cs.charger_identity = p_identity and cs.id_tag = v_tag and not cs.is_simulated
       and cs.state in ('starting', 'charging')
     limit 1;
    if found and (s.start_mode = 'remote' or s.state = 'charging') then
      return jsonb_build_object('status', 'Accepted');
    end if;
    select t.* into tg from public.id_tags t where t.tag = v_tag;
    if not found then
      return jsonb_build_object('status', 'Invalid');
    end if;
    v_status := ocpp_private.id_tag_status(tg, now_ts);
    if v_status <> 'Accepted' then
      return jsonb_build_object('status', v_status);
    end if;
    -- An armed card session (the driver chose "tap my card" in the app, hold already in place).
    if s.id is not null and s.card_tap_expires_at > now_ts then
      return jsonb_build_object('status', 'Accepted');
    end if;
    -- Test cards start DEMO sessions on CF-TEST chargers only; a real card needs an armed session.
    return jsonb_build_object('status', case when tg.is_test and ocpp_private.test_local_start_ok(ch) then 'Accepted' else 'Invalid' end);

  when 'start' then
    v_tag   := upper(p_data->>'idTag');
    v_conn  := (p_data->>'connectorId')::integer;
    v_meter := (p_data->>'meterStart')::bigint;
    if v_tag is null or v_conn is null or v_meter is null then
      raise exception 'invalid start payload' using errcode = '22023';
    end if;

    select cs.* into s from public.charging_sessions cs
     where cs.charger_identity = p_identity and cs.id_tag = v_tag and not cs.is_simulated
       and cs.state in ('charging', 'stopping') and cs.meter_start_wh = v_meter
     limit 1;
    if found then
      return jsonb_build_object('transactionId', s.ocpp_transaction_id::integer, 'status', 'Accepted', 'sessionId', s.id, 'duplicate', true);
    end if;

    select cs.* into s from public.charging_sessions cs
      join public.connectors k on k.id = cs.connector_id
     where cs.charger_identity = p_identity and cs.id_tag = v_tag and not cs.is_simulated
       and cs.state = 'starting' and k.charger_id = ch.id and k.ocpp_connector_id = v_conn
       and (cs.start_mode = 'remote' or cs.card_tap_expires_at > now_ts)
     limit 1
     for update of cs;

    v_found := found;
    v_tx := nextval('ocpp_private.transaction_id_seq')::text;
    if v_found and s.start_mode = 'card' then
      select t.* into tg from public.id_tags t where t.id = s.id_tag_id;
      v_status := case when tg.id is null then 'Invalid' else ocpp_private.id_tag_status(tg, now_ts) end;
      if v_status <> 'Accepted' then
        return jsonb_build_object('transactionId', v_tx::integer, 'status', v_status);
      end if;
    end if;
    if not v_found then
      select t.* into tg from public.id_tags t where t.tag = v_tag;
      if found then
        v_status := ocpp_private.id_tag_status(tg, now_ts);
        if v_status <> 'Accepted' then
          return jsonb_build_object('transactionId', v_tx::integer, 'status', v_status);
        end if;
        if tg.is_test and ocpp_private.test_local_start_ok(ch) then
          return ocpp_private.test_local_start(ch, tg, v_conn, v_meter, v_ts, v_tx);
        end if;
      end if;
      insert into public.alerts (severity, charger_identity, station_id, message)
      values ('warning', p_identity, ch.station_id,
              format('Charger started an unrecognised transaction (idTag "%s", connector %s). Rejected.', left(v_tag, 20), v_conn));
      return jsonb_build_object('transactionId', v_tx::integer, 'status', 'Invalid');
    end if;

    update public.charging_sessions
       set ocpp_transaction_id = v_tx, meter_start_wh = v_meter, started_at = v_ts, state = 'charging', error = null
     where id = s.id;
    return jsonb_build_object('transactionId', v_tx::integer, 'status', 'Accepted', 'sessionId', s.id);

  when 'meter' then
    v_tx     := p_data->>'transactionId';
    v_conn   := (p_data->>'connectorId')::integer;
    v_energy := (p_data->>'energyWh')::numeric;
    v_power  := (p_data->>'powerW')::numeric;
    v_soc    := (p_data->>'soc')::numeric;

    if v_tx is not null then
      select cs.* into s from public.charging_sessions cs
       where cs.charger_identity = p_identity and cs.ocpp_transaction_id = v_tx and cs.state in ('charging', 'stopping')
       limit 1
       for update;
    end if;
    if s.id is null and v_conn is not null and v_conn > 0 then
      select cs.* into s from public.charging_sessions cs
        join public.connectors k on k.id = cs.connector_id
       where cs.charger_identity = p_identity and k.charger_id = ch.id and k.ocpp_connector_id = v_conn and cs.state = 'charging'
       limit 1
       for update of cs;
    end if;
    if s.id is null or s.meter_start_wh is null then
      return jsonb_build_object('matched', false);
    end if;

    if v_energy is not null then
      s.energy_wh := greatest(v_energy - s.meter_start_wh, 0);
      s.cost_php  := round(s.energy_wh / 1000 * s.price_per_kwh, 2);
    end if;
    if v_power is not null then s.power_w := v_power; end if;

    if s.state = 'charging' and s.cost_php >= s.limit_php then
      s.state := 'stopping';
      s.stop_reason := coalesce(s.stop_reason, 'LimitReached');
      v_limit := true;
    end if;

    update public.charging_sessions
       set energy_wh = s.energy_wh, cost_php = s.cost_php, power_w = s.power_w, state = s.state, stop_reason = s.stop_reason
     where id = s.id;
    insert into public.meter_values (session_id, at, energy_wh, power_w, soc)
    values (s.id, v_ts, v_energy::bigint, v_power, case when v_soc between 0 and 100 then v_soc end);

    return jsonb_build_object('matched', true, 'sessionId', s.id, 'transactionId', s.ocpp_transaction_id::integer, 'limitReached', v_limit);

  when 'stop' then
    v_tx    := p_data->>'transactionId';
    v_meter := (p_data->>'meterStop')::bigint;
    if v_tx is null then
      raise exception 'invalid stop payload' using errcode = '22023';
    end if;

    select cs.* into s from public.charging_sessions cs
     where cs.charger_identity = p_identity and cs.ocpp_transaction_id = v_tx
     limit 1
     for update;
    if not found then
      return jsonb_build_object('matched', false);
    end if;
    if s.state = 'completed' then
      return jsonb_build_object('matched', true, 'sessionId', s.id, 'duplicate', true);
    end if;
    if s.state not in ('charging', 'stopping') then
      return jsonb_build_object('matched', true, 'sessionId', s.id, 'ignored', s.state);
    end if;

    if v_meter is not null and s.meter_start_wh is not null then
      s.meter_stop_wh := v_meter;
      s.energy_wh := greatest(v_meter - s.meter_start_wh, 0);
      s.cost_php  := round(s.energy_wh / 1000 * s.price_per_kwh, 2);
    end if;
    v_cost := least(s.cost_php, s.limit_php);

    if s.payment_transaction_id is not null then
      select p.* into pay from public.payment_transactions p where p.id = s.payment_transaction_id for update;
      if found and pay.state = 'authorized' then
        if pay.provider = 'demo' then
          v_amount := least(round(v_cost, 2), pay.hold_amount);
          if v_amount <= 0 then
            update public.payment_transactions set state = 'voided', captured_amount = 0 where id = pay.id;
            v_cost := 0;
          else
            update public.payment_transactions set state = 'captured', captured_amount = v_amount where id = pay.id;
            v_cost := v_amount;
          end if;
        elsif pay.gateway is null then
          insert into public.alerts (severity, charger_identity, station_id, message)
          values ('critical', p_identity, ch.station_id, format('Session %s stopped but payment %s (%s) was not captured.', s.id, pay.id, pay.provider));
        end if;
        -- Gateway payments: the on_session_end trigger queues the settlement (min(cost, hold)).
      end if;
    end if;

    update public.charging_sessions
       set meter_stop_wh = s.meter_stop_wh, energy_wh = s.energy_wh, cost_php = v_cost, power_w = 0,
           stopped_at = v_ts, stop_reason = coalesce(s.stop_reason, left(p_data->>'reason', 40), 'Local'),
           state = 'completed', error = null
     where id = s.id;
    return jsonb_build_object('matched', true, 'sessionId', s.id, 'costPhp', v_cost);

  when 'stop_failed' then
    v_tx := p_data->>'transactionId';
    update public.charging_sessions cs
       set state = 'charging', error = left(coalesce(p_data->>'error', 'Charger did not accept the stop request.'), 200)
     where cs.charger_identity = p_identity and cs.ocpp_transaction_id = v_tx and cs.state = 'stopping';
    get diagnostics n = row_count;
    if n > 0 then
      insert into public.alerts (severity, charger_identity, station_id, message)
      values ('warning', p_identity, ch.station_id, format('Stop request for transaction %s failed: %s', v_tx, left(coalesce(p_data->>'error', 'unknown'), 120)));
    end if;
    return jsonb_build_object('ok', true, 'reverted', n);

  else
    raise exception 'unknown kind %', p_kind using errcode = '22023';
  end case;
end
$$;

-- Staff session list: neither the idTag nor the linked card id (0009 version minus id_tag_id).
create or replace function public.cf_control_sessions(p_token text, p_limit integer default 200)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, false);
begin
  return coalesce((select jsonb_agg(to_jsonb(x) - 'id_tag' - 'id_tag_id' order by x.created_at desc)
    from (select * from public.charging_sessions order by created_at desc limit greatest(1, least(coalesce(p_limit, 200), 200))) x), '[]'::jsonb);
end $$;

revoke all on function public.ocpp_worker_call(text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.ocpp_worker_call(text, text, text, jsonb) to anon, service_role;

revoke all on function public.cf_id_tag_json(public.id_tags) from public, anon;
grant execute on function public.cf_id_tag_json(public.id_tags) to authenticated, service_role;
do $$
declare f text;
begin
  foreach f in array array['public.cf_id_tags(text)', 'public.cf_id_tag_add(text, text, text)',
                           'public.cf_id_tag_update(text, uuid, text, text)', 'public.cf_id_tag_delete(text, uuid)',
                           'public.cf_session_arm_card(text, uuid, uuid)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
  foreach f in array array['public.ocpp_worker_card_sweep(text)', 'public.ocpp_worker_test_id_tag(text, text, text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to anon, service_role', f);
  end loop;
end $$;

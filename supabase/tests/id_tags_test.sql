-- RFID cards (0013) as anon (Worker token) and drivers: linking rules, armed "tap my card"
-- sessions on a live charger, test-card local starts on CF-TEST, Blocked/Expired answers,
-- expiry sweep, conformance test tokens and role gates. One transaction, rolled back.
\set ON_ERROR_STOP 1
begin;

\ir helpers.psql

insert into ctx values ('T', 'tttttttttttttttttttttttttttttttttttttttt'),
  ('D',  'd0000000-0000-0000-0000-000000000021'),
  ('D2', 'd0000000-0000-0000-0000-000000000022');
insert into auth.users (id, email) select v::uuid, k || '@card.test.ph' from ctx where k in ('D','D2');
insert into ocpp_private.billing_settings (singleton, allow_demo_on_live, max_starts_per_min) values (true, true, 60)
  on conflict (singleton) do update set allow_demo_on_live = true, max_starts_per_min = 60;
insert into ocpp_private.test_settings (singleton, test_user_id, price_per_kwh) values (true, pg_temp.c('D')::uuid, 20)
  on conflict (singleton) do update set test_user_id = excluded.test_user_id, price_per_kwh = 20;

insert into public.stations (id, name, address, city, lat, lng, listing_status) values
  ('stn-card-test', 'Card test', 'Test address', 'Davao', 7.07, 125.6, 'draft'),
  ('stn-card-live', 'Card live', 'Live address', 'Davao', 7.08, 125.61, 'approved');
insert into public.tariffs (id, station_id, price_per_kwh) values ('trf-card-live', 'stn-card-live', 25);
insert into public.chargers (id, station_id, ocpp_identity, connected, commissioned) values
  ('chg-card-test', 'stn-card-test', 'CF-TEST-CARD', true, false),
  ('chg-card-live', 'stn-card-live', 'CP-CARD-LIVE', true, true);
insert into public.connectors (id, charger_id, station_id, ocpp_connector_id, label, type, current_type, power_kw, status, tariff_id)
select 'con-ct-' || n, 'chg-card-test', 'stn-card-test', n, 'T' || n, 'Type2', 'AC', 7.4, 'Available', null from generate_series(1, 2) n;
insert into public.connectors (id, charger_id, station_id, ocpp_connector_id, label, type, current_type, power_kw, status, tariff_id)
select 'con-cl-' || n, 'chg-card-live', 'stn-card-live', n, 'L' || n, 'Type2', 'AC', 7.4, 'Available', 'trf-card-live' from generate_series(1, 2) n;

create function pg_temp.d(p_who text, p_sql text) returns text language sql as $$
  select pg_temp.try_as('authenticated', pg_temp.c(p_who), replace(p_sql, '$T', quote_literal(pg_temp.c('T'))));
$$;
create function pg_temp.w(p_sql text) returns text language sql as $$
  select pg_temp.try_as('anon', null, replace(p_sql, '$T', quote_literal(pg_temp.c('T'))));
$$;
create function pg_temp.call(p_identity text, p_kind text, p_data jsonb) returns text language sql as $$
  select pg_temp.w(format('select public.ocpp_worker_call($T, %L, %L, %L::jsonb)::text', p_identity, p_kind, p_data));
$$;
create function pg_temp.auth(p_identity text, p_tag text) returns text language sql as $$
  select pg_temp.call(p_identity, 'authorize', jsonb_build_object('idTag', p_tag))::jsonb ->> 'status';
$$;
create function pg_temp.start(p_identity text, p_conn int, p_tag text, p_meter int) returns jsonb language sql as $$
  select pg_temp.call(p_identity, 'start', jsonb_build_object('idTag', p_tag, 'connectorId', p_conn, 'meterStart', p_meter))::jsonb;
$$;
create function pg_temp.j(p_k text, p_f text) returns text language sql as $$ select pg_temp.c(p_k)::jsonb ->> p_f $$;

-- Role gates ----------------------------------------------------------------------
select pg_temp.chk('anon cannot link a card', pg_temp.w('select public.cf_id_tag_add($T, ''04A23B9C'', null)::text'), 'ERR 42501 permission denied%');
select pg_temp.chk('browser cannot call ' || f, pg_temp.d('D', format('select public.%s::text', f)), 'ERR 42501 permission denied%')
from (values ('ocpp_worker_card_sweep($T)'), ('ocpp_worker_test_id_tag($T, ''AABBCC01'', ''Accepted'')')) x(f);
select pg_temp.chk('driver functions need the Worker token', pg_temp.d('D', format('select public.cf_id_tags(%L)::text', repeat('x', 40))), 'ERR 42501 forbidden%');
select pg_temp.chk('browser cannot insert a card directly', pg_temp.d('D',
  format('insert into public.id_tags (user_id, tag) values (%L, ''DEADBEEF'') returning id::text', pg_temp.c('D'))), 'ERR 42501 permission denied%');

-- Linking ---------------------------------------------------------------------------
insert into ctx values ('C1', pg_temp.d('D', 'select public.cf_id_tag_add($T, ''04:a2:3b:9c'', ''Blue card'')::text'));
select pg_temp.chk('card linked, separators dropped, upper case', pg_temp.j('C1', 'tag') || '/' || pg_temp.j('C1', 'label') || '/' || pg_temp.j('C1', 'created'), '04A23B9C/Blue card/true');
select pg_temp.chk('linking again is a no-op', pg_temp.d('D', 'select public.cf_id_tag_add($T, ''04A23B9C'', null)::jsonb ->> ''created'''), 'false');
select pg_temp.chk('another account cannot take the card', pg_temp.d('D2', 'select public.cf_id_tag_add($T, ''04a23b9c'', null)::text'), 'ERR 23505 this card is already linked to another account%');
select pg_temp.chk('too short refused', pg_temp.d('D', 'select public.cf_id_tag_add($T, ''AB1'', null)::text'), 'ERR 22023 card number must be 4-20%');
select pg_temp.chk('server tag prefix reserved', pg_temp.d('D', 'select public.cf_id_tag_add($T, ''AX1234567890'', null)::text'), 'ERR 22023 this card number is reserved%');
select pg_temp.chk('symbols refused', pg_temp.d('D', 'select public.cf_id_tag_add($T, ''04A2#B9C'', null)::text'), 'ERR 22023 card number must be%');
select pg_temp.d('D', format('select public.cf_id_tag_add($T, %L, null)::text', 'CARDX' || n)) from generate_series(1, 4) n;
select pg_temp.chk('at most 5 cards', pg_temp.d('D', 'select public.cf_id_tag_add($T, ''CARDX9'', null)::text'), 'ERR 22023 at most 5 cards%');
select pg_temp.chk('driver lists only own cards', pg_temp.d('D2', 'select jsonb_array_length(public.cf_id_tags($T))::text'), '0');
select pg_temp.chk('RLS: other driver reads none', pg_temp.d('D2', 'select count(*)::text from public.id_tags'), '0');
select pg_temp.chk('RLS: owner reads own', pg_temp.d('D', 'select count(*)::text from public.id_tags'), '5');
select pg_temp.chk('other account cannot block the card', pg_temp.d('D2', format('select public.cf_id_tag_update($T, %L, ''blocked'', null)::text', pg_temp.j('C1', 'id'))), 'ERR P0002 card not found%');
select pg_temp.chk('invalid status refused', pg_temp.d('D', format('select public.cf_id_tag_update($T, %L, ''expired'', null)::text', pg_temp.j('C1', 'id'))), 'ERR 22023 status must be active or blocked%');

-- A card alone on a live charger: never a start --------------------------------------
select pg_temp.chk('unknown card → Invalid', pg_temp.auth('CP-CARD-LIVE', 'FFFF0000'), 'Invalid');
select pg_temp.chk('linked card without an armed session → Invalid', pg_temp.auth('CP-CARD-LIVE', '04a23b9c'), 'Invalid');
select pg_temp.chk('StartTransaction with the card alone → Invalid', pg_temp.start('CP-CARD-LIVE', 1, '04A23B9C', 0) ->> 'status', 'Invalid');
select pg_temp.chk('…and no session or payment was created', (select count(*)::text from public.charging_sessions where charger_identity = 'CP-CARD-LIVE'), '0');

-- Armed session: tap my card -----------------------------------------------------------
insert into ctx values ('S1', pg_temp.d('D', 'select public.cf_session_create($T, ''con-cl-1'', 100, ''demo'', ''card-key-0001'')::text'));
select pg_temp.chk('DEMO session starting with a hold', pg_temp.j('S1', 'state'), 'starting');
select pg_temp.chk('another driver cannot arm the session', pg_temp.d('D2', format('select public.cf_session_arm_card($T, %L, %L)::text', pg_temp.j('S1', 'sessionId'), pg_temp.j('C1', 'id'))), 'ERR P0002 session not found%');
select pg_temp.chk('a card of another account cannot be used',
  pg_temp.d('D', format('select public.cf_session_arm_card($T, %L, gen_random_uuid())::text', pg_temp.j('S1', 'sessionId'))), 'ERR P0002 card not found%');
insert into ctx values ('A1', pg_temp.d('D', format('select public.cf_session_arm_card($T, %L, %L)::text', pg_temp.j('S1', 'sessionId'), pg_temp.j('C1', 'id'))));
select pg_temp.chk('armed: card mode, 5 minutes to tap', pg_temp.j('A1', 'startMode') || '/' || pg_temp.j('A1', 'armed') || '/' ||
  ((pg_temp.j('A1', 'cardTapExpiresAt'))::timestamptz between now() + interval '4 minutes 59 seconds' and now() + interval '5 minutes 1 second')::text, 'card/true/true');
select pg_temp.chk('arming again is a no-op', pg_temp.d('D', format('select public.cf_session_arm_card($T, %L, %L)::jsonb ->> ''armed''', pg_temp.j('S1', 'sessionId'), pg_temp.j('C1', 'id'))), 'false');
select pg_temp.chk('the session idTag is now the card', (select id_tag from public.charging_sessions where id = pg_temp.j('S1', 'sessionId')::uuid), '04A23B9C');
select pg_temp.chk('the card on another charger → Invalid', pg_temp.auth('CF-TEST-CARD', '04A23B9C'), 'Invalid');
select pg_temp.chk('tap (lower case) → Accepted', pg_temp.auth('CP-CARD-LIVE', '04a23b9c'), 'Accepted');
select pg_temp.chk('StartTransaction on the wrong connector → Invalid', pg_temp.start('CP-CARD-LIVE', 2, '04A23B9C', 10) ->> 'status', 'Invalid');
insert into ctx values ('X1', pg_temp.start('CP-CARD-LIVE', 1, '04A23B9C', 10)::text);
select pg_temp.chk('StartTransaction → Accepted, the armed session', pg_temp.j('X1', 'status') || '/' || pg_temp.j('X1', 'sessionId'), 'Accepted/' || pg_temp.j('S1', 'sessionId'));
select pg_temp.chk('session charging', (select state::text from public.charging_sessions where id = pg_temp.j('S1', 'sessionId')::uuid), 'charging');
select pg_temp.chk('repeated StartTransaction is the same transaction', pg_temp.start('CP-CARD-LIVE', 1, '04A23B9C', 10) ->> 'duplicate', 'true');
select pg_temp.chk('card in use cannot be deleted', pg_temp.d('D', format('select public.cf_id_tag_delete($T, %L)::text', pg_temp.j('C1', 'id'))), 'ERR 55000 this card is in use%');
select pg_temp.call('CP-CARD-LIVE', 'stop', jsonb_build_object('transactionId', pg_temp.j('X1', 'transactionId'), 'meterStop', 2010));
select pg_temp.chk('stop: DEMO capture of 2 kWh × 25', (select state::text || '/' || captured_amount::text from public.payment_transactions
  where id = (select payment_transaction_id from public.charging_sessions where id = pg_temp.j('S1', 'sessionId')::uuid)), 'captured/50.00');

-- Blocked and expired ---------------------------------------------------------------
insert into ctx values ('S2', pg_temp.d('D', 'select public.cf_session_create($T, ''con-cl-1'', 100, ''demo'', ''card-key-0002'')::text'));
select pg_temp.d('D', format('select public.cf_session_arm_card($T, %L, %L)::text', pg_temp.j('S2', 'sessionId'), pg_temp.j('C1', 'id')));
select pg_temp.d('D', format('select public.cf_id_tag_update($T, %L, ''blocked'', null)::text', pg_temp.j('C1', 'id')));
select pg_temp.chk('blocked card → Blocked, even with an armed session', pg_temp.auth('CP-CARD-LIVE', '04A23B9C'), 'Blocked');
select pg_temp.chk('blocked card StartTransaction → Blocked, not charging', (pg_temp.start('CP-CARD-LIVE', 1, '04A23B9C', 20) ->> 'status') || '/' ||
  (select state::text from public.charging_sessions where id = pg_temp.j('S2', 'sessionId')::uuid), 'Blocked/starting');
insert into ctx values ('S3', pg_temp.d('D', 'select public.cf_session_create($T, ''con-cl-2'', 100, ''demo'', ''card-key-0003'')::text'));
select pg_temp.chk('a blocked card cannot be armed', pg_temp.d('D', format('select public.cf_session_arm_card($T, %L, %L)::text', pg_temp.j('S3', 'sessionId'), pg_temp.j('C1', 'id'))), 'ERR 55000 this card is blocked or expired%');
select pg_temp.d('D', format('select public.cf_id_tag_update($T, %L, ''active'', null)::text', pg_temp.j('C1', 'id')));
update public.id_tags set expires_at = now() - interval '1 second' where tag = 'CARDX1';
select pg_temp.chk('card past its expiry → Expired', pg_temp.auth('CP-CARD-LIVE', 'CARDX1'), 'Expired');
update public.id_tags set status = 'expired' where tag = 'CARDX2';
select pg_temp.chk('expired card cannot be reactivated', pg_temp.d('D', format('select public.cf_id_tag_update($T, %L, ''active'', null)::text',
  (select id from public.id_tags where tag = 'CARDX2'))), 'ERR 55000 an expired card cannot be reactivated%');

-- Expiry sweep: S2 not tapped in time → failed, DEMO hold voided; driver cancel of S3 still works.
update public.charging_sessions set card_tap_expires_at = now() - interval '1 second' where id = pg_temp.j('S2', 'sessionId')::uuid;
select pg_temp.chk('an expired armed session is not accepted', pg_temp.auth('CP-CARD-LIVE', '04A23B9C'), 'Invalid');
select pg_temp.chk('sweep expires one session', pg_temp.w('select public.ocpp_worker_card_sweep($T)::jsonb ->> ''expired'''), '1');
select pg_temp.chk('…failed with the hold voided', (select cs.state::text || '/' || p.state::text from public.charging_sessions cs
  join public.payment_transactions p on p.id = cs.payment_transaction_id where cs.id = pg_temp.j('S2', 'sessionId')::uuid), 'failed/voided');
select pg_temp.chk('sweep again does nothing', pg_temp.w('select public.ocpp_worker_card_sweep($T)::jsonb ->> ''expired'''), '0');
select pg_temp.chk('a reactivated card can be armed again',
  pg_temp.d('D', format('select public.cf_session_arm_card($T, %L, %L)::text', pg_temp.j('S3', 'sessionId'), pg_temp.j('C1', 'id'))), '%"armed": true%');

-- Test cards on CF-TEST (conformance suites) ------------------------------------------
select pg_temp.chk('test token: wrong status refused', pg_temp.w('select public.ocpp_worker_test_id_tag($T, ''AABBCC01'', ''Weird'')::text'), 'ERR 22023 status must be%');
select pg_temp.chk('test token cannot overwrite a real card', pg_temp.w('select public.ocpp_worker_test_id_tag($T, ''04A23B9C'', ''Blocked'')::text'), 'ERR 42501 not a test card%');
select pg_temp.w('select public.ocpp_worker_test_id_tag($T, ''AABBCC01'', ''Accepted'')::text');
select pg_temp.w('select public.ocpp_worker_test_id_tag($T, ''BLOCKED01'', ''Blocked'')::text');
select pg_temp.w('select public.ocpp_worker_test_id_tag($T, ''EXPIRED01'', ''Expired'')::text');
select pg_temp.chk('test card on CF-TEST → Accepted', pg_temp.auth('CF-TEST-CARD', 'AABBCC01'), 'Accepted');
select pg_temp.chk('test card on a live charger → Invalid', pg_temp.auth('CP-CARD-LIVE', 'AABBCC01'), 'Invalid');
select pg_temp.chk('Blocked token', pg_temp.auth('CF-TEST-CARD', 'BLOCKED01'), 'Blocked');
select pg_temp.chk('Expired token', pg_temp.auth('CF-TEST-CARD', 'EXPIRED01'), 'Expired');
insert into ctx values ('X2', pg_temp.start('CF-TEST-CARD', 1, 'AABBCC01', 1000)::text);
select pg_temp.chk('local start with a test card → Accepted', pg_temp.j('X2', 'status'), 'Accepted');
select pg_temp.chk('…a DEMO session with a ₱200 DEMO hold at the test price', (select cs.state::text || '/' || cs.start_mode || '/' || cs.price_per_kwh::text || '/' ||
  p.provider || '/' || p.is_demo::text || '/' || p.hold_amount::text
  from public.charging_sessions cs join public.payment_transactions p on p.id = cs.payment_transaction_id
  where cs.id = pg_temp.j('X2', 'sessionId')::uuid), 'charging/card/20.00/demo/true/200.00');
select pg_temp.chk('repeated StartTransaction → same transaction', (pg_temp.start('CF-TEST-CARD', 1, 'AABBCC01', 1000) ->> 'transactionId'), pg_temp.j('X2', 'transactionId'));
select pg_temp.chk('second local start on a busy connector → ConcurrentTx', pg_temp.start('CF-TEST-CARD', 1, 'AABBCC01', 5000) ->> 'status', 'ConcurrentTx');
select pg_temp.call('CF-TEST-CARD', 'stop', jsonb_build_object('transactionId', pg_temp.j('X2', 'transactionId'), 'meterStop', 2000));
select pg_temp.chk('test card stop: DEMO capture 1 kWh × 20', (select state::text || '/' || captured_amount::text from public.payment_transactions
  where id = (select payment_transaction_id from public.charging_sessions where id = pg_temp.j('X2', 'sessionId')::uuid)), 'captured/20.00');
select pg_temp.chk('blocked test card StartTransaction → Blocked, nothing created', (pg_temp.start('CF-TEST-CARD', 2, 'BLOCKED01', 0) ->> 'status') || '/' ||
  (select count(*)::text from public.charging_sessions where charger_identity = 'CF-TEST-CARD'), 'Blocked/1');
delete from ocpp_private.test_settings;
select pg_temp.chk('test mode off → test card Invalid', pg_temp.auth('CF-TEST-CARD', 'AABBCC01'), 'Invalid');
select pg_temp.chk('test mode off → no local start', pg_temp.start('CF-TEST-CARD', 2, 'AABBCC01', 0) ->> 'status', 'Invalid');

-- Deleting ------------------------------------------------------------------------
select pg_temp.chk('unused card can be deleted', pg_temp.d('D', format('select public.cf_id_tag_delete($T, %L)::jsonb ->> ''deleted''',
  (select id from public.id_tags where tag = 'CARDX3'))), 'true');
select pg_temp.chk('audit: add, update, arm and delete recorded', (select string_agg(distinct action, ',' order by action) from public.audit_logs
  where action in ('id_tag.add', 'id_tag.update', 'id_tag.delete', 'session.arm_card', 'session.card_start', 'session.card_expired')),
  'id_tag.add,id_tag.delete,id_tag.update,session.arm_card,session.card_expired,session.card_start');
select pg_temp.chk('audit never stores a full card number', (select count(*)::text from public.audit_logs where detail like '%04A23B9C%'), '0');

\ir report.psql
rollback;

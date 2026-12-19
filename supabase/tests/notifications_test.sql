-- Notifications (0017): triggers enqueue once per event, preferences, own-rows RLS, worker claim
-- (token, skip locked, backoff), result write-back, retry limit. One transaction, rolled back.
\set ON_ERROR_STOP 1
begin;

\ir helpers.psql

insert into ctx values ('T', 'tttttttttttttttttttttttttttttttttttttttt'),
  ('D',  'd0000000-0000-0000-0000-000000000051'),
  ('D2', 'd0000000-0000-0000-0000-000000000052'),
  ('OW', 'b0000000-0000-0000-0000-000000000051');
insert into auth.users (id, email) select v::uuid, k || '@ntf.test.ph' from ctx where k in ('D','D2','OW');
update public.profiles set role = 'owner' where id = pg_temp.c('OW')::uuid;

create function pg_temp.w(p_sql text) returns text language sql as $$ select pg_temp.try_as('anon', null, replace(p_sql, '$T', quote_literal(pg_temp.c('T')))) $$;
create function pg_temp.as_(p_who text, p_sql text) returns text language sql as $$ select pg_temp.try_as('authenticated', pg_temp.c(p_who), p_sql) $$;
create function pg_temp.n(p_who text, p_event text) returns text language sql as $$
  select count(*)::text from public.notifications where user_id = pg_temp.c(p_who)::uuid and event = p_event $$;

select pg_temp.chk('welcome queued on sign-up', pg_temp.n('D', 'welcome'), '1');

-- Fixtures: a station of OW with one connector, a session for D.
insert into public.stations (id, owner_id, name, address, city, lat, lng, listing_status) values ('stn-ntf', pg_temp.c('OW')::uuid, 'Notify test', 'Addr', 'Davao', 7.07, 125.6, 'pending');
insert into public.chargers (id, station_id, ocpp_identity, connected, commissioned) values ('chg-ntf', 'stn-ntf', 'CF-TEST-NTF', true, false);
insert into public.connectors (id, charger_id, station_id, ocpp_connector_id, label, type, current_type, power_kw, status)
values ('con-ntf', 'chg-ntf', 'stn-ntf', 1, 'A', 'Type2', 'AC', 7.4, 'Available');
insert into public.charging_sessions (id, user_id, station_id, connector_id, charger_identity, state, limit_php, price_per_kwh)
values ('50000000-0000-0000-0000-000000000051', pg_temp.c('D')::uuid, 'stn-ntf', 'con-ntf', 'CF-TEST-NTF', 'starting', 100, 20);

update public.charging_sessions set state = 'charging' where id = '50000000-0000-0000-0000-000000000051';
update public.charging_sessions set state = 'charging', energy_wh = 10 where id = '50000000-0000-0000-0000-000000000051';
select pg_temp.chk('charging_started once (state unchanged → no repeat)', pg_temp.n('D', 'charging_started'), '1');
update public.charging_sessions set state = 'completed', energy_wh = 2500, cost_php = 50 where id = '50000000-0000-0000-0000-000000000051';
select pg_temp.chk('charging_completed queued', pg_temp.n('D', 'charging_completed'), '1');
select pg_temp.chk('completed data carries cost', (select data->>'costPhp' from public.notifications where event = 'charging_completed' and user_id = pg_temp.c('D')::uuid), '50.00');

update public.stations set listing_status = 'approved' where id = 'stn-ntf';
select pg_temp.chk('owner gets station_approved', pg_temp.n('OW', 'station_approved'), '1');
insert into public.alerts (severity, charger_identity, station_id, message) values ('critical', 'CF-TEST-NTF', 'stn-ntf', 'Charger offline');
insert into public.alerts (severity, station_id, message) values ('info', 'stn-ntf', 'just info');
select pg_temp.chk('owner gets maintenance_alert for critical only', pg_temp.n('OW', 'maintenance_alert'), '1');

-- Preferences: D2 opts out → row kept as skipped (inbox), never claimed.
select pg_temp.chk('D2 can set own preference', pg_temp.as_('D2', format('insert into public.notification_preferences (user_id, email) values (%L, false) returning email::text', pg_temp.c('D2'))), 'false');
select pg_temp.chk('D cannot set D2 preference', pg_temp.as_('D', format('insert into public.notification_preferences (user_id, email) values (%L, true) returning 1', pg_temp.c('D2'))), 'ERR 42501%');
select ocpp_private.notify(pg_temp.c('D2')::uuid, 'refund_completed', 'r-1', '{}');
select pg_temp.chk('opted-out row is skipped', (select status from public.notifications where dedupe_key = 'refund_completed:r-1'), 'skipped');

-- RLS
select pg_temp.chk('D sees only own notifications', pg_temp.as_('D', 'select count(*)::text from public.notifications where user_id <> auth.uid()'), '0');
select pg_temp.chk('D sees own', (pg_temp.as_('D', 'select count(*) from public.notifications')::int >= 3)::text, 'true');
select pg_temp.chk('anon sees none', pg_temp.try_as('anon', null, 'select count(*)::text from public.notifications'), 'ERR 42501%');
select pg_temp.chk('D can mark read', pg_temp.as_('D', 'update public.notifications set read_at = now() where event = ''welcome'' returning 1'), '1');
select pg_temp.chk('D cannot change status', pg_temp.as_('D', 'update public.notifications set status = ''sent'' returning 1'), 'ERR 42501%');
select pg_temp.chk('D cannot insert', pg_temp.as_('D', format('insert into public.notifications (user_id, event, dedupe_key) values (%L, ''welcome'', ''x'') returning 1', pg_temp.c('D'))), 'ERR 42501%');
select pg_temp.chk('driver cannot claim', pg_temp.as_('D', 'select count(*)::text from public.ocpp_worker_notifications_due(''tttttttttttttttttttttttttttttttttttttttt'', 5)'), 'ERR 42501%');

-- Worker claim
select pg_temp.chk('wrong token refused', pg_temp.w('select count(*)::text from public.ocpp_worker_notifications_due(''wrong-token-wrong-token-wrong-token-xx'', 5)'), 'ERR 42501 forbidden%');
create temp table claimed as select * from public.ocpp_worker_notifications_due('tttttttttttttttttttttttttttttttttttttttt', 50);
select pg_temp.chk('claims queued rows with email', (select count(*)::text from claimed where email like '%@ntf.test.ph' and event = 'charging_completed'), '1');
select pg_temp.chk('skipped rows are never claimed', (select count(*)::text from claimed where event = 'refund_completed'), '0');
select pg_temp.chk('second claim gets nothing (sending + backoff)', pg_temp.w('select count(*)::text from public.ocpp_worker_notifications_due($T, 50)'), '0');
select pg_temp.chk('ok result → sent', pg_temp.w(format('select public.ocpp_worker_notification_result($T, %L, true, ''log'', ''ref-1'', null) ->> ''status''', (select id from claimed where event = 'charging_completed'))), 'sent');
select pg_temp.chk('repeat result is not_found (no double write)', pg_temp.w(format('select public.ocpp_worker_notification_result($T, %L, true, ''log'', ''ref-1'', null) ->> ''status''', (select id from claimed where event = 'charging_completed'))), 'not_found');
select pg_temp.chk('failure → queued for retry', pg_temp.w(format('select public.ocpp_worker_notification_result($T, %L, false, ''log'', null, ''timeout'') ->> ''status''', (select id from claimed where event = 'charging_started'))), 'queued');
select pg_temp.chk('permanent failure → failed', pg_temp.w(format('select public.ocpp_worker_notification_result($T, %L, false, ''log'', null, ''bad address'', true) ->> ''status''', (select id from claimed where event = 'station_approved'))), 'failed');
update public.notifications set status = 'sending', attempts = 6 where id = (select id from claimed where event = 'maintenance_alert');
select pg_temp.chk('6th failure → failed', pg_temp.w(format('select public.ocpp_worker_notification_result($T, %L, false, ''log'', null, ''x'') ->> ''status''', (select id from claimed where event = 'maintenance_alert'))), 'failed');
update public.notifications set next_attempt_at = now() - interval '1 second' where id = (select id from claimed where event = 'charging_started');
select pg_temp.chk('retry becomes due again', pg_temp.w('select count(*)::text from public.ocpp_worker_notifications_due($T, 50) where event = ''charging_started'''), '1');
update public.notifications set next_attempt_at = now() - interval '1 second' where id = (select id from claimed where event = 'charging_started');
select pg_temp.chk('crashed run (stuck sending) is reclaimed at retry time', pg_temp.w('select attempts::text from public.ocpp_worker_notifications_due($T, 50) where event = ''charging_started'''), '3');

-- Inbox functions
select pg_temp.chk('inbox lists own items only', pg_temp.as_('D', 'select (select count(*) from jsonb_array_elements(public.cf_notifications() -> ''items'') e where e->>''event'' = ''maintenance_alert'')::text'), '0');
select pg_temp.chk('inbox unread count', pg_temp.as_('D', 'select (public.cf_notifications() ->> ''unread'')'), '2');
select pg_temp.chk('D2 inbox shows email off', pg_temp.as_('D2', 'select public.cf_notifications() ->> ''email'''), 'false');
select pg_temp.chk('mark D2 ids from D changes nothing', pg_temp.as_('D', format('select public.cf_notifications_read(array[%L]::uuid[]) ->> ''marked''', (select id from public.notifications where user_id = pg_temp.c('D2')::uuid limit 1))), '0');
select pg_temp.chk('mark all read', pg_temp.as_('D', 'select public.cf_notifications_read() ->> ''marked'''), '2');
select pg_temp.chk('then unread 0', pg_temp.as_('D', 'select public.cf_notifications() ->> ''unread'''), '0');
select pg_temp.chk('anon cannot read inbox', pg_temp.try_as('anon', null, 'select public.cf_notifications()::text'), 'ERR 42501%');
select pg_temp.chk('prefs set on', pg_temp.as_('D2', 'select public.cf_notification_prefs_set(true) ->> ''email'''), 'true');
select pg_temp.chk('prefs null refused', pg_temp.as_('D2', 'select public.cf_notification_prefs_set(null)::text'), 'ERR 22023%');
select pg_temp.chk('anon cannot set prefs', pg_temp.try_as('anon', null, 'select public.cf_notification_prefs_set(true)::text'), 'ERR 42501%');

-- Staff health view (0023)
insert into ctx values ('OP', 'c0000000-0000-0000-0000-000000000051');
insert into auth.users (id, email) values (pg_temp.c('OP')::uuid, 'op@ntf.test.ph');
update public.profiles set role = 'operator' where id = pg_temp.c('OP')::uuid;
select pg_temp.chk('driver cannot read delivery health', pg_temp.as_('D', format('select public.cf_control_notification_health(%L)::text', pg_temp.c('T'))), 'ERR 42501%');
select pg_temp.chk('operator sees failed count', pg_temp.as_('OP', format('select public.cf_control_notification_health(%L) -> ''counts'' ->> ''failed''', pg_temp.c('T'))), '2');
select pg_temp.chk('failures show domain only, never the full address', (pg_temp.as_('OP', format('select public.cf_control_notification_health(%L)::text', pg_temp.c('T'))) not like '%@ntf.test.ph%')::text, 'true');

\ir report.psql
rollback;

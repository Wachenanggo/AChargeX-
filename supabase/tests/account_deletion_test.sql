-- Account deletion (0018): request/cancel/status as the user, blockers, admin-only completion that
-- removes personal data and keeps financial records. One transaction, rolled back.
\set ON_ERROR_STOP 1
begin;

\ir helpers.psql

insert into ctx values ('T', 'tttttttttttttttttttttttttttttttttttttttt'),
  ('D',  'd0000000-0000-0000-0000-000000000061'),
  ('D2', 'd0000000-0000-0000-0000-000000000062'),
  ('OW', 'b0000000-0000-0000-0000-000000000061'),
  ('OP', 'c0000000-0000-0000-0000-000000000061'),
  ('AD', 'e0000000-0000-0000-0000-000000000061');
insert into auth.users (id, email) select v::uuid, k || '@del.test.ph' from ctx where k in ('D','D2','OW','OP','AD');
update public.profiles set role = 'owner' where id = pg_temp.c('OW')::uuid;
update public.profiles set role = 'operator' where id = pg_temp.c('OP')::uuid;
update public.profiles set role = 'admin' where id = pg_temp.c('AD')::uuid;

create function pg_temp.as_(p_who text, p_sql text) returns text language sql as $$
  select pg_temp.try_as('authenticated', pg_temp.c(p_who), replace(p_sql, '$T', quote_literal(pg_temp.c('T')))) $$;

insert into public.stations (id, owner_id, name, address, city, lat, lng, listing_status) values ('stn-del', pg_temp.c('OW')::uuid, 'Del test', 'Addr', 'Davao', 7.07, 125.6, 'approved');
insert into public.chargers (id, station_id, ocpp_identity, connected, commissioned) values ('chg-del', 'stn-del', 'CF-TEST-DEL', true, false);
insert into public.connectors (id, charger_id, station_id, ocpp_connector_id, label, type, current_type, power_kw, status)
values ('con-del', 'chg-del', 'stn-del', 1, 'A', 'Type2', 'AC', 7.4, 'Available');
insert into public.vehicles (user_id, make, model, connectors) values (pg_temp.c('D')::uuid, 'BYD', 'Dolphin', array['CCS2']);
insert into public.charging_sessions (id, user_id, station_id, connector_id, charger_identity, state, limit_php, price_per_kwh, cost_php)
values ('50000000-0000-0000-0000-000000000061', pg_temp.c('D')::uuid, 'stn-del', 'con-del', 'CF-TEST-DEL', 'charging', 100, 20, 0);

select pg_temp.chk('anon refused', pg_temp.try_as('anon', null, 'select public.cf_account_deletion(''status'')::text'), 'ERR 42501%');
select pg_temp.chk('status none', pg_temp.as_('D', 'select public.cf_account_deletion(''status'') ->> ''status'''), 'none');
select pg_temp.chk('bad action refused', pg_temp.as_('D', 'select public.cf_account_deletion(''drop'')::text'), 'ERR 22023%');
select pg_temp.chk('request', pg_temp.as_('D', 'select public.cf_account_deletion(''request'', ''moving away'') ->> ''status'''), 'requested');
select pg_temp.chk('repeat request keeps one open request', (pg_temp.as_('D', 'select public.cf_account_deletion(''request'')::text') is not null and (select count(*) from public.account_deletion_requests where user_id = pg_temp.c('D')::uuid) = 1)::text, 'true');
select pg_temp.chk('blocker: active session shown', pg_temp.as_('D', 'select public.cf_account_deletion(''status'') -> ''blockers'' ->> 0'), 'active_session');
select pg_temp.chk('D2 cannot see D request', pg_temp.as_('D2', 'select count(*)::text from public.account_deletion_requests'), '0');
select pg_temp.chk('driver cannot list requests', pg_temp.as_('D2', 'select public.cf_admin_account_deletions($T)::text'), 'ERR 42501%');
select pg_temp.chk('operator cannot list requests', pg_temp.as_('OP', 'select public.cf_admin_account_deletions($T)::text'), 'ERR 42501 administrators only%');
select pg_temp.chk('admin lists with blockers', pg_temp.as_('AD', 'select public.cf_admin_account_deletions($T) -> 0 -> ''blockers'' ->> 0'), 'active_session');
insert into ctx values ('RQ', (select id::text from public.account_deletion_requests where user_id = pg_temp.c('D')::uuid and status = 'requested'));
select pg_temp.chk('completion refused while charging', pg_temp.as_('AD', format('select public.cf_admin_account_delete_complete($T, %L)::text', pg_temp.c('RQ'))), 'ERR 55000 cannot delete yet: active_session%');
update public.charging_sessions set state = 'completed', cost_php = 40 where id = '50000000-0000-0000-0000-000000000061';
select pg_temp.chk('operator cannot complete', pg_temp.as_('OP', format('select public.cf_admin_account_delete_complete($T, %L)::text', pg_temp.c('RQ'))), 'ERR 42501%');
select pg_temp.chk('admin completes', pg_temp.as_('AD', format('select public.cf_admin_account_delete_complete($T, %L) ->> ''status''', pg_temp.c('RQ'))), 'completed');
select pg_temp.chk('vehicles removed', (select count(*)::text from public.vehicles where user_id = pg_temp.c('D')::uuid), '0');
select pg_temp.chk('notifications removed', (select count(*)::text from public.notifications where user_id = pg_temp.c('D')::uuid), '0');
select pg_temp.chk('name and role anonymised', (select full_name || '/' || role from public.profiles where id = pg_temp.c('D')::uuid), 'Deleted user/guest');
select pg_temp.chk('email replaced', (select email from auth.users where id = pg_temp.c('D')::uuid), 'deleted-%@deleted.invalid');
select pg_temp.chk('financial record kept', (select cost_php::text from public.charging_sessions where id = '50000000-0000-0000-0000-000000000061'), '40.00');
select pg_temp.chk('audit has request and completion', (select string_agg(action, ',' order by at, action) from public.audit_logs where target = pg_temp.c('D')), 'account.deletion_completed,account.deletion_requested');
select pg_temp.chk('second completion refused', pg_temp.as_('AD', format('select public.cf_admin_account_delete_complete($T, %L)::text', pg_temp.c('RQ'))), 'ERR P0002%');
-- owner with stations is blocked; cancel works
select pg_temp.as_('OW', 'select public.cf_account_deletion(''request'')::text');
select pg_temp.chk('owner blocked by stations', pg_temp.as_('OW', 'select public.cf_account_deletion(''status'') -> ''blockers'' ->> 0'), 'owns_stations');
select pg_temp.chk('cancel', pg_temp.as_('OW', 'select public.cf_account_deletion(''cancel'') ->> ''status'''), 'cancelled');
select pg_temp.chk('admin cannot delete self', (select pg_temp.as_('AD', 'select public.cf_account_deletion(''request'')::text') is not null)::text, 'true');
select pg_temp.chk('…completion of own request refused', pg_temp.as_('AD', format('select public.cf_admin_account_delete_complete($T, %L)::text', (select id from public.account_deletion_requests where user_id = pg_temp.c('AD')::uuid))), 'ERR 42501%');

\ir report.psql
rollback;

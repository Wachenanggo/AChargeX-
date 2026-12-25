-- Directory of outside stations (0032) as anon / driver / owner / operator / admin. Rolled back.
-- Every station below is made up for this test and never leaves the transaction.
\set ON_ERROR_STOP 1
begin;
\ir helpers.psql

insert into ctx values ('T', 'tttttttttttttttttttttttttttttttttttttttt'),
  ('D', 'd0000000-0000-0000-0000-000000000032'), ('OW', 'a0000000-0000-0000-0000-000000000032'),
  ('OP', 'c0000000-0000-0000-0000-000000000032'), ('AD', 'e0000000-0000-0000-0000-000000000032');
insert into auth.users (id, email) select v::uuid, k || '32@test.ph' from ctx where k in ('D','OW','OP','AD');
update public.profiles set role = 'owner' where id = pg_temp.c('OW')::uuid;
update public.profiles set role = 'operator' where id = pg_temp.c('OP')::uuid;
update public.profiles set role = 'admin' where id = pg_temp.c('AD')::uuid;

-- run('AD', 'cf_x', 'args') calls a function with the Worker token and returns json text.
create function pg_temp.run(p_who text, p_fn text, p_args text) returns text language sql as $$
  select pg_temp.try_as('authenticated', pg_temp.c(p_who), format('select public.%I(%L%s)::text', p_fn, pg_temp.c('T'), case when p_args = '' then '' else ', ' || p_args end)) $$;
create function pg_temp.imp(p_recs text, p_full boolean default false, p_dry boolean default false, p_src text default 'osm', p_who text default 'AD') returns text language sql as $$
  select pg_temp.run(p_who, 'cf_admin_evcs_import', format('%L, %L::jsonb, ''[]''::jsonb, null, ''test.csv'', %L::boolean, %L::boolean', p_src, p_recs, p_full, p_dry)) $$;
create function pg_temp.pub() returns jsonb language sql as $$ select pg_temp.try_as('anon', null, 'select public.cf_evcs_stations()::text')::jsonb $$;
create function pg_temp.sid(p text) returns uuid language sql as $$ select id from public.evcs_stations where external_source_id = p $$;

insert into ctx values ('R3', '[
 {"externalId":"t1","name":"Test Mall North","operator":"Volt Co","address":"1 Test St","city":"Pasig City","lat":14.58,"lng":121.06,"pricing":"PHP 25/kWh","state":"active","sourceUpdatedAt":"2026-07-01","issues":[],"connectors":[{"type":"CCS2","current":"DC","powerKw":60,"quantity":2}]},
 {"externalId":"t2","name":"Test Garage","operator":"volt  co","city":"Cebu City","lat":10.31,"lng":123.89,"state":"unknown","issues":[],"connectors":[]},
 {"externalId":"t3","name":"Test Without Place","city":"Davao City","state":"unknown","issues":["invalid_coordinates"],"connectors":[{"type":"Type2","current":"AC"}]}]');

-- Permissions ------------------------------------------------------------------
select pg_temp.chk('no browser role reads table ' || t, pg_temp.try_as(r, pg_temp.c('AD'), format('select count(*)::text from public.%I', t)), 'ERR 42501 permission denied%')
  from unnest(array['evcs_data_sources','evcs_operators','evcs_stations','evcs_connectors','evcs_import_logs','evcs_station_history','evcs_reports']) t, unnest(array['anon','authenticated']) r;
select pg_temp.chk('a browser cannot write a station directly', pg_temp.try_as('authenticated', pg_temp.c('AD'), 'delete from public.evcs_stations returning 1::text'), 'ERR 42501%');
select pg_temp.chk(w || ' cannot open the directory page', pg_temp.run(w, 'cf_control_evcs', ''), 'ERR 42501 operators only%') from unnest(array['D','OW']) w;
select pg_temp.chk('operator opens it', pg_temp.run('OP', 'cf_control_evcs', ''), '%"counts"%');
select pg_temp.chk(w || ' cannot import', pg_temp.imp(pg_temp.c('R3'), p_who => w), 'ERR 42501%') from unnest(array['D','OW','OP']) w;
select pg_temp.chk('operator cannot change a source', pg_temp.run('OP', 'cf_admin_evcs_source_set', '''osm'',''OSM'',null,null,''denied'',null,null,null'), 'ERR 42501%');
select pg_temp.chk('operator cannot start a sync', pg_temp.run('OP', 'cf_admin_evcs_sync_begin', '''osm'''), 'ERR 42501%');
select pg_temp.chk('operator cannot decide a report', pg_temp.run('OP', 'cf_admin_evcs_report_decide', 'gen_random_uuid(), true, null'), 'ERR 42501%');
select pg_temp.chk('operator cannot edit a station', pg_temp.run('OP', 'cf_admin_evcs_station_set', 'gen_random_uuid(), ''hide'', null, null'), 'ERR 42501%');
select pg_temp.chk('a wrong Worker token is refused', pg_temp.try_as('authenticated', pg_temp.c('AD'), format('select public.cf_control_evcs(%L)::text', repeat('x', 40))), 'ERR 42501 forbidden%');
select pg_temp.chk('anon cannot report', pg_temp.try_as('anon', null, format('select public.cf_evcs_report(%L, ''suggestion'', null, ''{}'', null)::text', pg_temp.c('T'))), 'ERR 42501%');

-- Permission of the source -------------------------------------------------------
select pg_temp.chk('the DOE list cannot be imported without permission', pg_temp.imp(pg_temp.c('R3'), p_src => 'doe-evindustry'), 'ERR 55000 Record the permission%');
select pg_temp.chk('permitted needs proof', pg_temp.run('AD', 'cf_admin_evcs_source_set', '''doe-evindustry'',''DOE'',null,null,''permitted'','''',''DOE'',null'), 'ERR 22023 To mark a source%');
select pg_temp.chk('a sync needs permission', pg_temp.run('AD', 'cf_admin_evcs_sync_begin', '''doe-evindustry'''), 'ERR 55000 Record the permission%');
select pg_temp.chk('a feed address must be https', pg_temp.run('AD', 'cf_admin_evcs_source_set', '''osm'',''OSM'',null,null,''permitted'',''Public licence, see site'',''OSM contributors'',''http://a.example/x'''), 'ERR 22023 Check the source%');
select pg_temp.chk('a feed address cannot be an IP number', pg_temp.run('AD', 'cf_admin_evcs_source_set', '''osm'',''OSM'',null,null,''permitted'',''Public licence, see site'',''OSM contributors'',''https://127.0.0.1/x'''), 'ERR 22023 Check the source%');

-- Import -----------------------------------------------------------------------
select pg_temp.chk('before an import the source says so', pg_temp.pub()::text, '%"imported": false%');
select pg_temp.chk('a check run reports', pg_temp.imp(pg_temp.c('R3'), p_dry => true), '%"created": 3%');
select pg_temp.chk('and leaves nothing behind', (select count(*) || '/' || (select count(*) from public.evcs_import_logs) from public.evcs_stations), '0/0');
select pg_temp.chk('import creates 3, 2 with coordinates', pg_temp.imp(pg_temp.c('R3')), '%"created": 3%"withCoordinates": 2%');
select pg_temp.chk('the same file again changes nothing', pg_temp.imp(pg_temp.c('R3')), '%"created": 0%"updated": 0%"unchanged": 3%');
select pg_temp.chk('no copies were made', (select count(*)::text from public.evcs_stations), '3');
select pg_temp.chk('one operator for two spellings', (select count(*)::text from public.evcs_operators), '1');
select pg_temp.chk('both imports are logged with their file', (select string_agg(records_created || ':' || records_unchanged || ':' || origin, ',' order by records_created desc) from public.evcs_import_logs), '3:0:test.csv,0:3:test.csv');
select pg_temp.chk('the import is in the audit log', (select count(*)::text from public.audit_logs where action = 'evcs.import' and actor_id = pg_temp.c('AD')), '2');
select pg_temp.chk('no import made an AChargeX station', (select count(*)::text from public.stations where name like 'Test %'), '0');

-- What drivers see ---------------------------------------------------------------
select pg_temp.chk('anon reads the 2 stations that have a place', jsonb_array_length(pg_temp.pub() -> 'stations')::text, '2');
select pg_temp.chk('with source, credit and date', pg_temp.pub()::text, '%"attribution": "© OpenStreetMap contributors"%"sourceUpdatedAt": "2026-07-01"%');
select pg_temp.chk('an unconfirmed price is not shown', (pg_temp.pub()::text ~ 'pricing')::text, 'false');
select pg_temp.chk('no live status is claimed', (pg_temp.pub()::text ~* 'available|status')::text, 'false');
select pg_temp.chk('a live status cannot even be stored', pg_temp.try_as('postgres', null, 'update public.evcs_connectors set availability_status = ''Available'' returning 1::text'), 'ERR 23514%');
select pg_temp.chk('pages by id', (select p1 ->> 'next' = p1 -> 'stations' -> 0 ->> 'id' and p2 -> 'stations' -> 0 ->> 'id' <> p1 ->> 'next' and jsonb_array_length(p2 -> 'stations') = 1
  from (select public.cf_evcs_stations(null, 1) p1) a, lateral (select public.cf_evcs_stations((p1 ->> 'next')::uuid, 500) p2) b)::text, 'true');
select pg_temp.chk('flags name what is missing', (select string_agg(external_source_id || '=' || array_to_string(ocpp_private.evcs_flags(s), '+'), ' ' order by external_source_id) from public.evcs_stations s),
  't1=unverified_pricing t2=missing_address+missing_connectors t3=invalid_coordinates+missing_operator+missing_address+missing_power');
select pg_temp.chk('confidence follows the flags', (select string_agg(ocpp_private.evcs_confidence(ocpp_private.evcs_flags(s), false)::text, ',' order by external_source_id) from public.evcs_stations s), '70,50,20');

-- Changes, history, corrections -----------------------------------------------------
insert into ctx values ('R3B', replace(pg_temp.c('R3'), '"address":"1 Test St"', '"address":"2 Test St"'));
select pg_temp.chk('a changed record is updated', pg_temp.imp(pg_temp.c('R3B')), '%"updated": 1%"unchanged": 2%');
select pg_temp.chk('the old address is kept in history', (select old_data ->> 'address' from public.evcs_station_history), '1 Test St');
select pg_temp.chk('an edit needs a reason', pg_temp.run('AD', 'cf_admin_evcs_station_set', format('%L, ''edit'', ''{"city":"Pasig"}'', ''''', pg_temp.sid('t1'))), 'ERR 22023%');
select pg_temp.chk('other fields cannot be edited', pg_temp.run('AD', 'cf_admin_evcs_station_set', format('%L, ''edit'', ''{"source":"x"}'', ''because''', pg_temp.sid('t1'))), 'ERR 22023 this field%');
select pg_temp.chk('admin corrects the name', pg_temp.run('AD', 'cf_admin_evcs_station_set', format('%L, ''edit'', ''{"name":"Test Mall North Wing"}'', ''seen on site''', pg_temp.sid('t1'))), '%Test Mall North Wing%');
select pg_temp.imp(pg_temp.c('R3'));
select pg_temp.chk('a later import keeps the correction and takes the rest', (select name || '|' || address from public.evcs_stations where external_source_id = 't1'), 'Test Mall North Wing|1 Test St');
select pg_temp.chk('verify needs a named proof', pg_temp.run('AD', 'cf_admin_evcs_station_set', format('%L, ''verify'', null, ''ok''', pg_temp.sid('t1'))), 'ERR 22023%');
select pg_temp.run('AD', 'cf_admin_evcs_station_set', format('%L, ''verify'', null, ''Confirmed by the operator by letter''', pg_temp.sid('t1')));
select pg_temp.chk('a confirmed station shows its price', pg_temp.pub()::text, '%"pricing": "PHP 25/kWh"%');
select pg_temp.imp(pg_temp.c('R3B'));
select pg_temp.chk('an import cannot overwrite what the operator confirmed', (select address || '|' || array_to_string(ocpp_private.evcs_flags(s), '+') from public.evcs_stations s where external_source_id = 't1'), '1 Test St|source_differs');

-- Whole lists ------------------------------------------------------------------------
select pg_temp.chk('a list with less than half is refused', pg_temp.imp((select jsonb_agg(e)::text from jsonb_array_elements(pg_temp.c('R3')::jsonb) e where e ->> 'externalId' = 't1'), true), 'ERR 55000 This list has 1%');
select pg_temp.chk('a station that left the list is marked', pg_temp.imp((select jsonb_agg(e)::text from jsonb_array_elements(pg_temp.c('R3')::jsonb) e where e ->> 'externalId' <> 't2'), true), '%"missing": 1%');
select pg_temp.chk('it is off the map but not deleted', (pg_temp.pub()::text ~ 'Test Garage') || '/' || (select count(*) from public.evcs_stations where external_source_id = 't2'), 'false/1');
select pg_temp.imp(pg_temp.c('R3'));
select pg_temp.chk('it returns when the list has it again', (pg_temp.pub()::text ~ 'Test Garage')::text, 'true');
select pg_temp.chk('bad rows are refused one by one', pg_temp.imp('[{"externalId":"b1","name":"Bad","lat":50,"lng":121,"connectors":[]},{"externalId":"b2","name":"Test Fine","lat":9.1,"lng":125.1,"connectors":[]},{"externalId":"b3","connectors":[]}]'), '%"b1"%"created": 1%"rejected": 2%');
select pg_temp.chk('the source shows a partial import', (select sync_status from public.evcs_data_sources where id = 'osm'), 'partial');

-- Duplicates ---------------------------------------------------------------------------
select pg_temp.chk('the same place in another source is only suspected', pg_temp.imp('[{"externalId":"o1","name":"TEST MALL","operator":"Volt Co","lat":14.5805,"lng":121.0602,"connectors":[]},{"externalId":"o2","name":"Test Far","lat":14.59,"lng":121.06,"connectors":[]}]', p_src => 'overture'), '%"suspected": 1%');
select pg_temp.chk('and stays visible until a person decides', (pg_temp.pub()::text ~ 'TEST MALL')::text, 'true');
select pg_temp.chk('Control names the other record', pg_temp.run('OP', 'cf_control_evcs_stations', 'null, null, ''duplicate'''), '%"duplicateOf": {"id": %"name": "Test Mall North Wing"%"total": 1%');
select pg_temp.run('AD', 'cf_admin_evcs_station_set', format('%L, ''duplicate'', null, null', pg_temp.sid('o1')));
select pg_temp.chk('a confirmed duplicate leaves the map', (pg_temp.pub()::text ~ 'TEST MALL')::text, 'false');
select pg_temp.run('AD', 'cf_admin_evcs_station_set', format('%L, ''not_duplicate'', null, null', pg_temp.sid('o1')));
select pg_temp.imp('[{"externalId":"o1","name":"TEST MALL","operator":"Volt Co","lat":14.5805,"lng":121.0602,"connectors":[],"city":"Pasig"}]', p_src => 'overture');
select pg_temp.chk('"not a duplicate" survives the next import', (select duplicate_state from public.evcs_stations where external_source_id = 'o1'), 'dismissed');

insert into public.stations (id, owner_id, name, address, city, lat, lng, listing_status) values ('stn-evcs-test', pg_temp.c('OW')::uuid, 'Test own station', 'Somewhere 1', 'Taguig City', 14.55, 121.05, 'approved');
select pg_temp.imp('[{"externalId":"own1","name":"Test copy of ours","lat":14.5503,"lng":121.0502,"connectors":[]}]');
select pg_temp.chk('a copy of our own station is suspected too', pg_temp.run('OP', 'cf_control_evcs_stations', '''copy of ours'''), '%"name": "Test own station", "onAchargex": true%');

-- Reports from drivers -------------------------------------------------------------------
select pg_temp.chk('driver reports a wrong name', pg_temp.run('D', 'cf_evcs_report', format('''correction'', %L, ''{"city":"Mandaue City"}'', ''Moved''', pg_temp.sid('t2'))), '%pending%');
select pg_temp.chk('the report changes nothing yet', (select city from public.evcs_stations where external_source_id = 't2'), 'Cebu City');
select pg_temp.chk('an empty report is refused', pg_temp.run('D', 'cf_evcs_report', format('''correction'', %L, ''{}'', '' ''', pg_temp.sid('t2'))), 'ERR 22023%');
select pg_temp.chk('a suggestion needs a place', pg_temp.run('D', 'cf_evcs_report', '''suggestion'', null, ''{"name":"New place"}'', null'), 'ERR 22023%');
select pg_temp.chk('a place outside the country is refused', pg_temp.run('D', 'cf_evcs_report', '''suggestion'', null, ''{"name":"New place","lat":35,"lng":139}'', null'), 'ERR 22023%');
select pg_temp.chk('a hidden station cannot be probed', pg_temp.run('D', 'cf_evcs_report', format('''correction'', %L, ''{}'', ''hello''', pg_temp.sid('t3'))), 'ERR P0002%');
select pg_temp.run('D', 'cf_evcs_report', '''suggestion'', null, ''{"name":"Test Suggested","lat":8.48,"lng":124.65}'', ''Two chargers''');
select pg_temp.chk('Control lists reports without the driver', (pg_temp.run('OP', 'cf_control_evcs', '')::jsonb -> 'reports')::text, '%Test Suggested%');
select pg_temp.chk('no driver id or email in them', (pg_temp.run('OP', 'cf_control_evcs', '') ~ (pg_temp.c('D') || '|32@test'))::text, 'false');
select pg_temp.run('AD', 'cf_admin_evcs_report_decide', format('%L, true, null', (select id from public.evcs_reports where kind = 'correction')));
select pg_temp.chk('an approved correction is applied', (select city from public.evcs_stations where external_source_id = 't2'), 'Mandaue City');
select pg_temp.run('AD', 'cf_admin_evcs_report_decide', format('%L, true, null', (select id from public.evcs_reports where kind = 'suggestion')));
select pg_temp.chk('an approved suggestion shows with its own source', (select string_agg(e ->> 'source', ',') from jsonb_array_elements(pg_temp.pub() -> 'stations') e where e ->> 'name' = 'Test Suggested'), 'drivers');
select pg_temp.chk('a report is decided once', pg_temp.run('AD', 'cf_admin_evcs_report_decide', format('%L, false, null', (select id from public.evcs_reports where kind = 'suggestion'))), 'ERR 55000%');
select pg_temp.run('D', 'cf_evcs_report', format('''correction'', %L, ''{}'', ''Number %s''', pg_temp.sid('t2'), n)) from generate_series(1, 8) n;
select pg_temp.chk('the 11th report of a day is refused', pg_temp.run('D', 'cf_evcs_report', format('''correction'', %L, ''{}'', ''One more''', pg_temp.sid('t2'))), 'ERR 54000%');
select ocpp_private.scrub_profile_extras(pg_temp.c('D')::uuid);
select pg_temp.chk('account deletion cuts the link to reports', (select count(*)::text from public.evcs_reports where user_id is not null or message is not null), '0');

-- Source switched off, and sync ------------------------------------------------------------
select pg_temp.run('AD', 'cf_admin_evcs_source_set', '''overture'',''Overture Maps'',null,null,''denied'',null,null,null');
select pg_temp.chk('a source that loses permission leaves the map', (pg_temp.pub()::text ~ 'Test Far')::text, 'false');
select pg_temp.chk('its built-in copy stays off too', (select e ->> 'imported' from jsonb_array_elements(pg_temp.pub() -> 'sources') e where e ->> 'id' = 'overture'), 'true');
select pg_temp.chk('no feed address, no sync', pg_temp.run('AD', 'cf_admin_evcs_sync_begin', '''osm'''), 'ERR 55000 This source has no feed%');
select pg_temp.run('AD', 'cf_admin_evcs_source_set', '''osm'',''OpenStreetMap'',null,null,''permitted'',''Public licence, see site'',''OSM contributors'',''https://feed.example.org/list.json''');
select pg_temp.chk('sync starts', pg_temp.run('AD', 'cf_admin_evcs_sync_begin', '''osm'''), '%https://feed.example.org/list.json%');
select pg_temp.chk('and waits 15 minutes before the next', pg_temp.run('AD', 'cf_admin_evcs_sync_begin', '''osm'''), 'ERR 54000%');
select pg_temp.run('AD', 'cf_admin_evcs_sync_end', '''osm'', ''HTTP 403''');
select pg_temp.chk('a failed sync is recorded', (select d.sync_status || ' ' || (l.error_summary -> 0 ->> 'reason') from public.evcs_data_sources d, public.evcs_import_logs l where d.id = 'osm' and l.origin = 'sync'), 'failed HTTP 403');

-- Monthly update by the Worker (0033) ------------------------------------------------------
create function pg_temp.job(p_fn text, p_args text default '') returns text language sql as $$
  select pg_temp.try_as('anon', null, format('select public.%I(%L%s)::text', p_fn, pg_temp.c('T'), p_args)) $$;
create function pg_temp.recs(p_from integer, p_to integer) returns text language sql as $$
  select jsonb_agg(jsonb_build_object('externalId', 'm' || n, 'name', 'Monthly test ' || n, 'lat', 9 + n * 0.05, 'lng', 125.5, 'state', 'active', 'issues', '[]'::jsonb, 'connectors', '[]'::jsonb))::text from generate_series(p_from, p_to) n $$;
create function pg_temp.monthly(p_from integer, p_to integer) returns text language sql as $$
  select pg_temp.job('ocpp_worker_evcs_update_end', format(', %L::jsonb, ''[]''::jsonb, 10, ''e1'', null', pg_temp.recs(p_from, p_to))) $$;
create function pg_temp.months() returns text language sql as $$ select string_agg(e ->> 'name', ',' order by e ->> 'name') from jsonb_array_elements(pg_temp.pub() -> 'stations') e where e ->> 'name' like 'Monthly%' $$;
select pg_temp.chk('the update needs the Worker token', pg_temp.try_as('anon', null, format('select public.%I(%L%s)::text', f, repeat('x', 40), a)), 'ERR %')
  from (values ('ocpp_worker_evcs_update_begin', ''), ('ocpp_worker_evcs_update_end', ', null, null, null, null, null')) v(f, a);
select pg_temp.chk('no browser role reaches the shared import', pg_temp.try_as(r, pg_temp.c('AD'), 'select ocpp_private.evcs_import(''openchargemap'',''[]'',''[]'',0,''x'',true,false,null,0)::text'), 'ERR 42501%') from unnest(array['anon','authenticated']) r;
select pg_temp.chk('never imported: due', pg_temp.job('ocpp_worker_evcs_update_begin'), '{"due": true}');
select pg_temp.chk('claimed, so a second run does not start', pg_temp.job('ocpp_worker_evcs_update_begin'), '{"due": false}');
select pg_temp.chk('the list is saved', pg_temp.monthly(1, 10), '%"created": 10%');
select pg_temp.chk('the audit log says the system did it', (select actor_id || ' ' || actor_role from public.audit_logs where action = 'evcs.import' and target = 'openchargemap'), 'system system');
update public.evcs_data_sources set last_attempt_at = now() - interval '20 days', last_sync_at = now() - interval '20 days' where id = 'openchargemap';
select pg_temp.chk('not due after 20 days', pg_temp.job('ocpp_worker_evcs_update_begin'), '{"due": false}');
update public.evcs_data_sources set last_attempt_at = now() - interval '32 days', last_sync_at = now() - interval '32 days' where id = 'openchargemap';
select pg_temp.chk('due after a month, with the etag', pg_temp.job('ocpp_worker_evcs_update_begin'), '%"e1"%');
select pg_temp.chk('a list with 7 of 10 stations is refused', pg_temp.monthly(1, 7), '%looks incomplete%');
select pg_temp.chk('and all 10 stay', (select count(*)::text from public.evcs_stations where source = 'openchargemap' and missing_since is null), '10');
select pg_temp.chk('Control sees the failure', (select d.sync_status || ' ' || (l.error_summary -> 0 ->> 'reason') from public.evcs_data_sources d, public.evcs_import_logs l where d.id = 'openchargemap' and l.origin = 'monthly update' and l.error_summary <> '[]'), 'failed %looks incomplete%');
select pg_temp.chk('no new try on the same day', pg_temp.job('ocpp_worker_evcs_update_begin'), '{"due": false}');
update public.evcs_data_sources set last_attempt_at = now() - interval '25 hours' where id = 'openchargemap';
select pg_temp.chk('a new try the next day', pg_temp.job('ocpp_worker_evcs_update_begin'), '%"due": true%');
select pg_temp.run('AD', 'cf_admin_evcs_station_set', format('%L, ''edit'', ''{"city":"Butuan City"}'', ''Seen on site''', pg_temp.sid('m3')));
select pg_temp.chk('9 of 10 with one new', pg_temp.monthly(2, 11), '%"created": 1%"missing": 1%');
select pg_temp.chk('the one that is gone leaves the map', (pg_temp.months() ~ 'Monthly test 1(,|$)')::text || ' ' || (pg_temp.months() ~ 'Monthly test 11')::text, 'false true');
select pg_temp.chk('its record is kept', (select (missing_since is not null)::text from public.evcs_stations where external_source_id = 'm1'), 'true');
select pg_temp.chk('an approved correction stays', (select city from public.evcs_stations where external_source_id = 'm3'), 'Butuan City');
select pg_temp.chk('no change is a good result', pg_temp.job('ocpp_worker_evcs_update_end', ', null, null, null, null, null') || (select sync_status from public.evcs_data_sources where id = 'openchargemap'), '{"unchanged": true}ok');
select pg_temp.run('AD', 'cf_admin_evcs_source_set', '''openchargemap'',''Open Charge Map'',null,null,''denied'',null,null,null');
update public.evcs_data_sources set last_attempt_at = null, last_sync_at = null where id = 'openchargemap';
select pg_temp.chk('never without permission', pg_temp.job('ocpp_worker_evcs_update_begin'), '{"due": false}');

-- Size -------------------------------------------------------------------------------------
select set_config('test.t0', clock_timestamp()::text, true);
select pg_temp.chk('5,000 stations import', pg_temp.imp((select jsonb_agg(jsonb_build_object('externalId', 'big' || n, 'name', 'Load test ' || n, 'operator', 'Op ' || n % 50, 'lat', 6 + n * 0.002, 'lng', 121 + n % 70 * 0.05, 'state', 'active', 'issues', '[]'::jsonb,
  'connectors', '[{"type":"CCS2","current":"DC","powerKw":60}]'::jsonb))::text from generate_series(1, 5000) n)), '%"created": 5000%');
select pg_temp.chk('in under 6 seconds (the limit is 8)', (clock_timestamp() - current_setting('test.t0')::timestamptz < interval '6 seconds')::text || ' ' || (clock_timestamp() - current_setting('test.t0')::timestamptz), 'true%');

\ir report.psql
rollback;

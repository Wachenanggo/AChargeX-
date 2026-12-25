-- Migration 0034: start from Control, diagnostics rights, alerts by email to staff, roles on screen.
-- One transaction, rolled back. Run through supabase/tests/sql_check.sh.
\set ON_ERROR_STOP 1
begin;
\ir helpers.psql

insert into ctx values ('T', 'tttttttttttttttttttttttttttttttttttttttt'),
  ('D',  'd0000000-0000-0000-0000-000000000034'), ('OW', 'b0000000-0000-0000-0000-000000000034'),
  ('OP', 'c0000000-0000-0000-0000-000000000034'), ('AD', 'e0000000-0000-0000-0000-000000000034'),
  ('SA', 'f0000000-0000-0000-0000-000000000034'), ('SB', 'f0000000-0000-0000-0000-000000000035'),
  ('S1', '50000000-0000-4000-8000-000000000034'), ('S2', '50000000-0000-4000-8000-000000000035'),
  ('C1', '10000000-0000-4000-8000-000000000034'), ('C2', '10000000-0000-4000-8000-000000000035'),
  ('C3', '10000000-0000-4000-8000-000000000036');
insert into auth.users (id, email) select v::uuid, lower(k) || '@tools.test.ph' from ctx where k in ('D','OW','OP','AD','SA','SB');
update public.profiles p set role = x.r::public.app_role from (values ('OW','owner'),('OP','operator'),('AD','admin'),('SA','super_admin'),('SB','super_admin')) x(k, r) where p.id = pg_temp.c(x.k)::uuid;
insert into ocpp_private.billing_settings (singleton, allow_demo_on_live) values (true, false) on conflict (singleton) do update set allow_demo_on_live = false;

insert into public.stations (id, owner_id, name, address, city, lat, lng, listing_status) values
  ('stn-t', pg_temp.c('OW')::uuid, 'Tools test', 'Addr', 'Davao', 7.07, 125.6, 'approved'), ('stn-t2', pg_temp.c('OW')::uuid, 'Tools draft', 'Addr', 'Davao', 7.07, 125.6, 'draft');
insert into public.tariffs (id, station_id, price_per_kwh) values ('trf-t', 'stn-t', 25);
insert into public.chargers (id, station_id, ocpp_identity, connected, commissioned, last_heartbeat_at) values
  ('chg-t', 'stn-t', 'REAL-TOOLS-1', true, true, now()), ('chg-t2', 'stn-t', 'CF-TEST-TOOLS', true, false, now()), ('chg-t3', 'stn-t2', 'REAL-TOOLS-2', false, true, now() - interval '1 day');
insert into public.connectors (id, charger_id, station_id, ocpp_connector_id, label, type, current_type, power_kw, status, tariff_id) values
  ('con-t', 'chg-t', 'stn-t', 1, 'A', 'Type2', 'AC', 7.4, 'Available', 'trf-t'), ('con-t2', 'chg-t2', 'stn-t', 1, 'A', 'Type2', 'AC', 7.4, 'Available', 'trf-t');

create function pg_temp.as_(p_who text, p_sql text) returns text language sql as $$ select pg_temp.try_as('authenticated', pg_temp.c(p_who), replace(p_sql, '$T', quote_literal(pg_temp.c('T')))) $$;
create function pg_temp.w(p_sql text) returns text language sql as $$ select pg_temp.try_as('anon', null, replace(p_sql, '$T', quote_literal(pg_temp.c('T')))) $$;
create function pg_temp.cmd(p_who text, p_id text, p_ch text, p_cmd text, p_params text) returns text language sql as $$
  select pg_temp.as_(p_who, format('select public.cf_control_command_create($T, %L, %L, %L, %L)::text', p_id, p_ch, p_cmd, p_params)) $$;

-- startSession: only a charge that waits for a card, with its hold -------------
insert into public.payment_transactions (id, user_id, provider, state, hold_amount, idempotency_key, is_demo)
values ('30000000-0000-4000-8000-000000000034', pg_temp.c('D')::uuid, 'demo', 'authorized', 100, 'tools-1', true);
insert into public.charging_sessions (id, user_id, station_id, connector_id, charger_identity, state, limit_php, price_per_kwh, payment_transaction_id, id_tag, start_mode, card_tap_expires_at)
values (pg_temp.c('S1')::uuid, pg_temp.c('D')::uuid, 'stn-t', 'con-t', 'REAL-TOOLS-1', 'starting', 100, 25, '30000000-0000-4000-8000-000000000034', 'CARDSECRET34', 'card', now() + interval '3 minutes');
select pg_temp.chk('driver cannot start from Control', pg_temp.cmd('D', gen_random_uuid()::text, 'REAL-TOOLS-1', 'startSession', format('{"sessionId":"%s"}', pg_temp.c('S1'))), 'ERR 42501%');
select pg_temp.chk('not on another charger', pg_temp.cmd('OP', gen_random_uuid()::text, 'CF-TEST-TOOLS', 'startSession', format('{"sessionId":"%s"}', pg_temp.c('S1'))), 'ERR P0002%');
insert into ctx select 'R1', pg_temp.cmd('OP', pg_temp.c('C1'), 'REAL-TOOLS-1', 'startSession', format('{"sessionId":"%s"}', pg_temp.c('S1')));
select pg_temp.chk('operator starts the waiting charge; the Worker gets what it must send', (select (v::jsonb -> 'send' ->> 'idTag') || ' ' || (v::jsonb -> 'send' ->> 'ocppConnectorId') || ' ' || (v::jsonb ->> 'status') from ctx where k = 'R1'), 'CARDSECRET34 1 pending');
select pg_temp.chk('the card number is not kept with the command', (select (params::text || coalesce(detail::text, '')) from public.remote_commands where id = pg_temp.c('C1')::uuid), format('{"sessionId": "%s"}', pg_temp.c('S1')));
select pg_temp.chk('a repeat sends nothing new', (pg_temp.cmd('OP', pg_temp.c('C1'), 'REAL-TOOLS-1', 'startSession', '{}')::jsonb ? 'send')::text, 'false');
select pg_temp.chk('a second start is refused', pg_temp.cmd('OP', gen_random_uuid()::text, 'REAL-TOOLS-1', 'startSession', format('{"sessionId":"%s"}', pg_temp.c('S1'))), 'ERR 55000 only a charge that is waiting%');
select pg_temp.chk('the card sweep leaves it alone', pg_temp.w('select public.ocpp_worker_card_sweep($T) ->> ''expired'''), '0');
select pg_temp.chk('still pending until the charger starts', (select status from public.remote_commands where id = pg_temp.c('C1')::uuid), 'pending');
select pg_temp.chk('the charger starts it', pg_temp.w($q$select public.ocpp_worker_call($T, 'REAL-TOOLS-1', 'start', '{"idTag":"CARDSECRET34","connectorId":1,"meterStart":1000}') ->> 'status'$q$), 'Accepted');
select pg_temp.chk('then the command is accepted', (select status || ' ' || (detail ->> 'session') from public.remote_commands where id = pg_temp.c('C1')::uuid), 'Accepted charging');
update public.charging_sessions set state = 'completed' where id = pg_temp.c('S1')::uuid;

-- testCharge: DEMO rule, administrators only -----------------------------------
select pg_temp.chk('operator cannot make a test charge', pg_temp.cmd('OP', gen_random_uuid()::text, 'CF-TEST-TOOLS', 'testCharge', '{"connectorId":1,"limitPhp":50}'), 'ERR 42501%');
select pg_temp.chk('refused on a real charger while DEMO is off', pg_temp.cmd('AD', gen_random_uuid()::text, 'REAL-TOOLS-1', 'testCharge', '{"connectorId":1,"limitPhp":50}'), 'ERR 55000 test charges are switched off%');
select pg_temp.chk('limit: ' || x.p, pg_temp.cmd('AD', gen_random_uuid()::text, 'CF-TEST-TOOLS', 'testCharge', x.p), 'ERR 22023%')
from (values ('{"connectorId":1,"limitPhp":201}'), ('{"connectorId":1,"limitPhp":0}'), ('{"connectorId":1}'), ('{}')) x(p);
select pg_temp.chk('unknown connector', pg_temp.cmd('AD', gen_random_uuid()::text, 'CF-TEST-TOOLS', 'testCharge', '{"connectorId":9,"limitPhp":50}'), 'ERR P0002%');
insert into ctx select 'R2', pg_temp.cmd('AD', pg_temp.c('C2'), 'CF-TEST-TOOLS', 'testCharge', '{"connectorId":1,"limitPhp":50}');
insert into ctx select 'TS', v::jsonb -> 'send' ->> 'sessionId' from ctx where k = 'R2';
select pg_temp.chk('the test charge is a DEMO charge of the administrator', (select cs.state || ' ' || p.provider || ' ' || p.is_demo || ' ' || p.state || ' ' || (cs.user_id = pg_temp.c('AD')::uuid) from public.charging_sessions cs join public.payment_transactions p on p.id = cs.payment_transaction_id where cs.id = pg_temp.c('TS')::uuid), 'starting demo true authorized true');
select pg_temp.chk('one at a time', pg_temp.cmd('AD', gen_random_uuid()::text, 'CF-TEST-TOOLS', 'testCharge', '{"connectorId":1,"limitPhp":50}'), 'ERR 55000 connector already%');
select pg_temp.chk('a refusal by the charger', pg_temp.w(format($q$select public.ocpp_worker_start_failed($T, 'CF-TEST-TOOLS', %L, 'Charger replied Rejected') ->> 'failed'$q$, pg_temp.c('TS'))), 'true');
select pg_temp.chk('settles the command and frees the hold', (select c.status || ' ' || (c.detail ->> 'message') || ' ' || p.state from public.remote_commands c join public.charging_sessions cs on cs.id = (c.params ->> 'sessionId')::uuid join public.payment_transactions p on p.id = cs.payment_transaction_id where c.id = pg_temp.c('C2')::uuid), 'Rejected Charger replied Rejected voided');
update ocpp_private.billing_settings set allow_demo_on_live = true;
select pg_temp.chk('allowed on a real charger of the test system', pg_temp.cmd('AD', pg_temp.c('C3'), 'REAL-TOOLS-1', 'testCharge', '{"connectorId":1,"limitPhp":50}'), '%"send"%');
update ocpp_private.billing_settings set allow_demo_on_live = false;

-- diagnostics ------------------------------------------------------------------
select pg_temp.chk('operator cannot ask for diagnostics', pg_temp.cmd('OP', gen_random_uuid()::text, 'REAL-TOOLS-1', 'diagnostics', '{}'), 'ERR 42501%');
select pg_temp.chk('days are 1, 3 or 7', pg_temp.cmd('AD', gen_random_uuid()::text, 'REAL-TOOLS-1', 'diagnostics', '{"days":30}'), 'ERR 22023%');
select pg_temp.chk('one day by default', (pg_temp.cmd('AD', gen_random_uuid()::text, 'REAL-TOOLS-1', 'diagnostics', '{}')::jsonb -> 'params')::text, '{"days": 1}');
select pg_temp.chk('operator cannot open the file', pg_temp.as_('OP', 'select public.cf_control_diagnostics_open($T, ''REAL-TOOLS-1'')::text'), 'ERR 42501%');
select pg_temp.chk('administrator can', pg_temp.as_('AD', 'select public.cf_control_diagnostics_open($T, ''REAL-TOOLS-1'')::text'), '{"ok": true}');
select pg_temp.chk('and it is recorded', (select count(*)::text from public.audit_logs where action = 'diagnostics.download' and target = 'REAL-TOOLS-1'), '1');

-- alerts to staff --------------------------------------------------------------
select pg_temp.chk('driver has no alert setting', pg_temp.as_('D', 'select public.cf_control_alert_email($T)::text'), 'ERR 42501%');
select pg_temp.chk('critical by default', pg_temp.as_('OP', 'select public.cf_control_alert_email($T)::text'), '{"level": "critical", "emailOff": false}');
select pg_temp.chk('administrator chooses all', pg_temp.as_('AD', 'select public.cf_control_alert_email_set($T, ''all'') ->> ''level'''), 'all');
select pg_temp.chk('super administrator chooses none', pg_temp.as_('SA', 'select public.cf_control_alert_email_set($T, ''none'') ->> ''level'''), 'none');
select pg_temp.chk('bad level', pg_temp.as_('OP', 'select public.cf_control_alert_email_set($T, ''loud'')::text'), 'ERR 22023%');
delete from public.notifications;
create function pg_temp.got(p_like text) returns text language sql as $$
  select coalesce(string_agg(c.k, ',' order by c.k), 'nobody') from public.notifications n join ctx c on c.v = n.user_id::text where n.event = 'maintenance_alert' and n.data ->> 'message' like p_like $$;
insert into public.alerts (severity, charger_identity, station_id, message) values ('critical', 'REAL-TOOLS-1', 'stn-t', 'Fault A'), ('warning', 'REAL-TOOLS-1', 'stn-t', 'Warn A'), ('info', 'REAL-TOOLS-1', 'stn-t', 'Info A');
select pg_temp.chk('critical goes to the owner and to staff who want it', pg_temp.got('Fault A'), 'AD,OP,OW,SB');
select pg_temp.chk('warnings only to the owner and to who asked for all', pg_temp.got('Warn A'), 'AD,OW');
select pg_temp.chk('info to nobody', pg_temp.got('Info A'), 'nobody');
insert into public.alerts (severity, charger_identity, station_id, message) values ('critical', 'REAL-TOOLS-1', 'stn-t', 'Fault A');
select pg_temp.chk('the same alert again within an hour is not sent', (select count(*)::text from public.notifications where data ->> 'message' = 'Fault A'), '4');
insert into public.alerts (severity, message) values ('critical', 'No station');
select pg_temp.chk('an alert without a station reaches staff', pg_temp.got('No station'), 'AD,OP,SB');

-- offline sweep ----------------------------------------------------------------
select pg_temp.chk('browser cannot run the sweep', pg_temp.as_('SA', 'select public.ocpp_worker_offline_sweep($T)::text'), 'ERR 42501%');
update public.chargers set connected = false, last_heartbeat_at = now() - interval '5 minutes' where id = 'chg-t';
select pg_temp.chk('5 minutes is not an outage', pg_temp.w('select public.ocpp_worker_offline_sweep($T) ->> ''offline'''), '0');
update public.chargers set last_heartbeat_at = now() - interval '11 minutes' where id = 'chg-t';
select pg_temp.chk('11 minutes is; draft stations are left out', pg_temp.w('select public.ocpp_worker_offline_sweep($T) ->> ''offline'''), '1');
select pg_temp.chk('once per outage', pg_temp.w('select public.ocpp_worker_offline_sweep($T) ->> ''offline'''), '0');
select pg_temp.chk('staff are told', pg_temp.got('Charger REAL-TOOLS-1 is offline since%'), 'AD,OP,OW,SB');
update public.chargers set connected = true, last_heartbeat_at = now() where id = 'chg-t';
select pg_temp.chk('back online is noted', pg_temp.w('select public.ocpp_worker_offline_sweep($T)::text'), '{"back": 1, "offline": 0}');

-- roles ------------------------------------------------------------------------
create function pg_temp.role_(p_who text, p_user text, p_role text, p_reason text default 'because') returns text language sql as $$
  select pg_temp.as_(p_who, format('select public.cf_admin_user_role($T, %L, %L, %L) ->> ''role''', pg_temp.c(p_user), p_role, p_reason)) $$;
select pg_temp.chk(x.w || ' cannot list people', pg_temp.as_(x.w, 'select public.cf_admin_users($T)::text'), 'ERR 42501%') from (values ('D'),('OW'),('OP'),('AD')) x(w);
select pg_temp.chk(x.w || ' cannot change a role', pg_temp.role_(x.w, 'D', 'admin'), 'ERR 42501%') from (values ('D'),('OW'),('OP'),('AD')) x(w);
select pg_temp.chk('anon cannot', pg_temp.w('select public.cf_admin_users($T)::text'), 'ERR 42501 permission denied%');
select pg_temp.chk('staff are listed first', pg_temp.as_('SA', 'select string_agg(x ->> ''email'', '','') from jsonb_array_elements(public.cf_admin_users($T)) x where x ->> ''email'' like ''%@tools.test.ph'''), 'sa@tools.test.ph,sb@tools.test.ph,ad@tools.test.ph,op@tools.test.ph');
select pg_temp.chk('search by email', pg_temp.as_('SA', 'select string_agg(x ->> ''role'', '','') from jsonb_array_elements(public.cf_admin_users($T, '' D@TOOLS'')) x where x ->> ''email'' = ''d@tools.test.ph'''), 'driver');
select pg_temp.chk('a % does not list everyone', pg_temp.as_('SA', 'select public.cf_admin_users($T, ''%%%'')::text'), '[]');
select pg_temp.chk('too short', pg_temp.as_('SA', 'select public.cf_admin_users($T, ''d'')::text'), 'ERR 22023%');
select pg_temp.chk('driver becomes operator', pg_temp.role_('SA', 'D', 'operator'), 'operator');
select pg_temp.chk('in the profile and in the sign-in token', (select p.role || ' ' || (u.raw_app_meta_data ->> 'role') from public.profiles p join auth.users u on u.id = p.id where p.id = pg_temp.c('D')::uuid), 'operator operator');
select pg_temp.chk('with old role and reason in the log', (select detail from public.audit_logs where action = 'role.reason' and target = pg_temp.c('D')), 'driver to operator: because');
select pg_temp.chk('and works at once', pg_temp.as_('D', 'select public.cf_control_alert_email($T) ->> ''level'''), 'critical');
select pg_temp.chk('back to driver', pg_temp.role_('SA', 'D', 'driver'), 'driver');
select pg_temp.chk('loses Control at once', pg_temp.as_('D', 'select public.cf_control_alert_email($T)::text'), 'ERR 42501%');
select pg_temp.chk('not your own', pg_temp.role_('SA', 'SA', 'driver'), 'ERR 42501 you cannot%');
select pg_temp.chk('not an owner', pg_temp.role_('SA', 'OW', 'admin'), 'ERR 55000 this person is a station owner%');
select pg_temp.chk('owner is not given here', pg_temp.role_('SA', 'D', 'owner'), 'ERR 22023%');
select pg_temp.chk('a reason is needed', pg_temp.role_('SA', 'D', 'admin', ' '), 'ERR 22023%');
select pg_temp.chk('same role', pg_temp.role_('SA', 'OP', 'operator'), 'ERR 55000%');
select pg_temp.chk('another super administrator can be ended', pg_temp.role_('SA', 'SB', 'driver'), 'driver');
select pg_temp.chk('who then cannot do the same', pg_temp.role_('SB', 'SA', 'driver'), 'ERR 42501%');
alter table auth.users add column if not exists email_confirmed_at timestamptz;
update auth.users set email_confirmed_at = null where id = pg_temp.c('D')::uuid;
select pg_temp.chk('an unconfirmed email gets no staff role', pg_temp.role_('SA', 'D', 'operator'), 'ERR 55000 this person has not confirmed%');

\ir report.psql
rollback;

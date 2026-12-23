-- Operator console (Control) functions from 0009, exercised as anon / driver / owner /
-- operator / admin, plus the Worker-only command result path. One transaction, rolled back.
-- Run through supabase/tests/sql_check.sh.
\set ON_ERROR_STOP 1
begin;

\ir helpers.psql

-- Fixtures ------------------------------------------------------------------
insert into ctx values ('T', 'tttttttttttttttttttttttttttttttttttttttt'),
  ('D',  'd0000000-0000-0000-0000-000000000002'),
  ('OW', 'a0000000-0000-0000-0000-000000000002'),
  ('OP', 'c0000000-0000-0000-0000-000000000002'),
  ('AD', 'e0000000-0000-0000-0000-000000000002'),
  ('CH', 'SIM-MTN-B131'),
  ('CMD1', '10000000-0000-4000-8000-000000000001'),
  ('CMD2', '10000000-0000-4000-8000-000000000002'),
  ('CMD3', '10000000-0000-4000-8000-000000000003'),
  ('CMD4', '10000000-0000-4000-8000-000000000004'),
  ('SESS', '20000000-0000-4000-8000-000000000001'),
  ('PAY',  '30000000-0000-4000-8000-000000000001');
insert into auth.users (id, email) select v::uuid, k || '@test.ph' from ctx where k in ('D','OW','OP','AD');
update public.profiles set role = 'owner' where id = pg_temp.c('OW')::uuid;
update public.profiles set role = 'operator' where id = pg_temp.c('OP')::uuid;
update public.profiles set role = 'admin' where id = pg_temp.c('AD')::uuid;
insert into public.payment_transactions (id, user_id, provider, state, hold_amount, idempotency_key, is_demo, provider_ref)
values (pg_temp.c('PAY')::uuid, pg_temp.c('D')::uuid, 'demo', 'created', 300, 'control-test-1', true, 'PROVIDER-REF-SECRET');
update public.payment_transactions set state = 'authorized' where id = pg_temp.c('PAY')::uuid;
insert into public.charging_sessions (id, user_id, station_id, connector_id, charger_identity, state, limit_php, price_per_kwh, payment_transaction_id, id_tag, ocpp_transaction_id, started_at)
values (pg_temp.c('SESS')::uuid, pg_temp.c('D')::uuid, 'stn-matina', 'con-mtn-b131-1', pg_temp.c('CH'), 'charging', 300, 33.5, pg_temp.c('PAY')::uuid, 'AXIDTAGSECRET', '77', now() - interval '2 hours');
insert into public.alerts (id, severity, charger_identity, message) values ('40000000-0000-4000-8000-000000000001', 'warning', pg_temp.c('CH'), 'Connector faulted');

-- Role gates -----------------------------------------------------------------
select pg_temp.chk('anon cannot call control functions', pg_temp.try_as('anon', null, format('select public.cf_control_overview(%L)::text', pg_temp.c('T'))), 'ERR 42501 permission denied%');
select pg_temp.chk('wrong Worker token refused', pg_temp.try_as('authenticated', pg_temp.c('OP'), format('select public.cf_control_overview(%L)::text', repeat('x', 40))), 'ERR 42501 forbidden%');
select pg_temp.chk(x.who || ' cannot open Control', pg_temp.try_as('authenticated', pg_temp.c(x.who), format('select public.cf_control_overview(%L)::text', pg_temp.c('T'))), 'ERR 42501 operators only%')
from (values ('D'), ('OW')) x(who);
select pg_temp.chk('operator reads the overview', pg_temp.try_as('authenticated', pg_temp.c('OP'), format($q$select (public.cf_control_overview(%L) -> 'sessions' ->> 'active')$q$, pg_temp.c('T'))), '1');
select pg_temp.chk('operator cannot read payments', pg_temp.try_as('authenticated', pg_temp.c('OP'), format('select public.cf_control_payments(%L)::text', pg_temp.c('T'))), 'ERR 42501 administrators only%');
select pg_temp.chk('operator cannot read the audit log', pg_temp.try_as('authenticated', pg_temp.c('OP'), format('select public.cf_control_audit(%L)::text', pg_temp.c('T'))), 'ERR 42501 administrators only%');
select pg_temp.chk('operator cannot read reconciliation', pg_temp.try_as('authenticated', pg_temp.c('OP'), format('select public.cf_control_reconciliation(%L)::text', pg_temp.c('T'))), 'ERR 42501%');
select pg_temp.chk('admin payments omit provider_ref', pg_temp.try_as('authenticated', pg_temp.c('AD'), format($q$select (public.cf_control_payments(%L)::text ~ 'provider_ref|PROVIDER-REF-SECRET')::text$q$, pg_temp.c('T'))), 'false');
select pg_temp.chk('sessions omit id tags', pg_temp.try_as('authenticated', pg_temp.c('OP'), format($q$select (public.cf_control_sessions(%L)::text ~ 'AXIDTAGSECRET|id_tag')::text$q$, pg_temp.c('T'))), 'false');
select pg_temp.chk('session list is bounded to 200', pg_temp.try_as('authenticated', pg_temp.c('OP'), format('select jsonb_array_length(public.cf_control_sessions(%L, 100000))::text', pg_temp.c('T'))), '1');
select pg_temp.chk('stations list includes all listing states', pg_temp.try_as('authenticated', pg_temp.c('OP'), format('select (jsonb_array_length(public.cf_control_stations(%L)) = (select count(*) from public.stations))::text', pg_temp.c('T'))), 'true');
select pg_temp.chk('browser cannot read remote_commands', pg_temp.try_as('authenticated', pg_temp.c('AD'), 'select count(*)::text from public.remote_commands'), 'ERR 42501 permission denied%');

-- Commands: role split and validation -----------------------------------------
select pg_temp.chk('operator cannot ' || x.cmd, pg_temp.try_as('authenticated', pg_temp.c('OP'),
  format('select public.cf_control_command_create(%L, gen_random_uuid(), %L, %L, %L::jsonb)::text', pg_temp.c('T'), pg_temp.c('CH'), x.cmd, x.params)), 'ERR 42501%')
from (values ('reset', '{"kind":"soft"}'), ('unlock', '{"connectorId":1}'), ('setConfig', '{"key":"HeartbeatInterval","value":"60"}')) x(cmd, params);
select pg_temp.chk('owner cannot run commands', pg_temp.try_as('authenticated', pg_temp.c('OW'),
  format('select public.cf_control_command_create(%L, gen_random_uuid(), %L, %L, %L::jsonb)::text', pg_temp.c('T'), pg_temp.c('CH'), 'getConfig', '{}')), 'ERR 42501%');
select pg_temp.chk('invalid: ' || x.label, pg_temp.try_as('authenticated', pg_temp.c('AD'),
  format('select public.cf_control_command_create(%L, gen_random_uuid(), %L, %L, %L::jsonb)::text', pg_temp.c('T'), x.ident, x.cmd, x.params)), x.want)
from (values
  ('unknown command', 'SIM-MTN-B131', 'firmwareUpdate', '{}', 'ERR 22023%'),
  ('reset kind', 'SIM-MTN-B131', 'reset', '{"kind":"warm"}', 'ERR 22023%'),
  ('connector 0', 'SIM-MTN-B131', 'unlock', '{"connectorId":0}', 'ERR 22023%'),
  ('config value over 500', 'SIM-MTN-B131', 'setConfig', '{"key":"K","value":"' || repeat('v', 501) || '"}', 'ERR 22023%'),
  ('unknown charger', 'CP-NOPE', 'getConfig', '{}', 'ERR P0002%'),
  ('session on another charger', 'SIM-LNG-D101', 'stopSession', '{"sessionId":"20000000-0000-4000-8000-000000000001"}', 'ERR P0002%')
) x(label, ident, cmd, params, want);
select pg_temp.chk('operator creates getConfig (pending)', pg_temp.try_as('authenticated', pg_temp.c('OP'),
  format($q$select public.cf_control_command_create(%L, %L, %L, 'getConfig', '{"keys":["HeartbeatInterval"],"extra":1}')::text$q$, pg_temp.c('T'), pg_temp.c('CMD1'), pg_temp.c('CH'))), '%"status": "pending"%');
select pg_temp.chk('params are normalised (unknown keys dropped)', (select params::text from public.remote_commands where id = pg_temp.c('CMD1')::uuid), '{"keys": ["HeartbeatInterval"]}');
select pg_temp.chk('same id + same user is idempotent', pg_temp.try_as('authenticated', pg_temp.c('OP'),
  format($q$select public.cf_control_command_create(%L, %L, %L, 'getConfig', '{}')::text$q$, pg_temp.c('T'), pg_temp.c('CMD1'), pg_temp.c('CH'))), '%"created": false%');
select pg_temp.chk('same id from another user refused', pg_temp.try_as('authenticated', pg_temp.c('AD'),
  format($q$select public.cf_control_command_create(%L, %L, %L, 'getConfig', '{}')::text$q$, pg_temp.c('T'), pg_temp.c('CMD1'), pg_temp.c('CH'))), 'ERR 55000%');
select pg_temp.chk('command creation audited', (select actor_id || ' ' || actor_role from public.audit_logs where action = 'command.getConfig'), pg_temp.c('OP') || ' operator');
select pg_temp.chk('admin creates a reset', pg_temp.try_as('authenticated', pg_temp.c('AD'),
  format($q$select public.cf_control_command_create(%L, %L, %L, 'reset', '{"kind":"hard"}')::text$q$, pg_temp.c('T'), pg_temp.c('CMD2'), pg_temp.c('CH'))), '%"status": "pending"%');

-- Result write-back: Worker token only, first answer wins ------------------------
select pg_temp.chk('a user cannot post a result', pg_temp.try_as('authenticated', pg_temp.c('AD'),
  format($q$select public.ocpp_worker_command_result(%L, %L, 'Accepted', null)::text$q$, pg_temp.c('T'), pg_temp.c('CMD2'))), 'ERR 42501 permission denied%');
select pg_temp.chk('result needs the Worker token', pg_temp.try_as('anon', null,
  format($q$select public.ocpp_worker_command_result(%L, %L, 'Accepted', null)::text$q$, repeat('x', 40), pg_temp.c('CMD2'))), 'ERR 42501 forbidden%');
select pg_temp.chk('bad status refused', pg_temp.try_as('anon', null,
  format($q$select public.ocpp_worker_command_result(%L, %L, 'Done', null)::text$q$, pg_temp.c('T'), pg_temp.c('CMD2'))), 'ERR 22023%');
select pg_temp.chk('Worker records the charger answer', pg_temp.try_as('anon', null,
  format($q$select public.ocpp_worker_command_result(%L, %L, 'Rejected', '{"charger":"Rejected"}')::text$q$, pg_temp.c('T'), pg_temp.c('CMD2'))), '%"status": "Rejected"%');
select pg_temp.chk('a later report cannot overwrite it', pg_temp.try_as('anon', null,
  format($q$select public.ocpp_worker_command_result(%L, %L, 'Accepted', null)::text$q$, pg_temp.c('T'), pg_temp.c('CMD2'))), '%"status": "Rejected"%');
select pg_temp.chk('timeout recorded as timeout', pg_temp.try_as('anon', null,
  format($q$select public.ocpp_worker_command_result(%L, %L, 'timeout', null)::text$q$, pg_temp.c('T'), pg_temp.c('CMD1'))), '%"status": "timeout"%');

-- stopSession settles from the session, never from the dispatch ----------------------
select pg_temp.chk('operator may stop a session', pg_temp.try_as('authenticated', pg_temp.c('OP'),
  format($q$select public.cf_control_command_create(%L, %L, %L, 'stopSession', jsonb_build_object('sessionId', %L))::text$q$, pg_temp.c('T'), pg_temp.c('CMD3'), pg_temp.c('CH'), pg_temp.c('SESS'))), '%"status": "pending"%');
-- the Worker then calls cf_session_stop (0005), which moves the session to stopping
update public.charging_sessions set state = 'stopping', stop_reason = 'RemoteByOperator' where id = pg_temp.c('SESS')::uuid;
select pg_temp.chk('dispatch "Accepted" does not settle a stop', pg_temp.try_as('anon', null,
  format($q$select public.ocpp_worker_command_result(%L, %L, 'Accepted', null)::text$q$, pg_temp.c('T'), pg_temp.c('CMD3'))), '%"status": "pending"%');
select pg_temp.chk('still pending while the session is stopping', pg_temp.try_as('authenticated', pg_temp.c('OP'),
  format('select public.cf_control_command(%L, %L)::text', pg_temp.c('T'), pg_temp.c('CMD3'))), '%"status": "pending"%');
-- the charger refused once (0003 stop_failed puts the session back to charging)
update public.charging_sessions set state = 'charging', error = 'Rejected' where id = pg_temp.c('SESS')::uuid;
select pg_temp.chk('dispatched stop + session charging again → Rejected', pg_temp.try_as('authenticated', pg_temp.c('OP'),
  format('select public.cf_control_command(%L, %L)::text', pg_temp.c('T'), pg_temp.c('CMD3'))), '%"status": "Rejected"%');
-- a second stop that succeeds
select pg_temp.try_as('authenticated', pg_temp.c('OP'),
  format($q$select public.cf_control_command_create(%L, %L, %L, 'stopSession', jsonb_build_object('sessionId', %L))::text$q$, pg_temp.c('T'), pg_temp.c('CMD4'), pg_temp.c('CH'), pg_temp.c('SESS')));
select pg_temp.try_as('anon', null, format($q$select public.ocpp_worker_command_result(%L, %L, 'Accepted', null)::text$q$, pg_temp.c('T'), pg_temp.c('CMD4')));
update public.charging_sessions set state = 'stopping' where id = pg_temp.c('SESS')::uuid;
update public.charging_sessions set state = 'completed', stopped_at = now(), cost_php = 120 where id = pg_temp.c('SESS')::uuid;
select pg_temp.chk('Accepted once the session completed', pg_temp.try_as('authenticated', pg_temp.c('OP'),
  format('select public.cf_control_command(%L, %L)::text', pg_temp.c('T'), pg_temp.c('CMD4'))), '%"detail": {"session": "completed"}%"status": "Accepted"%');
select pg_temp.chk('stop on a finished session refused', pg_temp.try_as('authenticated', pg_temp.c('OP'),
  format($q$select public.cf_control_command_create(%L, gen_random_uuid(), %L, 'stopSession', jsonb_build_object('sessionId', %L))::text$q$, pg_temp.c('T'), pg_temp.c('CH'), pg_temp.c('SESS'))), 'ERR 55000%');
select pg_temp.chk('charger detail lists commands and sessions', pg_temp.try_as('authenticated', pg_temp.c('OP'),
  format($q$select jsonb_array_length(public.cf_control_charger(%L, %L) -> 'commands')::text || '/' || jsonb_array_length(public.cf_control_charger(%L, %L) -> 'sessions')::text$q$, pg_temp.c('T'), pg_temp.c('CH'), pg_temp.c('T'), pg_temp.c('CH'))), '4/1');

-- Reconciliation -------------------------------------------------------------------
select pg_temp.chk('completed but not captured is flagged', pg_temp.try_as('authenticated', pg_temp.c('AD'),
  format($q$select (public.cf_control_reconciliation(%L) -> 0 ->> 'kind')$q$, pg_temp.c('T'))), 'completed_not_captured');
update public.payment_transactions set state = 'captured', captured_amount = 100 where id = pg_temp.c('PAY')::uuid;
select pg_temp.chk('capture different from cost is flagged', pg_temp.try_as('authenticated', pg_temp.c('AD'),
  format($q$select (public.cf_control_reconciliation(%L) -> 0 ->> 'kind')$q$, pg_temp.c('T'))), 'capture_differs_from_cost');

-- Alerts -------------------------------------------------------------------------------
select pg_temp.chk('driver cannot acknowledge', pg_temp.try_as('authenticated', pg_temp.c('D'), format('select public.cf_control_alert_ack(%L, %L)::text', pg_temp.c('T'), '40000000-0000-4000-8000-000000000001')), 'ERR 42501%');
select pg_temp.chk('operator acknowledges', pg_temp.try_as('authenticated', pg_temp.c('OP'), format('select public.cf_control_alert_ack(%L, %L)::text', pg_temp.c('T'), '40000000-0000-4000-8000-000000000001')), '%"acknowledged": true%');
select pg_temp.chk('acknowledgement records who', (select acknowledged_by::text from public.alerts where id = '40000000-0000-4000-8000-000000000001'), pg_temp.c('OP'));
select pg_temp.try_as('authenticated', pg_temp.c('OP'), format('select public.cf_control_alert_ack(%L, %L)::text', pg_temp.c('T'), '40000000-0000-4000-8000-000000000001'));
select pg_temp.chk('repeat acknowledgement audited once', (select count(*)::text from public.audit_logs where action = 'alert.ack'), '1');
select pg_temp.chk('unknown alert → not found', pg_temp.try_as('authenticated', pg_temp.c('OP'), format('select public.cf_control_alert_ack(%L, gen_random_uuid())::text', pg_temp.c('T'))), 'ERR P0002%');
select pg_temp.chk('admin reads the audit log', pg_temp.try_as('authenticated', pg_temp.c('AD'), format($q$select (public.cf_control_audit(%L)::text like '%%alert.ack%%')::text$q$, pg_temp.c('T'))), 'true');

-- Unregistered chargers (0029) -----------------------------------------------------------
select pg_temp.chk('unregistered: wrong Worker token refused', pg_temp.try_as('anon', null, format('select public.ocpp_worker_unregistered(%L, %L)::text', repeat('x', 40), 'CP-X')), 'ERR 42501%');
select pg_temp.chk('unregistered: users cannot report', pg_temp.try_as('authenticated', pg_temp.c('AD'), format('select public.ocpp_worker_unregistered(%L, %L)::text', pg_temp.c('T'), 'CP-X')), 'ERR 42501 permission denied%');
select pg_temp.chk('unregistered: markup refused', pg_temp.try_as('anon', null, format('select public.ocpp_worker_unregistered(%L, %L)::text', pg_temp.c('T'), '<b>x</b>')), 'ERR 22023%');
select pg_temp.try_as('anon', null, format('select public.ocpp_worker_unregistered(%L, %L)::text', pg_temp.c('T'), 'CP-FLOOD-' || i)) from generate_series(1, 60) i;
select pg_temp.chk('unregistered: at most 50 kept', (select count(*)::text from ocpp_private.unregistered_chargers), '50');
delete from ocpp_private.unregistered_chargers;
select pg_temp.try_as('anon', null, format('select public.ocpp_worker_unregistered(%L, %L)::text', pg_temp.c('T'), 'CP-TYPO'));
insert into ocpp_private.unregistered_chargers (identity) select ocpp_identity from public.chargers limit 1;
insert into ocpp_private.unregistered_chargers values ('CP-OLD', now() - interval '9 days', now() - interval '8 days');
select pg_temp.chk('unregistered: only recent identities still not registered', pg_temp.try_as('authenticated', pg_temp.c('OP'), format($q$select string_agg(x ->> 'identity', ',') from jsonb_array_elements(public.cf_control_overview(%L) -> 'unregistered') x$q$, pg_temp.c('T'))), 'CP-TYPO');

\ir report.psql
rollback;

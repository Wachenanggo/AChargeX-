-- Availability command (0021): validation, roles, durable row; existing commands unchanged.
\set ON_ERROR_STOP 1
begin;

\ir helpers.psql

insert into ctx values ('T', 'tttttttttttttttttttttttttttttttttttttttt'),
  ('D', 'd0000000-0000-0000-0000-000000000091'), ('OP', 'c0000000-0000-0000-0000-000000000091'), ('OW', 'b0000000-0000-0000-0000-000000000091');
insert into auth.users (id, email) select v::uuid, k || '@avl.test.ph' from ctx where k in ('D','OP','OW');
update public.profiles set role = 'operator' where id = pg_temp.c('OP')::uuid;
update public.profiles set role = 'owner' where id = pg_temp.c('OW')::uuid;
insert into public.stations (id, owner_id, name, address, city, lat, lng, listing_status) values ('stn-avl', pg_temp.c('OW')::uuid, 'Avl', 'Addr', 'Davao', 7.07, 125.6, 'approved');
insert into public.chargers (id, station_id, ocpp_identity, connected, commissioned) values ('chg-avl', 'stn-avl', 'CP-AVL', true, true);
create function pg_temp.cmd(p_who text, p_id text, p_cmd text, p_params text) returns text language sql as $$
  select pg_temp.try_as('authenticated', pg_temp.c(p_who),
    format('select public.cf_control_command_create(%L, %L::uuid, ''CP-AVL'', %L, %L::jsonb)::text', pg_temp.c('T'), p_id, p_cmd, p_params)) $$;

select pg_temp.chk('operator can take a charger out of service', (pg_temp.cmd('OP', 'a0000000-0000-4000-8000-000000000001', 'availability', '{"connectorId":0,"type":"Inoperative"}')::jsonb ->> 'status'), 'pending');
select pg_temp.chk('row stored with clean params', (select params::text from public.remote_commands where id = 'a0000000-0000-4000-8000-000000000001'), '{"type": "Inoperative", "connectorId": 0}');
select pg_temp.chk('bad type refused', pg_temp.cmd('OP', 'a0000000-0000-4000-8000-000000000002', 'availability', '{"connectorId":1,"type":"Broken"}'), 'ERR 22023%');
select pg_temp.chk('connector 100 refused', pg_temp.cmd('OP', 'a0000000-0000-4000-8000-000000000003', 'availability', '{"connectorId":100,"type":"Operative"}'), 'ERR 22023%');
select pg_temp.chk('owner cannot use the Control command', pg_temp.cmd('OW', 'a0000000-0000-4000-8000-000000000004', 'availability', '{"connectorId":0,"type":"Inoperative"}'), 'ERR 42501%');
select pg_temp.chk('driver cannot', pg_temp.cmd('D', 'a0000000-0000-4000-8000-000000000005', 'availability', '{"connectorId":0,"type":"Inoperative"}'), 'ERR 42501%');
select pg_temp.chk('same id replays, no second row', (pg_temp.cmd('OP', 'a0000000-0000-4000-8000-000000000001', 'availability', '{"connectorId":0,"type":"Inoperative"}')::jsonb ->> 'created'), 'false');
select pg_temp.chk('reset still admin-only', pg_temp.cmd('OP', 'a0000000-0000-4000-8000-000000000006', 'reset', '{}'), 'ERR 42501%');
select pg_temp.chk('audited', (select count(*)::text from public.audit_logs where action = 'command.availability'), '1');

\ir report.psql
rollback;

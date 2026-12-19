-- Owner availability (0022): own chargers only; idempotent id; reads own commands only.
\set ON_ERROR_STOP 1
begin;

\ir helpers.psql

insert into ctx values ('T', 'tttttttttttttttttttttttttttttttttttttttt'),
  ('OA', 'b0000000-0000-0000-0000-0000000000a1'), ('OB', 'b0000000-0000-0000-0000-0000000000a2'), ('D', 'd0000000-0000-0000-0000-0000000000a1');
insert into auth.users (id, email) select v::uuid, k || '@oav.test.ph' from ctx where k in ('OA','OB','D');
update public.profiles set role = 'owner' where id in (pg_temp.c('OA')::uuid, pg_temp.c('OB')::uuid);
insert into public.stations (id, owner_id, name, address, city, lat, lng, listing_status) values
  ('stn-oa', pg_temp.c('OA')::uuid, 'OA', 'Addr', 'Davao', 7.07, 125.6, 'approved'),
  ('stn-ob', pg_temp.c('OB')::uuid, 'OB', 'Addr', 'Davao', 7.07, 125.6, 'approved');
insert into public.chargers (id, station_id, ocpp_identity, connected, commissioned) values
  ('chg-oa', 'stn-oa', 'CP-OA', true, true), ('chg-ob', 'stn-ob', 'CP-OB', true, true);
create function pg_temp.av(p_who text, p_id text, p_st text, p_cp text, p_type text) returns text language sql as $$
  select pg_temp.try_as('authenticated', pg_temp.c(p_who),
    format('select public.cf_owner_charger_availability(%L, %L::uuid, %L, %L, %L)::text', pg_temp.c('T'), p_id, p_st, p_cp, p_type)) $$;

select pg_temp.chk('owner takes own charger out of service', (pg_temp.av('OA', 'b1000000-0000-4000-8000-000000000001', 'stn-oa', 'CP-OA', 'Inoperative')::jsonb ->> 'status'), 'pending');
select pg_temp.chk('stored as availability by owner', (select command || '/' || requested_role from public.remote_commands where id = 'b1000000-0000-4000-8000-000000000001'), 'availability/owner');
select pg_temp.chk('other owner: station not found', pg_temp.av('OB', 'b1000000-0000-4000-8000-000000000002', 'stn-oa', 'CP-OA', 'Inoperative'), 'ERR P0002 station not found%');
select pg_temp.chk('own station but other charger: not found', pg_temp.av('OA', 'b1000000-0000-4000-8000-000000000003', 'stn-oa', 'CP-OB', 'Inoperative'), 'ERR P0002 charger not found%');
select pg_temp.chk('driver refused', pg_temp.av('D', 'b1000000-0000-4000-8000-000000000004', 'stn-oa', 'CP-OA', 'Inoperative'), 'ERR P0002%');
select pg_temp.chk('bad type refused', pg_temp.av('OA', 'b1000000-0000-4000-8000-000000000005', 'stn-oa', 'CP-OA', 'Off'), 'ERR 22023%');
select pg_temp.chk('replay same id: no new row', (pg_temp.av('OA', 'b1000000-0000-4000-8000-000000000001', 'stn-oa', 'CP-OA', 'Inoperative')::jsonb ->> 'created'), 'false');
select pg_temp.chk('owner reads own command', pg_temp.try_as('authenticated', pg_temp.c('OA'), format('select public.cf_owner_command(%L, ''b1000000-0000-4000-8000-000000000001'') ->> ''command''', pg_temp.c('T'))), 'availability');
select pg_temp.chk('other owner cannot read it', pg_temp.try_as('authenticated', pg_temp.c('OB'), format('select public.cf_owner_command(%L, ''b1000000-0000-4000-8000-000000000001'')::text', pg_temp.c('T'))), 'ERR P0002%');
select pg_temp.chk('wrong worker token refused', pg_temp.try_as('authenticated', pg_temp.c('OA'), 'select public.cf_owner_charger_availability(''x'', gen_random_uuid(), ''stn-oa'', ''CP-OA'', ''Operative'')::text'), 'ERR 42501%');

\ir report.psql
rollback;

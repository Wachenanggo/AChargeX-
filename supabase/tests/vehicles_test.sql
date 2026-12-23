-- 0011 garage functions as anon and two drivers (RLS only, SECURITY INVOKER). Rolled back.
\set ON_ERROR_STOP 1
begin;

\ir helpers.psql

insert into ctx values ('A', 'd0000000-0000-0000-0000-0000000000a1'), ('B', 'd0000000-0000-0000-0000-0000000000b1');
insert into auth.users (id, email) select v::uuid, k || '@test.ph' from ctx where k in ('A','B');

create function pg_temp.add(p_who text, p_json text) returns text language sql as $$
  select pg_temp.try_as('authenticated', pg_temp.c(p_who), format('select public.cf_vehicle_add(%L::jsonb)::text', p_json));
$$;

select pg_temp.chk('anon cannot add a vehicle', pg_temp.try_as('anon', null, $q$select public.cf_vehicle_add('{"make":"BYD","model":"Dolphin","connectors":["CCS2"]}')::text$q$), 'ERR 42501 permission denied%');
select pg_temp.chk('first vehicle is selected', pg_temp.add('A', '{"make":"BYD","model":"Dolphin","connectors":["CCS2","Type2","Bogus"],"batteryKwh":44.9,"bodyType":"hatch","plate":"NAB 1234 TOO LONG"}'),
  '%"isSelected": true%');
insert into ctx select 'V1', (select id::text from public.vehicles where user_id = pg_temp.c('A')::uuid);
select pg_temp.chk('unknown connector types are dropped, plate is cut to 12', (select connectors::text || ' ' || plate from public.vehicles where id = pg_temp.c('V1')::uuid), '{CCS2,Type2} NAB 1234 TOO');
select pg_temp.chk('second vehicle is not selected', pg_temp.add('A', '{"make":"Tesla","model":"Model 3","connectors":["CCS2"]}'), '%"isSelected": false%');
insert into ctx select 'V2', (select id::text from public.vehicles where user_id = pg_temp.c('A')::uuid and make = 'Tesla');
select pg_temp.chk('no connector type refused', pg_temp.add('A', '{"make":"X","model":"Y","connectors":["Bogus"]}'), 'ERR 22023 Select at least one connector type%');
select pg_temp.chk('battery outside 1-250 refused', pg_temp.add('A', '{"make":"X","model":"Y","connectors":["CCS2"],"batteryKwh":900}'), 'ERR 22023 batteryKwh%');
select pg_temp.chk('battery not a number refused', pg_temp.add('A', '{"make":"X","model":"Y","connectors":["CCS2"],"batteryKwh":"lots"}'), 'ERR 22023 batteryKwh must be a number%');
select pg_temp.chk('empty make refused', pg_temp.add('A', '{"make":" ","model":"Y","connectors":["CCS2"]}'), 'ERR 22023 make%');

-- Isolation: B sees and changes nothing of A's.
select pg_temp.chk('driver A lists two vehicles, oldest first', pg_temp.try_as('authenticated', pg_temp.c('A'), $q$select string_agg(x ->> 'make', ',') from jsonb_array_elements(public.cf_vehicles()) x$q$), 'BYD,Tesla');
select pg_temp.chk('driver B lists none through cf_vehicles', pg_temp.try_as('authenticated', pg_temp.c('B'), 'select public.cf_vehicles()::text'), '[]');
select pg_temp.chk('driver B lists none of A''s vehicles', pg_temp.try_as('authenticated', pg_temp.c('B'), 'select count(*)::text from public.vehicles'), '0');
select pg_temp.chk('driver B cannot select A''s vehicle', pg_temp.try_as('authenticated', pg_temp.c('B'), format($q$select public.cf_vehicle_update(%L, '{"isSelected":true}')::text$q$, pg_temp.c('V2'))), 'ERR P0002 Vehicle not found%');
select pg_temp.chk('driver B cannot delete A''s vehicle', pg_temp.try_as('authenticated', pg_temp.c('B'), format('select public.cf_vehicle_delete(%L)::text', pg_temp.c('V1'))), 'ERR P0002 Vehicle not found%');
select pg_temp.chk('driver B cannot insert a row for A through the table', pg_temp.try_as('authenticated', pg_temp.c('B'),
  format($q$insert into public.vehicles (user_id, make, model, connectors) values (%L, 'X', 'Y', '{CCS2}') returning id::text$q$, pg_temp.c('A'))), 'ERR 42501 new row violates row-level security%');

-- Selection and update.
select pg_temp.chk('selecting the second vehicle', pg_temp.try_as('authenticated', pg_temp.c('A'), format($q$select public.cf_vehicle_update(%L, '{"isSelected":true,"nickname":"  Daily  ","batteryKwh":60}')::text$q$, pg_temp.c('V2'))), '%"nickname": "Daily"%');
select pg_temp.chk('exactly one selected vehicle after the switch', (select string_agg(make || '=' || is_selected, ',' order by make) from public.vehicles where user_id = pg_temp.c('A')::uuid), 'BYD=false,Tesla=true');
select pg_temp.chk('update keeps connectors when the new list has no valid type', pg_temp.try_as('authenticated', pg_temp.c('A'), format($q$select public.cf_vehicle_update(%L, '{"connectors":["Bogus"]}') ->> 'connectors'$q$, pg_temp.c('V2'))), '["CCS2"]');
select pg_temp.chk('update refuses a battery outside 1-250', pg_temp.try_as('authenticated', pg_temp.c('A'), format($q$select public.cf_vehicle_update(%L, '{"batteryKwh":0}')::text$q$, pg_temp.c('V2'))), 'ERR 22023 batteryKwh%');

-- Changing what car it is (0031).
select pg_temp.chk('driver changes the car and its plate', pg_temp.try_as('authenticated', pg_temp.c('A'), format($q$select (public.cf_vehicle_update(%L, '{"make":" Nissan ","model":"Leaf","bodyType":"hatch","plate":"NAB 1234","connectors":["CHAdeMO","Type2"],"batteryKwh":40}') - 'id' - 'userId')::text$q$, pg_temp.c('V1'))),
  '{"make": "Nissan", "model": "Leaf", "plate": "NAB 1234", "bodyType": "hatch", "batteryKwh": 40.0, "connectors": ["CHAdeMO", "Type2"], "isSelected": false}');
select pg_temp.chk('an unknown body type is ignored and an empty battery clears it', pg_temp.try_as('authenticated', pg_temp.c('A'), format($q$select (public.cf_vehicle_update(%L, '{"bodyType":"tank","batteryKwh":null}') - 'id' - 'userId')::text$q$, pg_temp.c('V1'))),
  '{"make": "Nissan", "model": "Leaf", "plate": "NAB 1234", "bodyType": "hatch", "connectors": ["CHAdeMO", "Type2"], "isSelected": false}');
select pg_temp.chk('an empty make is refused on update', pg_temp.try_as('authenticated', pg_temp.c('A'), format($q$select public.cf_vehicle_update(%L, '{"make":" "}')::text$q$, pg_temp.c('V1'))), 'ERR 22023 make%');
select pg_temp.chk('a long model is refused on update', pg_temp.try_as('authenticated', pg_temp.c('A'), format($q$select public.cf_vehicle_update(%L, jsonb_build_object('model', repeat('x', 61)))::text$q$, pg_temp.c('V1'))), 'ERR 22023 model%');
select pg_temp.chk('driver B cannot change A''s car', pg_temp.try_as('authenticated', pg_temp.c('B'), format($q$select public.cf_vehicle_update(%L, '{"make":"Hacked"}')::text$q$, pg_temp.c('V1'))), 'ERR P0002 Vehicle not found%');
update public.vehicles set make = 'BYD' where id = pg_temp.c('V1')::uuid;

-- Deleting the selected vehicle selects the oldest remaining one.
select pg_temp.chk('delete the selected vehicle', pg_temp.try_as('authenticated', pg_temp.c('A'), format('select public.cf_vehicle_delete(%L)::text', pg_temp.c('V2'))), '{"ok": true}');
select pg_temp.chk('the remaining vehicle is selected', (select string_agg(make || '=' || is_selected, ',') from public.vehicles where user_id = pg_temp.c('A')::uuid), 'BYD=true');

-- The 10-vehicle limit.
select pg_temp.add('A', format('{"make":"M%s","model":"X","connectors":["Type2"]}', n)) from generate_series(1, 9) n;
select pg_temp.chk('ten vehicles stored', (select count(*)::text from public.vehicles where user_id = pg_temp.c('A')::uuid), '10');
select pg_temp.chk('eleventh vehicle refused', pg_temp.add('A', '{"make":"X","model":"Y","connectors":["CCS2"]}'), 'ERR 55000 Vehicle limit reached%');

\ir report.psql
rollback;

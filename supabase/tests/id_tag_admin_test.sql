-- Admin card blocks (0014): admin only, Blocked everywhere, the driver cannot lift it, audited.
\set ON_ERROR_STOP 1
begin;

\ir helpers.psql

insert into ctx values ('T', 'tttttttttttttttttttttttttttttttttttttttt'),
  ('D',  'd0000000-0000-0000-0000-000000000031'),
  ('OP', 'c0000000-0000-0000-0000-000000000031'),
  ('AD', 'e0000000-0000-0000-0000-000000000031');
insert into auth.users (id, email) select v::uuid, k || '@cardadm.test.ph' from ctx where k in ('D','OP','AD');
update public.profiles set role = 'operator' where id = pg_temp.c('OP')::uuid;
update public.profiles set role = 'admin' where id = pg_temp.c('AD')::uuid;
insert into public.stations (id, name, address, city, lat, lng, listing_status) values ('stn-cadm', 'Admin card test', 'Admin address', 'Davao', 7.07, 125.6, 'approved');
insert into public.chargers (id, station_id, ocpp_identity, connected, commissioned) values ('chg-cadm', 'stn-cadm', 'CP-CADM', true, true);

create function pg_temp.as_(p_who text, p_sql text) returns text language sql as $$
  select pg_temp.try_as('authenticated', pg_temp.c(p_who), replace(p_sql, '$T', quote_literal(pg_temp.c('T'))));
$$;
create function pg_temp.auth(p_tag text) returns text language sql as $$
  select pg_temp.try_as('anon', null, format('select public.ocpp_worker_call(%L, %L, %L, %L::jsonb)::jsonb ->> ''status''',
    pg_temp.c('T'), 'CP-CADM', 'authorize', jsonb_build_object('idTag', p_tag)));
$$;

insert into ctx values ('C', pg_temp.as_('D', 'select public.cf_id_tag_add($T, ''04AD0001'', null)::text'));
select pg_temp.chk('anon cannot block', pg_temp.try_as('anon', null, format('select public.cf_admin_id_tag_block(%L, %L, true, %L)::text', pg_temp.c('T'), '04AD0001', 'fraud')), 'ERR 42501 permission denied%');
select pg_temp.chk('operator cannot block', pg_temp.as_('OP', 'select public.cf_admin_id_tag_block($T, ''04AD0001'', true, ''reported stolen'')::text'), 'ERR 42501 administrators only%');
select pg_temp.chk('driver cannot block', pg_temp.as_('D', 'select public.cf_admin_id_tag_block($T, ''04AD0001'', true, ''reported stolen'')::text'), 'ERR 42501 administrators only%');
select pg_temp.chk('reason required', pg_temp.as_('AD', 'select public.cf_admin_id_tag_block($T, ''04AD0001'', true, ''x'')::text'), 'ERR 22023 reason must be%');
select pg_temp.chk('unknown card', pg_temp.as_('AD', 'select public.cf_admin_id_tag_block($T, ''FFFF9999'', true, ''reported stolen'')::text'), 'ERR P0002 card not found%');
select pg_temp.chk('admin blocks by number (with separators)', pg_temp.as_('AD', 'select (public.cf_admin_id_tag_block($T, ''04:ad:00:01'', true, ''reported stolen'') ->> ''status'')'), 'blocked');
select pg_temp.chk('charger gets Blocked', pg_temp.auth('04AD0001'), 'Blocked');
select pg_temp.chk('driver cannot unblock an admin block', pg_temp.as_('D', format('select public.cf_id_tag_update($T, %L, ''active'', null)::text', pg_temp.c('C')::jsonb ->> 'id')), 'ERR 55000 this card was blocked by AChargeX support%');
select pg_temp.chk('driver may still rename it', pg_temp.as_('D', format('select public.cf_id_tag_update($T, %L, null, ''Old card'')::jsonb ->> ''status''', pg_temp.c('C')::jsonb ->> 'id')), 'blocked');
select pg_temp.chk('admin lifts the hold; the card stays blocked', pg_temp.as_('AD', 'select (public.cf_admin_id_tag_block($T, ''04AD0001'', false, ''found again'') - ''id'')::text'), '{"status": "blocked", "cardEnding": "0001", "adminBlocked": false}');
select pg_temp.chk('still Blocked until the driver turns it on', pg_temp.auth('04AD0001'), 'Blocked');
select pg_temp.chk('driver turns it back on', pg_temp.as_('D', format('select public.cf_id_tag_update($T, %L, ''active'', null)::jsonb ->> ''status''', pg_temp.c('C')::jsonb ->> 'id')), 'active');
select pg_temp.chk('charger: no longer Blocked', pg_temp.auth('04AD0001'), 'Invalid');
select pg_temp.chk('audit: block and unblock, card ending only', (select string_agg(action, ',' order by action) from public.audit_logs where action like 'id_tag.admin_%' and detail like 'card ending 0001:%'), 'id_tag.admin_block,id_tag.admin_unblock');

\ir report.psql
rollback;

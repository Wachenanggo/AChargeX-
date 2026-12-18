-- Owner (Network) API functions from 0008, exercised as anon / driver / owner A /
-- owner B / admin / super_admin. Everything runs in one transaction and is rolled back.
-- Run through supabase/tests/owner_api_check.sh.
\set ON_ERROR_STOP 1
begin;

create temp table results (n serial, name text, ok boolean, got text);
create temp table ctx (k text primary key, v text);

-- Runs p_sql as p_role with auth.uid() = p_uid; returns the first value as text,
-- or 'ERR <sqlstate> <message>' when it raises.
create function pg_temp.try_as(p_role text, p_uid text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_uid, ''), true);
    execute format('set local role %I', p_role);
    execute p_sql into v;
    reset role;
    return coalesce(v, '<null>');
  exception when others then
    return 'ERR ' || sqlstate || ' ' || sqlerrm;
  end;
end $$;
create function pg_temp.chk(p_name text, p_got text, p_like text) returns void language sql as $$
  insert into results (name, ok, got) values (p_name, p_got like p_like, p_got);
$$;
create function pg_temp.c(p_k text) returns text language sql as $$ select v from ctx where k = p_k $$;

-- Fixtures ------------------------------------------------------------------
insert into ocpp_private.worker_tokens (name, token_sha256)
values ('test', sha256(convert_to('tttttttttttttttttttttttttttttttttttttttt', 'UTF8')));
insert into ctx values ('T', 'tttttttttttttttttttttttttttttttttttttttt'),
  ('V1', 'hmac-sha256$' || repeat('a', 32) || '$' || repeat('b', 64)),
  ('V2', 'hmac-sha256$' || repeat('c', 32) || '$' || repeat('d', 64)),
  ('D',  'd0000000-0000-0000-0000-000000000001'),
  ('OA', 'a0000000-0000-0000-0000-000000000001'),
  ('OB', 'b0000000-0000-0000-0000-000000000001'),
  ('AD', 'e0000000-0000-0000-0000-000000000001'),
  ('SA', 'f0000000-0000-0000-0000-000000000001');
insert into auth.users (id, email) select v::uuid, k || '@test.ph' from ctx where k in ('D','OA','OB','AD','SA');
update public.profiles set role = 'owner' where id in (pg_temp.c('OA')::uuid, pg_temp.c('OB')::uuid);
update public.profiles set role = 'admin' where id = pg_temp.c('AD')::uuid;
update public.profiles set role = 'super_admin' where id = pg_temp.c('SA')::uuid;

insert into ctx values ('stationBody', $j${"name":"Owner A Hub","address":"Km 7 Lanang","city":"Davao City","lat":7.1,"lng":125.6,
  "chargers":[{"vendor":"Acme","model":"AC22","ocppVersion":"1.6","connectors":[{"type":"Type2","current":"AC","powerKw":22,"pricePerKwh":24.5},{"type":"CCS2","current":"DC","powerKw":60,"pricePerKwh":30}]}]}$j$);

-- Access gates ----------------------------------------------------------------
select pg_temp.chk('anon cannot call owner functions', pg_temp.try_as('anon', null, format('select public.cf_owner_stations(%L)::text', pg_temp.c('T'))), 'ERR 42501 permission denied%');
select pg_temp.chk('wrong Worker token is refused', pg_temp.try_as('authenticated', pg_temp.c('OA'), format('select public.cf_owner_stations(%L)::text', repeat('x', 40))), 'ERR 42501 forbidden%');
select pg_temp.chk('driver cannot list owner stations', pg_temp.try_as('authenticated', pg_temp.c('D'), format('select public.cf_owner_stations(%L)::text', pg_temp.c('T'))), 'ERR 42501 station owners only%');
select pg_temp.chk('no session → 28000', pg_temp.try_as('authenticated', null, format('select public.cf_owner_stations(%L)::text', pg_temp.c('T'))), 'ERR 28000%');
select pg_temp.chk('browser cannot read qr_labels', pg_temp.try_as('authenticated', pg_temp.c('OA'), 'select count(*)::text from public.qr_labels'), 'ERR 42501 permission denied%');
select pg_temp.chk('anon cannot read qr_labels', pg_temp.try_as('anon', null, 'select count(*)::text from public.qr_labels'), 'ERR 42501 permission denied%');
select pg_temp.chk('browser cannot read private schema', pg_temp.try_as('authenticated', pg_temp.c('OA'), 'select count(*)::text from ocpp_private.owner_requests'), 'ERR 42501 permission denied%');

-- Owner registration ------------------------------------------------------------
select pg_temp.chk('driver applies as owner', pg_temp.try_as('authenticated', pg_temp.c('D'), format($q$select public.cf_owner_apply(%L, '{"businessName":"Dee Charging","tin":"123-456-789-000","contactEmail":"d@test.ph"}')::text$q$, pg_temp.c('T'))), '%"status": "pending"%');
select pg_temp.chk('bad TIN refused', pg_temp.try_as('authenticated', pg_temp.c('D'), format($q$select public.cf_owner_apply(%L, '{"businessName":"Dee","tin":"12"}')::text$q$, pg_temp.c('T'))), 'ERR 22023%');
select pg_temp.chk('admin cannot apply', pg_temp.try_as('authenticated', pg_temp.c('AD'), format($q$select public.cf_owner_apply(%L, '{"businessName":"Adm"}')::text$q$, pg_temp.c('T'))), 'ERR 42501%');
select pg_temp.chk('driver cannot decide applications', pg_temp.try_as('authenticated', pg_temp.c('D'), format('select public.cf_admin_owner_decide(%L, %L, true)::text', pg_temp.c('T'), pg_temp.c('D'))), 'ERR 42501 administrators only%');
select pg_temp.chk('owner cannot list applications', pg_temp.try_as('authenticated', pg_temp.c('OA'), format('select public.cf_admin_owner_applications(%L)::text', pg_temp.c('T'))), 'ERR 42501%');
select pg_temp.chk('admin lists pending applications', pg_temp.try_as('authenticated', pg_temp.c('AD'), format('select public.cf_admin_owner_applications(%L)::text', pg_temp.c('T'))), '%Dee Charging%');
select pg_temp.chk('admin approves', pg_temp.try_as('authenticated', pg_temp.c('AD'), format('select public.cf_admin_owner_decide(%L, %L, true, %L)::text', pg_temp.c('T'), pg_temp.c('D'), 'documents ok')), '%approved%');
select pg_temp.chk('approval makes the account an owner', (select role::text from public.profiles where id = pg_temp.c('D')::uuid), 'owner');
select pg_temp.chk('approval sets app_metadata.role', (select raw_app_meta_data ->> 'role' from auth.users where id = pg_temp.c('D')::uuid), 'owner');
select pg_temp.chk('decision cannot be repeated', pg_temp.try_as('authenticated', pg_temp.c('AD'), format('select public.cf_admin_owner_decide(%L, %L, false)::text', pg_temp.c('T'), pg_temp.c('D'))), 'ERR 55000%');
select pg_temp.chk('approval audited with the admin as actor', (select actor_id || ' ' || actor_role from public.audit_logs where action = 'owner.approve'), pg_temp.c('AD') || ' admin');

-- Station onboarding -----------------------------------------------------------
insert into ctx select 'createA', pg_temp.try_as('authenticated', pg_temp.c('OA'),
  format('select public.cf_owner_station_create(%L, %L::jsonb, array[%L], %L)::text', pg_temp.c('T'), pg_temp.c('stationBody'), pg_temp.c('V1'), 'create-key-0001'));
select pg_temp.chk('owner creates a draft station', pg_temp.c('createA'), '%"listing_status": "draft"%');
insert into ctx select 'stationA', pg_temp.c('createA')::jsonb -> 'station' ->> 'id';
insert into ctx select 'chargerA', pg_temp.c('createA')::jsonb -> 'credentials' -> 0 ->> 'chargerId';
insert into ctx select 'identA', pg_temp.c('createA')::jsonb -> 'credentials' -> 0 ->> 'ocppIdentity';
insert into ctx select 'connA', (select id from public.connectors where station_id = pg_temp.c('stationA') and ocpp_connector_id = 1);
select pg_temp.chk('server-generated charger identity', pg_temp.c('identA'), 'AX-________');
select pg_temp.chk('station is owned by the caller', (select owner_id::text from public.stations where id = pg_temp.c('stationA')), pg_temp.c('OA'));
select pg_temp.chk('two connectors and two tariffs', (select count(*)::text from public.connectors where station_id = pg_temp.c('stationA')) || '/' || (select count(*)::text from public.tariffs where station_id = pg_temp.c('stationA')), '2/2');
select pg_temp.chk('verifier stored, never returned', (select password_hash from public.charger_credentials where ocpp_identity = pg_temp.c('identA')), pg_temp.c('V1'));
select pg_temp.chk('create response has no verifier', (pg_temp.c('createA') like '%hmac-sha256%')::text, 'false');
select pg_temp.chk('create audited', (select count(*)::text from public.audit_logs where action = 'station.create' and target = pg_temp.c('stationA')), '1');
select pg_temp.chk('retry with same key replays without credentials', pg_temp.try_as('authenticated', pg_temp.c('OA'),
  format('select public.cf_owner_station_create(%L, %L::jsonb, array[%L], %L)::text', pg_temp.c('T'), pg_temp.c('stationBody'), pg_temp.c('V2'), 'create-key-0001')), '%"replayed": true%"credentials": []%');
select pg_temp.chk('replay created nothing', (select count(*)::text from public.stations where owner_id = pg_temp.c('OA')::uuid), '1');
select pg_temp.chk('driver cannot create stations', pg_temp.try_as('authenticated', 'd0000000-0000-0000-0000-00000000000f',
  format('select public.cf_owner_station_create(%L, %L::jsonb, array[%L], %L)::text', pg_temp.c('T'), pg_temp.c('stationBody'), pg_temp.c('V1'), 'create-key-0002')), 'ERR 28000%');

-- Invalid input: each raises 22023 and leaves no partial rows.
select pg_temp.chk('invalid: ' || x.label, pg_temp.try_as('authenticated', pg_temp.c('OA'),
  format('select public.cf_owner_station_create(%L, %L::jsonb, %L::text[], %L)::text', pg_temp.c('T'), x.body, x.verifiers, 'bad-key-' || x.n)), 'ERR 22023%')
from (values
  (1, 'no chargers', '{"name":"Hub","address":"Addr","city":"Davao","lat":7.1,"lng":125.6,"chargers":[]}', '{}'),
  (2, 'latitude outside PH', replace(pg_temp.c('stationBody'), '"lat":7.1', '"lat":30'), '{' || pg_temp.c('V1') || '}'),
  (3, 'connector type', replace(pg_temp.c('stationBody'), '"Type2"', '"XYZ"'), '{' || pg_temp.c('V1') || '}'),
  (4, 'price below 1', replace(pg_temp.c('stationBody'), '24.5', '0.5'), '{' || pg_temp.c('V1') || '}'),
  (5, 'price above 200', replace(pg_temp.c('stationBody'), '24.5', '200.01'), '{' || pg_temp.c('V1') || '}'),
  (6, 'plaintext password instead of verifier', pg_temp.c('stationBody'), '{hunter2-password}'),
  (7, 'verifier count mismatch', pg_temp.c('stationBody'), '{' || pg_temp.c('V1') || ',' || pg_temp.c('V2') || '}'),
  (8, 'AC/DC', replace(pg_temp.c('stationBody'), '"AC"', '"XX"'), '{' || pg_temp.c('V1') || '}'),
  (9, 'nine connectors', replace(pg_temp.c('stationBody'), '"connectors":[', '"connectors":[' || repeat('{"type":"Type2","current":"AC","powerKw":7,"pricePerKwh":20},', 8)), '{' || pg_temp.c('V1') || '}'),
  (10, 'power above 400 kW', replace(pg_temp.c('stationBody'), '"powerKw":60', '"powerKw":401'), '{' || pg_temp.c('V1') || '}'),
  (11, 'name too short', replace(pg_temp.c('stationBody'), 'Owner A Hub', 'X'), '{' || pg_temp.c('V1') || '}')
) as x(n, label, body, verifiers);
select pg_temp.chk('21 chargers refused', pg_temp.try_as('authenticated', pg_temp.c('OA'),
  format('select public.cf_owner_station_create(%L, %L::jsonb, %L::text[], %L)::text', pg_temp.c('T'),
    jsonb_set(pg_temp.c('stationBody')::jsonb, '{chargers}', (select jsonb_agg(pg_temp.c('stationBody')::jsonb -> 'chargers' -> 0) from generate_series(1, 21)))::text,
    (select array_agg(pg_temp.c('V1')) from generate_series(1, 21))::text, 'bad-key-21')), 'ERR 22023%');
select pg_temp.chk('failed creates left no rows', (select count(*)::text from public.stations where owner_id = pg_temp.c('OA')::uuid)
  || '/' || (select count(*)::text from public.chargers c join public.stations s on s.id = c.station_id where s.owner_id = pg_temp.c('OA')::uuid)
  || '/' || (select count(*)::text from public.audit_logs where action = 'station.create'), '1/1/1');

-- Owner isolation ----------------------------------------------------------------
select pg_temp.chk('owner B: ' || x.label, pg_temp.try_as('authenticated', pg_temp.c('OB'), x.q), 'ERR P0002%')
from (values
  ('read A''s station', format('select public.cf_owner_station(%L, %L)::text', pg_temp.c('T'), pg_temp.c('stationA'))),
  ('update A''s station', format($q$select public.cf_owner_station_update(%L, %L, '{"name":"Taken"}')::text$q$, pg_temp.c('T'), pg_temp.c('stationA'))),
  ('submit A''s station', format('select public.cf_station_transition(%L, %L, %L)::text', pg_temp.c('T'), pg_temp.c('stationA'), 'pending')),
  ('read A''s charger', format('select public.cf_owner_charger(%L, %L, %L)::text', pg_temp.c('T'), pg_temp.c('stationA'), pg_temp.c('chargerA'))),
  ('rotate A''s password', format('select public.cf_owner_rotate_password(%L, %L, %L, %L)::text', pg_temp.c('T'), pg_temp.c('stationA'), pg_temp.c('chargerA'), pg_temp.c('V2'))),
  ('list A''s QR labels', format('select public.cf_owner_qr_list(%L, %L)::text', pg_temp.c('T'), pg_temp.c('stationA'))),
  ('create A''s QR label', format('select public.cf_owner_qr_create(%L, %L, null, null, false)::text', pg_temp.c('T'), pg_temp.c('stationA'))),
  ('unknown station looks the same', format('select public.cf_owner_station(%L, %L)::text', pg_temp.c('T'), 'stn-does-not-exist'))
) as x(label, q);
select pg_temp.chk('owner B list excludes A', pg_temp.try_as('authenticated', pg_temp.c('OB'), format('select public.cf_owner_stations(%L)::text', pg_temp.c('T'))), '[]');
select pg_temp.chk('owner A list has A', pg_temp.try_as('authenticated', pg_temp.c('OA'), format('select jsonb_array_length(public.cf_owner_stations(%L))::text', pg_temp.c('T'))), '1');
select pg_temp.chk('owner A update + tariff', pg_temp.try_as('authenticated', pg_temp.c('OA'),
  format($q$select public.cf_owner_station_update(%L, %L, jsonb_build_object('name','Owner A Hub 2','tariffs', jsonb_build_array(jsonb_build_object('id', %L, 'pricePerKwh', 26))))::text$q$,
    pg_temp.c('T'), pg_temp.c('stationA'), 'trf-' || pg_temp.c('stationA') || '-AC-24.50')), '%Owner A Hub 2%"price_per_kwh": 26.00%');
select pg_temp.chk('foreign tariff id refused', pg_temp.try_as('authenticated', pg_temp.c('OA'),
  format($q$select public.cf_owner_station_update(%L, %L, '{"tariffs":[{"id":"trf-matina-dc","pricePerKwh":1}]}')::text$q$, pg_temp.c('T'), pg_temp.c('stationA'))), 'ERR 22023%');

-- Listing transitions -------------------------------------------------------------
select pg_temp.chk('owner cannot approve own draft', pg_temp.try_as('authenticated', pg_temp.c('OA'), format('select public.cf_station_transition(%L, %L, %L)::text', pg_temp.c('T'), pg_temp.c('stationA'), 'approved')), 'ERR 55000%');
select pg_temp.chk('QR refused before approval', pg_temp.try_as('authenticated', pg_temp.c('OA'), format('select public.cf_owner_qr_create(%L, %L, null, null, false)::text', pg_temp.c('T'), pg_temp.c('stationA'))), 'ERR 55000%');
select pg_temp.chk('owner submits for review', pg_temp.try_as('authenticated', pg_temp.c('OA'), format('select public.cf_station_transition(%L, %L, %L)::text', pg_temp.c('T'), pg_temp.c('stationA'), 'pending')), '%"listing_status": "pending"%');
select pg_temp.chk('owner cannot approve pending', pg_temp.try_as('authenticated', pg_temp.c('OA'), format('select public.cf_station_transition(%L, %L, %L)::text', pg_temp.c('T'), pg_temp.c('stationA'), 'approved')), 'ERR 55000%');
select pg_temp.chk('invalid target state', pg_temp.try_as('authenticated', pg_temp.c('AD'), format('select public.cf_station_transition(%L, %L, %L)::text', pg_temp.c('T'), pg_temp.c('stationA'), 'live')), 'ERR 55000%');
select pg_temp.chk('admin approves', pg_temp.try_as('authenticated', pg_temp.c('AD'), format('select public.cf_station_transition(%L, %L, %L, %L)::text', pg_temp.c('T'), pg_temp.c('stationA'), 'approved', 'site visit ok')), '%"listing_status": "approved"%');
select pg_temp.chk('verification record written', (select decision::text || ' ' || reviewer_id::text from public.verification_records where station_id = pg_temp.c('stationA')), 'approved ' || pg_temp.c('AD'));
select pg_temp.chk('approval audited', (select count(*)::text from public.audit_logs where action = 'station.approved' and target = pg_temp.c('stationA') and actor_id = pg_temp.c('AD')), '1');

-- super_admin owning a station still cannot review it.
insert into ctx select 'createS', pg_temp.try_as('authenticated', pg_temp.c('SA'),
  format('select public.cf_owner_station_create(%L, %L::jsonb, array[%L], %L)::text', pg_temp.c('T'), pg_temp.c('stationBody'), pg_temp.c('V2'), 'create-key-sa01'));
insert into ctx select 'stationS', pg_temp.c('createS')::jsonb -> 'station' ->> 'id';
select pg_temp.try_as('authenticated', pg_temp.c('SA'), format('select public.cf_station_transition(%L, %L, %L)::text', pg_temp.c('T'), pg_temp.c('stationS'), 'pending'));
select pg_temp.chk('super_admin cannot approve own station', pg_temp.try_as('authenticated', pg_temp.c('SA'), format('select public.cf_station_transition(%L, %L, %L)::text', pg_temp.c('T'), pg_temp.c('stationS'), 'approved')), 'ERR 42501%');

-- QR labels ------------------------------------------------------------------------
insert into ctx select 'qr1', pg_temp.try_as('authenticated', pg_temp.c('OA'), format('select public.cf_owner_qr_create(%L, %L, %L, null, false)::text', pg_temp.c('T'), pg_temp.c('stationA'), pg_temp.c('connA')));
insert into ctx select 'tok1', pg_temp.c('qr1')::jsonb ->> 'token';
select pg_temp.chk('QR token is 24 url-safe characters', (pg_temp.c('tok1') ~ '^[A-Za-z0-9_-]{24}$')::text, 'true');
select pg_temp.chk('only the token hash is stored', (select count(*)::text from public.qr_labels where token_sha256 = sha256(convert_to(pg_temp.c('tok1'), 'UTF8'))), '1');
select pg_temp.chk('plaintext token not in any column', (select count(*)::text from public.qr_labels q where to_jsonb(q)::text like '%' || pg_temp.c('tok1') || '%'), '0');
select pg_temp.chk('second create reuses without the token', pg_temp.try_as('authenticated', pg_temp.c('OA'), format('select public.cf_owner_qr_create(%L, %L, %L, null, false)::text', pg_temp.c('T'), pg_temp.c('stationA'), pg_temp.c('connA'))), '%"token": null%"reused": true%');
insert into ctx select 'qr2', pg_temp.try_as('authenticated', pg_temp.c('OA'), format('select public.cf_owner_qr_create(%L, %L, %L, null, true)::text', pg_temp.c('T'), pg_temp.c('stationA'), pg_temp.c('connA')));
insert into ctx select 'tok2', pg_temp.c('qr2')::jsonb ->> 'token';
select pg_temp.chk('forceNew issues a different token', (pg_temp.c('tok2') <> pg_temp.c('tok1') and pg_temp.c('tok2') is not null)::text, 'true');
select pg_temp.chk('forceNew revoked the old label', pg_temp.try_as('anon', null, format('select public.cf_qr_resolve(%L, %L)::text', pg_temp.c('T'), pg_temp.c('tok1'))), '%"reason": "revoked"%');
select pg_temp.chk('anon resolves an active label', pg_temp.try_as('anon', null, format('select public.cf_qr_resolve(%L, %L)::text', pg_temp.c('T'), pg_temp.c('tok2'))), '{"ok": true, "stationId": "' || pg_temp.c('stationA') || '", "connectorId": "' || pg_temp.c('connA') || '"}');
select pg_temp.chk('resolve needs the Worker token', pg_temp.try_as('anon', null, format('select public.cf_qr_resolve(%L, %L)::text', repeat('x', 40), pg_temp.c('tok2'))), 'ERR 42501%');
select pg_temp.chk('malformed token', pg_temp.try_as('anon', null, format('select public.cf_qr_resolve(%L, %L)::text', pg_temp.c('T'), 'abc')), '%malformed%');
select pg_temp.chk('unknown token', pg_temp.try_as('anon', null, format('select public.cf_qr_resolve(%L, %L)::text', pg_temp.c('T'), repeat('Z', 24))), '%not_found%');
select pg_temp.chk('foreign connector refused', pg_temp.try_as('authenticated', pg_temp.c('OA'), format('select public.cf_owner_qr_create(%L, %L, %L, null, false)::text', pg_temp.c('T'), pg_temp.c('stationA'), 'con-mtn-b131-1')), 'ERR 22023%');
select pg_temp.chk('expiry 0 h refused', pg_temp.try_as('authenticated', pg_temp.c('OA'), format('select public.cf_owner_qr_create(%L, %L, null, 0, false)::text', pg_temp.c('T'), pg_temp.c('stationA'))), 'ERR 22023%');
select pg_temp.chk('expiry over 90 days refused', pg_temp.try_as('authenticated', pg_temp.c('OA'), format('select public.cf_owner_qr_create(%L, %L, null, 2161, false)::text', pg_temp.c('T'), pg_temp.c('stationA'))), 'ERR 22023%');
insert into ctx select 'qr3', pg_temp.try_as('authenticated', pg_temp.c('OA'), format('select public.cf_owner_qr_create(%L, %L, null, 2160, false)::text', pg_temp.c('T'), pg_temp.c('stationA')));
update public.qr_labels set expires_at = now() - interval '1 second' where id = (pg_temp.c('qr3')::jsonb -> 'label' ->> 'id')::uuid;
select pg_temp.chk('expired token', pg_temp.try_as('anon', null, format('select public.cf_qr_resolve(%L, %L)::text', pg_temp.c('T'), pg_temp.c('qr3')::jsonb ->> 'token')), '%expired%');
select pg_temp.chk('owner B cannot revoke A''s label', pg_temp.try_as('authenticated', pg_temp.c('OB'), format('select public.cf_owner_qr_revoke(%L, %L)::text', pg_temp.c('T'), pg_temp.c('tok2'))), 'ERR P0002%');
select pg_temp.chk('owner revokes by token', pg_temp.try_as('authenticated', pg_temp.c('OA'), format('select public.cf_owner_qr_revoke(%L, %L)::text', pg_temp.c('T'), pg_temp.c('tok2'))), '%"state": "revoked"%');
select pg_temp.chk('revoke is idempotent', pg_temp.try_as('authenticated', pg_temp.c('OA'), format('select public.cf_owner_qr_revoke(%L, %L)::text', pg_temp.c('T'), pg_temp.c('qr2')::jsonb -> 'label' ->> 'id')), '%"state": "revoked"%');
select pg_temp.chk('one revoke audit per label', (select count(*)::text from public.audit_logs where action = 'qr.revoke' and target = pg_temp.c('qr2')::jsonb -> 'label' ->> 'id'), '1');
select pg_temp.chk('list never contains token or hash', pg_temp.try_as('authenticated', pg_temp.c('OA'), format($q$select (public.cf_owner_qr_list(%L, %L)::text ~ 'token|sha256')::text$q$, pg_temp.c('T'), pg_temp.c('stationA'))), 'false');

-- Credentials and commissioning --------------------------------------------------------
select pg_temp.chk('rotate refuses plaintext', pg_temp.try_as('authenticated', pg_temp.c('OA'), format('select public.cf_owner_rotate_password(%L, %L, %L, %L)::text', pg_temp.c('T'), pg_temp.c('stationA'), pg_temp.c('chargerA'), 'new-password-123')), 'ERR 22023%');
select pg_temp.chk('owner rotates the verifier', pg_temp.try_as('authenticated', pg_temp.c('OA'), format('select public.cf_owner_rotate_password(%L, %L, %L, %L)::text', pg_temp.c('T'), pg_temp.c('stationA'), pg_temp.c('chargerA'), pg_temp.c('V2'))), '%' || pg_temp.c('identA') || '%');
select pg_temp.chk('old verifier replaced', (select password_hash from public.charger_credentials where ocpp_identity = pg_temp.c('identA')), pg_temp.c('V2'));
select pg_temp.chk('charger card hides the verifier', pg_temp.try_as('authenticated', pg_temp.c('OA'), format($q$select (public.cf_owner_charger(%L, %L, %L)::text like '%%hmac%%')::text$q$, pg_temp.c('T'), pg_temp.c('stationA'), pg_temp.c('chargerA'))), 'false');
select pg_temp.chk('owner cannot commission', pg_temp.try_as('authenticated', pg_temp.c('OA'), format('select public.cf_admin_commission(%L, %L, %L)::text', pg_temp.c('T'), pg_temp.c('stationA'), pg_temp.c('chargerA'))), 'ERR 42501%');
select pg_temp.chk('commission needs a booted connection', pg_temp.try_as('authenticated', pg_temp.c('AD'), format('select public.cf_admin_commission(%L, %L, %L)::text', pg_temp.c('T'), pg_temp.c('stationA'), pg_temp.c('chargerA'))), 'ERR 55000%BootNotification%');
update public.chargers set connected = true, vendor = 'Acme' where id = pg_temp.c('chargerA');
select pg_temp.chk('admin commissions a connected charger', pg_temp.try_as('authenticated', pg_temp.c('AD'), format('select public.cf_admin_commission(%L, %L, %L)::text', pg_temp.c('T'), pg_temp.c('stationA'), pg_temp.c('chargerA'))), '%"commissioned": true%');

-- Owner reads ------------------------------------------------------------------------
insert into public.payment_transactions (id, user_id, provider, state, hold_amount, captured_amount, idempotency_key, is_demo, provider_ref)
values ('99999999-0000-0000-0000-000000000001', pg_temp.c('D')::uuid, 'gcash', 'created', 500, null, 'owner-test-1', false, 'PROVIDER-SECRET-REF');
update public.payment_transactions set state = 'authorized' where id = '99999999-0000-0000-0000-000000000001';
update public.payment_transactions set state = 'captured', captured_amount = 245 where id = '99999999-0000-0000-0000-000000000001';
insert into public.charging_sessions (user_id, station_id, connector_id, charger_identity, state, limit_php, price_per_kwh, payment_transaction_id, id_tag, energy_wh, cost_php)
values (pg_temp.c('D')::uuid, pg_temp.c('stationA'), pg_temp.c('connA'), pg_temp.c('identA'), 'completed', 500, 24.5, '99999999-0000-0000-0000-000000000001', 'AXSECRETTAG01', 10000, 245);
select pg_temp.chk('owner sees sessions at own stations', pg_temp.try_as('authenticated', pg_temp.c('OA'), format('select jsonb_array_length(public.cf_owner_sessions(%L))::text', pg_temp.c('T'))), '1');
select pg_temp.chk('no driver identity, id tag or provider ref', pg_temp.try_as('authenticated', pg_temp.c('OA'), format($q$select (public.cf_owner_sessions(%L)::text ~ 'd0000000|AXSECRETTAG01|PROVIDER-SECRET-REF|user_id|id_tag')::text$q$, pg_temp.c('T'))), 'false');
select pg_temp.chk('owner B sees none of A''s sessions', pg_temp.try_as('authenticated', pg_temp.c('OB'), format('select public.cf_owner_sessions(%L)::text', pg_temp.c('T'))), '[]');
select pg_temp.chk('driver cannot read owner sessions', pg_temp.try_as('authenticated', 'd0000000-0000-0000-0000-00000000000f', format('select public.cf_owner_sessions(%L)::text', pg_temp.c('T'))), 'ERR 28000%');
select pg_temp.chk('owner revenue counts captured real money', pg_temp.try_as('authenticated', pg_temp.c('OA'),
  format($q$select (public.cf_owner_summary(%L, now() - interval '1 day', now() + interval '1 day') -> 'stations' -> 0 ->> 'revenuePhp')$q$, pg_temp.c('T'))), '245.00');
select pg_temp.chk('owner B summary is empty', pg_temp.try_as('authenticated', pg_temp.c('OB'),
  format($q$select (public.cf_owner_summary(%L, now() - interval '1 day', now() + interval '1 day') -> 'stations')::text$q$, pg_temp.c('T'))), '[]');
select pg_temp.chk('summary period is bounded', pg_temp.try_as('authenticated', pg_temp.c('OA'),
  format($q$select public.cf_owner_summary(%L, now() - interval '2 years', now())::text$q$, pg_temp.c('T'))), 'ERR 22023%');

-- Suspension -------------------------------------------------------------------------
select pg_temp.chk('owner cannot suspend', pg_temp.try_as('authenticated', pg_temp.c('OA'), format('select public.cf_station_transition(%L, %L, %L)::text', pg_temp.c('T'), pg_temp.c('stationA'), 'suspended')), 'ERR 55000%');
select pg_temp.chk('admin suspends', pg_temp.try_as('authenticated', pg_temp.c('AD'), format('select public.cf_station_transition(%L, %L, %L)::text', pg_temp.c('T'), pg_temp.c('stationA'), 'suspended')), '%"listing_status": "suspended"%');
select pg_temp.chk('suspension decommissions chargers', (select bool_or(commissioned)::text from public.chargers where station_id = pg_temp.c('stationA')), 'false');
select pg_temp.chk('suspended station QR resolves as not found', pg_temp.try_as('anon', null, format('select public.cf_qr_resolve(%L, %L)::text', pg_temp.c('T'), pg_temp.c('qr3')::jsonb ->> 'token')), '%"ok": false%');
select pg_temp.chk('owner cannot edit while suspended', pg_temp.try_as('authenticated', pg_temp.c('OA'), format($q$select public.cf_owner_station_update(%L, %L, '{"name":"Back again"}')::text$q$, pg_temp.c('T'), pg_temp.c('stationA'))), 'ERR 55000%');

-- Report ---------------------------------------------------------------------------
select case when ok then 'PASS  ' else 'FAIL  ' end || name || case when ok then '' else '  → got: ' || left(got, 300) end from results order by n;
select 'RESULT ' || count(*) filter (where ok) || ' passed, ' || count(*) filter (where not ok) || ' failed' from results;
rollback;

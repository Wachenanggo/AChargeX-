-- 0032: directory of charging stations that AChargeX does not run (AX-GO-003, docs/EVCS_DATABASE_SCHEMA.md).
-- Apart from public.stations on purpose: nothing here has a charger, a price to pay or a live status, and no function
-- here can create or change an AChargeX station. Records come from a source that has given permission, and keep its id.
-- Rollback: drop the cf_*evcs* functions, the ocpp_private.evcs_* functions and the evcs_* tables, and re-run
-- ocpp_private.scrub_profile_extras from 0020. The web app then uses its built-in copy of the open data again.

create table if not exists public.evcs_data_sources (
  id               text primary key check (id ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
  source_name      text not null check (length(source_name) between 2 and 80),
  source_url       text check (source_url ~ '^https://' and length(source_url) <= 500),
  license          text check (length(license) <= 120),
  license_status   text not null default 'unknown' check (license_status in ('unknown','requested','permitted','denied')),
  license_evidence text check (length(license_evidence) <= 500),
  attribution      text check (length(attribution) <= 200),
  feed_url         text check (length(feed_url) <= 500 and feed_url ~ '^https://([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}(/[^[:space:]]*)?$'),
  feed_etag        text,
  last_attempt_at  timestamptz,
  last_sync_at     timestamptz,
  sync_status      text not null default 'never' check (sync_status in ('never','ok','partial','failed')),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  -- "Permitted" always names its proof and the credit line to show.
  check (license_status <> 'permitted' or (length(btrim(license_evidence)) >= 10 and length(btrim(attribution)) >= 3))
);

create table if not exists public.evcs_operators (
  id       uuid primary key default gen_random_uuid(),
  name     text not null check (length(name) between 1 and 200),
  name_key text not null unique
);

create table if not exists public.evcs_stations (
  id                  uuid primary key default gen_random_uuid(),
  source              text not null references public.evcs_data_sources(id),
  external_source_id  text not null check (length(external_source_id) between 1 and 120),
  name                text not null check (length(name) between 1 and 160),
  operator_id         uuid references public.evcs_operators(id),
  address             text,
  city                text,
  province            text,
  region              text,
  latitude            double precision check (latitude > 4.4 and latitude < 21.3),
  longitude           double precision check (longitude > 116.7 and longitude < 126.8),
  charging_points     integer check (charging_points between 1 and 500),
  pricing             text,
  operating_hours     text,
  is_24h              boolean not null default false,
  access              text check (access = 'customers'),
  listing_state       text not null default 'unknown' check (listing_state in ('active','inactive','closed','unknown')),
  source_url          text check (source_url ~* '^https?://'),
  source_updated_at   date,
  verification_status text not null default 'source_listed' check (verification_status in ('source_listed','operator_verified')),
  verified_at         timestamptz,
  hidden              boolean not null default false,
  duplicate_state     text not null default 'none' check (duplicate_state in ('none','suspected','confirmed','dismissed')),
  duplicate_of        uuid references public.evcs_stations(id) on delete set null,
  duplicate_station   text references public.stations(id) on delete set null,
  issues              text[] not null default '{}',
  -- source_data: the newest record from the source. base_data: the record we publish, frozen once an operator has
  -- confirmed it. overrides: corrections an administrator approved; they win over every later import.
  source_data         jsonb not null,
  base_data           jsonb not null,
  overrides           jsonb not null default '{}',
  last_seen_at        timestamptz not null default now(),
  missing_since       timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (source, external_source_id),
  check ((latitude is null) = (longitude is null))
);
create index if not exists evcs_stations_geo_idx on public.evcs_stations(latitude, longitude);

create table if not exists public.evcs_connectors (
  id                  uuid primary key default gen_random_uuid(),
  station_id          uuid not null references public.evcs_stations(id) on delete cascade,
  connector_type      text not null check (connector_type in ('CCS2','Type2','CHAdeMO','GBT','CCS1','Type1','BatterySwap','Other')),
  power_kw            numeric(7,2) check (power_kw > 0 and power_kw <= 1000),
  current_type        text check (current_type in ('AC','DC','SWAP')),
  quantity            integer check (quantity between 1 and 999),
  source_label        text check (length(source_label) <= 60),
  -- A list of stations knows nothing about now. Live status exists only for chargers in public.connectors.
  availability_status text not null default 'unknown' check (availability_status = 'unknown')
);
create index if not exists evcs_connectors_station_idx on public.evcs_connectors(station_id);

create table if not exists public.evcs_import_logs (
  id                uuid primary key default gen_random_uuid(),
  source_id         text not null references public.evcs_data_sources(id),
  origin            text not null check (length(origin) between 1 and 200),
  actor_id          uuid,
  records_processed integer not null default 0,
  records_created   integer not null default 0,
  records_updated   integer not null default 0,
  records_unchanged integer not null default 0,
  records_rejected  integer not null default 0,
  records_missing   integer not null default 0,
  error_summary     jsonb not null default '[]',
  created_at        timestamptz not null default now()
);

-- What a station said before each change.
create table if not exists public.evcs_station_history (
  id         uuid primary key default gen_random_uuid(),
  station_id uuid not null references public.evcs_stations(id) on delete cascade,
  import_id  uuid references public.evcs_import_logs(id) on delete set null,
  actor_id   uuid,
  old_data   jsonb not null,
  changed_at timestamptz not null default now()
);
create index if not exists evcs_history_station_idx on public.evcs_station_history(station_id, changed_at desc);

create table if not exists public.evcs_reports (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null check (kind in ('correction','suggestion')),
  station_id  uuid references public.evcs_stations(id) on delete cascade,
  user_id     uuid references public.profiles(id) on delete set null,
  fields      jsonb not null default '{}',
  message     text check (length(message) <= 500),
  status      text not null default 'pending' check (status in ('pending','approved','rejected')),
  note        text check (length(note) <= 200),
  decided_by  uuid,
  decided_at  timestamptz,
  created_at  timestamptz not null default now(),
  check ((kind = 'correction') = (station_id is not null) or status = 'approved')
);
create index if not exists evcs_reports_user_idx on public.evcs_reports(user_id, created_at desc);

-- The browser reads and writes through the functions below, never the tables.
do $$ declare t text; begin
  foreach t in array array['evcs_data_sources','evcs_operators','evcs_stations','evcs_connectors','evcs_import_logs','evcs_station_history','evcs_reports'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
  end loop;
end $$;

insert into public.evcs_data_sources (id, source_name, source_url, license, license_status, license_evidence, attribution) values
  ('doe-evindustry', 'EV Industry PH (Department of Energy)', 'https://evindustry.ph/evcs-locations', null, 'unknown', null, null),
  ('osm', 'OpenStreetMap', 'https://www.openstreetmap.org/copyright', 'ODbL 1.0', 'permitted', 'Public licence: https://www.openstreetmap.org/copyright', '© OpenStreetMap contributors'),
  ('overture', 'Overture Maps', 'https://docs.overturemaps.org/attribution/', 'CDLA-Permissive-2.0', 'permitted', 'Public licence: https://docs.overturemaps.org/attribution/', 'Overture Maps Foundation'),
  ('openchargemap', 'Open Charge Map', 'https://creativecommons.org/licenses/by/4.0/', 'CC BY 4.0', 'permitted', 'Public licence, stated on each record: https://creativecommons.org/licenses/by/4.0/', 'Open Charge Map contributors (CC BY 4.0)'),
  ('drivers', 'AChargeX drivers', null, null, 'permitted', 'Suggested in the app, each one approved by an administrator', 'Suggested by AChargeX drivers')
on conflict (id) do nothing;

-- ---------------------------------------------------------------- helpers
create or replace function ocpp_private.evcs_key(p text) returns text language sql immutable set search_path = '' as $$
  select regexp_replace(lower(coalesce(p, '')), '[^a-z0-9ñ]+', '', 'g');
$$;

create or replace function ocpp_private.evcs_metres(a_lat float8, a_lng float8, b_lat float8, b_lng float8) returns float8 language sql immutable set search_path = '' as $$
  select 111320 * sqrt(power(a_lat - b_lat, 2) + power((a_lng - b_lng) * cos(radians(a_lat)), 2));
$$;

-- What is missing or doubtful, worked out from what is stored now.
create or replace function ocpp_private.evcs_flags(s public.evcs_stations) returns text[] language sql stable set search_path = '' as $$
  select array_remove(array[
    case when s.latitude is null and not ('invalid_coordinates' = any (s.issues)) then 'missing_coordinates' end,
    case when s.latitude is null and 'invalid_coordinates' = any (s.issues) then 'invalid_coordinates' end,
    case when s.operator_id is null then 'missing_operator' end,
    case when s.address is null then 'missing_address' end,
    case when k.n = 0 then 'missing_connectors' end,
    case when k.n > 0 and k.powered = 0 then 'missing_power' end,
    case when 'unknown_connector' = any (s.issues) then 'unknown_connector' end,
    case when 'power_mismatch' = any (s.issues) then 'power_mismatch' end,
    case when 'derived_id' = any (s.issues) then 'derived_id' end,
    case when s.pricing is not null and s.verification_status <> 'operator_verified' then 'unverified_pricing' end,
    case when s.listing_state in ('inactive','closed') then 'not_operating' end,
    case when s.missing_since is not null then 'missing_from_source' end,
    case when s.source_data is distinct from s.base_data then 'source_differs' end
  ], null)
  from (select count(*) n, count(c.power_kw) powered from public.evcs_connectors c where c.station_id = s.id) k;
$$;

-- 0 to 100. Confirmed by the operator is the most a listed station can have; each doubt takes points away.
create or replace function ocpp_private.evcs_confidence(p_flags text[], p_verified boolean) returns integer language sql immutable set search_path = '' as $$
  select greatest(0, case when p_verified then 100 else 70 end - coalesce((select sum(case f
    when 'missing_coordinates' then 30 when 'invalid_coordinates' then 30 when 'missing_from_source' then 30 when 'not_operating' then 30
    when 'source_differs' then 20 when 'missing_connectors' then 15 when 'power_mismatch' then 10 when 'missing_operator' then 10
    when 'missing_address' then 5 when 'missing_power' then 5 when 'unknown_connector' then 5 when 'derived_id' then 5 else 0 end) from unnest(p_flags) f), 0))::integer;
$$;

create or replace function ocpp_private.evcs_visible(s public.evcs_stations) returns boolean language sql stable set search_path = '' as $$
  select not s.hidden and s.latitude is not null and s.missing_since is null and s.duplicate_state <> 'confirmed' and s.listing_state not in ('inactive','closed')
     and exists (select 1 from public.evcs_data_sources d where d.id = s.source and d.license_status = 'permitted');
$$;

create or replace function ocpp_private.evcs_json(s public.evcs_stations) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object('id', s.id, 'source', s.source, 'externalId', s.external_source_id, 'name', s.name,
    'operator', (select o.name from public.evcs_operators o where o.id = s.operator_id), 'address', s.address, 'city', s.city, 'province', s.province,
    'region', s.region, 'lat', s.latitude, 'lng', s.longitude, 'chargingPoints', s.charging_points, 'pricing', s.pricing,
    'operatingHours', s.operating_hours, 'is24h', case when s.is_24h then true end, 'access', s.access, 'state', s.listing_state,
    'sourceUrl', s.source_url, 'sourceUpdatedAt', s.source_updated_at, 'verification', s.verification_status, 'verifiedAt', s.verified_at,
    'confidence', ocpp_private.evcs_confidence(ocpp_private.evcs_flags(s), s.verification_status = 'operator_verified'),
    'connectors', coalesce((select jsonb_agg(jsonb_build_object('type', c.connector_type, 'current', c.current_type, 'powerKw', c.power_kw,
      'quantity', c.quantity, 'raw', c.source_label) order by c.connector_type, c.power_kw, c.id) from public.evcs_connectors c where c.station_id = s.id), '[]'::jsonb)));
$$;

-- Writes base_data plus the approved corrections into the columns, and keeps the old record.
create or replace function ocpp_private.evcs_apply(p_id uuid, p_old jsonb, p_import uuid) returns void language plpgsql volatile security definer set search_path = '' as $$
declare s public.evcs_stations%rowtype; d jsonb; v_op uuid; v_key text;
begin
  select * into s from public.evcs_stations where id = p_id;
  d := s.base_data || s.overrides;
  v_key := ocpp_private.evcs_key(d ->> 'operator');
  if v_key <> '' then
    insert into public.evcs_operators (name, name_key) values (left(d ->> 'operator', 200), v_key) on conflict (name_key) do nothing;
    select o.id into v_op from public.evcs_operators o where o.name_key = v_key;
  end if;
  update public.evcs_stations set name = d ->> 'name', operator_id = v_op, address = d ->> 'address', city = d ->> 'city', province = d ->> 'province',
    region = d ->> 'region', latitude = (d ->> 'lat')::float8, longitude = (d ->> 'lng')::float8, charging_points = (d ->> 'chargingPoints')::integer,
    pricing = d ->> 'pricing', operating_hours = d ->> 'operatingHours', is_24h = coalesce((d ->> 'is24h')::boolean, false), access = d ->> 'access',
    listing_state = coalesce(d ->> 'state', 'unknown'), source_url = d ->> 'sourceUrl', source_updated_at = (d ->> 'sourceUpdatedAt')::date,
    issues = array(select jsonb_array_elements_text(coalesce(d -> 'issues', '[]'))), updated_at = now()
   where id = p_id;
  if p_old is null or p_old -> 'connectors' is distinct from d -> 'connectors' then
    delete from public.evcs_connectors where station_id = p_id;
    insert into public.evcs_connectors (station_id, connector_type, power_kw, current_type, quantity, source_label)
    select p_id, c ->> 'type', (c ->> 'powerKw')::numeric, c ->> 'current', (c ->> 'quantity')::integer, c ->> 'raw' from jsonb_array_elements(coalesce(d -> 'connectors', '[]')) c;
  end if;
  if p_old is not null then
    insert into public.evcs_station_history (station_id, import_id, actor_id, old_data) values (p_id, p_import, auth.uid(), p_old);
  end if;
end $$;

-- Another record that looks like the same place: within 30 m, or within 150 m with the same operator or a matching name,
-- or without coordinates the same name in the same city. A person decides; nothing is joined or hidden by itself.
-- Goes station by station through the indexes on place and name, so the time grows with the list and not with its square.
create index if not exists evcs_stations_key_idx on public.evcs_stations (ocpp_private.evcs_key(name));
create or replace function ocpp_private.evcs_find_duplicates(p_source text) returns integer language plpgsql volatile security definer
set search_path = '' set enable_seqscan = off as $$
declare a record; v_other uuid; v_own text; v_n integer := 0;
begin
  update public.evcs_stations t set duplicate_state = 'none', duplicate_of = null, duplicate_station = null
   where t.source = p_source and t.duplicate_state = 'suspected';
  for a in select s.*, ocpp_private.evcs_key(s.name) as k from public.evcs_stations s where s.source = p_source and s.duplicate_state = 'none' and s.missing_since is null loop
    v_other := null; v_own := null;
    if a.latitude is not null then
      select b.id into v_other from public.evcs_stations b, lateral (select ocpp_private.evcs_key(b.name) k, ocpp_private.evcs_metres(a.latitude, a.longitude, b.latitude, b.longitude) m) x
       where b.latitude between a.latitude - 0.0014 and a.latitude + 0.0014 and b.longitude between a.longitude - 0.0015 and a.longitude + 0.0015
         and b.missing_since is null and b.duplicate_state <> 'confirmed'
         and (b.created_at, b.source, b.external_source_id) < (a.created_at, a.source, a.external_source_id)
         and x.m < case when a.operator_id = b.operator_id or a.k = x.k or strpos(a.k, x.k) > 0 or strpos(x.k, a.k) > 0 then 150 else 30 end
       order by x.m, b.id limit 1;
    end if;
    if v_other is null then
      select b.id into v_other from public.evcs_stations b
       where ocpp_private.evcs_key(b.name) = a.k and lower(b.city) = lower(a.city) and (a.latitude is null or b.latitude is null)
         and b.missing_since is null and b.duplicate_state <> 'confirmed'
         and (b.created_at, b.source, b.external_source_id) < (a.created_at, a.source, a.external_source_id)
       order by b.id limit 1;
    end if;
    if v_other is null and a.latitude is not null then
      select st.id into v_own from public.stations st
       where st.lat between a.latitude - 0.0014 and a.latitude + 0.0014 and st.lng between a.longitude - 0.0015 and a.longitude + 0.0015
         and st.listing_status = 'approved' and not st.is_demo and ocpp_private.evcs_metres(a.latitude, a.longitude, st.lat, st.lng) < 150
       order by ocpp_private.evcs_metres(a.latitude, a.longitude, st.lat, st.lng) limit 1;
    end if;
    if v_other is not null or v_own is not null then
      update public.evcs_stations set duplicate_state = 'suspected', duplicate_of = v_other, duplicate_station = v_own where id = a.id;
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end $$;

-- The fields a person may propose or change. Anything else is refused, not ignored.
create or replace function ocpp_private.evcs_fields(p jsonb) returns jsonb language plpgsql immutable set search_path = '' as $$
declare k text; v jsonb; o jsonb := '{}'; t text; n float8;
begin
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'fields must be an object' using errcode = '22023'; end if;
  for k, v in select * from jsonb_each(p) loop
    if k in ('lat','lng') then
      if jsonb_typeof(v) <> 'number' then raise exception '% must be a number', k using errcode = '22023'; end if;
      n := (v #>> '{}')::float8;
      if (k = 'lat' and not (n > 4.4 and n < 21.3)) or (k = 'lng' and not (n > 116.7 and n < 126.8)) then
        raise exception 'the coordinates are outside the Philippines' using errcode = '22023';
      end if;
      o := o || jsonb_build_object(k, round(n::numeric, 6));
    elsif k in ('name','operator','address','city','province') then
      t := btrim(regexp_replace(v #>> '{}', '[[:cntrl:][:space:]]+', ' ', 'g'));
      if jsonb_typeof(v) <> 'string' or length(t) not between 2 and 160 then raise exception '% must have 2 to 160 characters', k using errcode = '22023'; end if;
      o := o || jsonb_build_object(k, t);
    elsif k = 'state' then
      if v #>> '{}' is null or v #>> '{}' not in ('active','inactive','closed') then raise exception 'unknown state' using errcode = '22023'; end if;
      o := o || jsonb_build_object(k, v);
    else
      raise exception 'this field cannot be changed: %', left(k, 40) using errcode = '22023';
    end if;
  end loop;
  if (o ? 'lat') <> (o ? 'lng') then raise exception 'latitude and longitude go together' using errcode = '22023'; end if;
  return o;
end $$;

do $$ declare f text; begin
  foreach f in array array['evcs_key(text)','evcs_metres(float8,float8,float8,float8)','evcs_flags(public.evcs_stations)','evcs_confidence(text[],boolean)',
    'evcs_visible(public.evcs_stations)','evcs_json(public.evcs_stations)','evcs_apply(uuid,jsonb,uuid)','evcs_find_duplicates(text)','evcs_fields(jsonb)'] loop
    execute format('revoke all on function ocpp_private.%s from public, anon, authenticated', f);
  end loop;
end $$;

-- ---------------------------------------------------------------- Go
-- Public, like the approved stations. Pages by id. Unconfirmed prices are left out.
create or replace function public.cf_evcs_stations(p_after uuid default null, p_limit integer default 500)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_limit integer := greatest(1, least(coalesce(p_limit, 500), 500)); v_rows jsonb; v_n integer; v_last uuid;
begin
  select coalesce(jsonb_agg(case when x.verification_status = 'operator_verified' then ocpp_private.evcs_json(x) else ocpp_private.evcs_json(x) - 'pricing' end order by x.id), '[]'::jsonb),
         count(*), (array_agg(x.id order by x.id desc))[1]
    into v_rows, v_n, v_last
    from (select s.* from public.evcs_stations s where (p_after is null or s.id > p_after) and ocpp_private.evcs_visible(s) order by s.id limit v_limit) x;
  return jsonb_strip_nulls(jsonb_build_object(
    'sources', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'name', d.source_name, 'license', d.license, 'attribution', d.attribution, 'url', d.source_url,
                  'imported', d.last_sync_at is not null) order by d.id), '[]'::jsonb) from public.evcs_data_sources d where d.license_status = 'permitted' or d.last_sync_at is not null),
    'stations', v_rows, 'next', case when v_n = v_limit then v_last end));
end $$;
revoke all on function public.cf_evcs_stations(uuid, integer) from public;
grant execute on function public.cf_evcs_stations(uuid, integer) to anon, authenticated, service_role;

create or replace function public.cf_evcs_report(p_token text, p_kind text, p_station uuid, p_fields jsonb, p_message text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_caller(p_token); v_fields jsonb := ocpp_private.evcs_fields(coalesce(p_fields, '{}')); v_msg text := nullif(btrim(p_message), ''); v_id uuid;
begin
  if length(v_msg) > 500 then raise exception 'the message is too long' using errcode = '22023'; end if;
  if p_kind = 'correction' then
    if not exists (select 1 from public.evcs_stations s where s.id = p_station and ocpp_private.evcs_visible(s)) then raise exception 'station not found' using errcode = 'P0002'; end if;
    if v_fields = '{}' and v_msg is null then raise exception 'say what is wrong' using errcode = '22023'; end if;
  elsif p_kind = 'suggestion' then
    if p_station is not null or not v_fields ? 'name' or not v_fields ? 'lat' then raise exception 'a new station needs a name and a place on the map' using errcode = '22023'; end if;
  else
    raise exception 'unknown report' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('evcs_report:' || auth.uid(), 0));
  if (select count(*) from public.evcs_reports r where r.user_id = auth.uid() and r.created_at > now() - interval '1 day') >= 10 then
    raise exception 'You sent 10 reports today. Try again tomorrow.' using errcode = '54000';
  end if;
  insert into public.evcs_reports (kind, station_id, user_id, fields, message) values (p_kind, p_station, auth.uid(), v_fields, v_msg) returning id into v_id;
  return jsonb_build_object('id', v_id, 'status', 'pending');
end $$;

-- ---------------------------------------------------------------- Control: read (operator and administrator)
create or replace function public.cf_control_evcs(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, false);
begin
  return jsonb_build_object(
    'sources', (select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id', d.id, 'name', d.source_name, 'url', d.source_url, 'license', d.license, 'licenseStatus', d.license_status,
        'licenseEvidence', d.license_evidence, 'attribution', d.attribution, 'feedUrl', d.feed_url, 'lastSyncAt', d.last_sync_at, 'syncStatus', d.sync_status,
        'stations', (select count(*) from public.evcs_stations s where s.source = d.id))) order by d.source_name) from public.evcs_data_sources d),
    'counts', (select jsonb_build_object('total', count(*), 'published', count(*) filter (where ocpp_private.evcs_visible(s)), 'withCoordinates', count(s.latitude),
        'verified', count(*) filter (where s.verification_status = 'operator_verified'), 'duplicates', count(*) filter (where s.duplicate_state = 'suspected'),
        'pendingReports', (select count(*) from public.evcs_reports r where r.status = 'pending')) from public.evcs_stations s),
    'flags', (select coalesce(jsonb_object_agg(x.f, x.n), '{}') from (select f, count(*) n from public.evcs_stations s, unnest(ocpp_private.evcs_flags(s)) f group by f) x),
    'logs', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'at', l.created_at, 'source', l.source_id, 'origin', l.origin, 'processed', l.records_processed, 'created', l.records_created,
        'updated', l.records_updated, 'unchanged', l.records_unchanged, 'rejected', l.records_rejected, 'missing', l.records_missing, 'errors', l.error_summary) order by l.created_at desc), '[]')
        from (select * from public.evcs_import_logs order by created_at desc limit 50) l),
    -- No name or email of the driver: the decision does not need it.
    'reports', (select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id', r.id, 'at', r.created_at, 'kind', r.kind, 'stationId', r.station_id,
        'stationName', (select s.name from public.evcs_stations s where s.id = r.station_id), 'message', r.message, 'fields', r.fields, 'status', r.status, 'note', r.note)) order by r.created_at desc), '[]')
        from (select * from public.evcs_reports order by status = 'pending' desc, created_at desc limit 100) r));
end $$;

create or replace function public.cf_control_evcs_stations(p_token text, p_q text default null, p_source text default null, p_flag text default null, p_offset integer default 0, p_limit integer default 50)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, false); v_q text := nullif(lower(btrim(p_q)), '');
begin
  return (with hit as materialized (
    select s.id, s.name from public.evcs_stations s left join public.evcs_operators o on o.id = s.operator_id
     where (p_source is null or s.source = p_source)
       and (v_q is null or strpos(lower(concat_ws(' ', s.name, o.name, s.address, s.city, s.province, s.external_source_id)), v_q) > 0)
       and (p_flag is null or case p_flag when 'duplicate' then s.duplicate_state = 'suspected' when 'hidden' then s.hidden
              when 'verified' then s.verification_status = 'operator_verified' else p_flag = any (ocpp_private.evcs_flags(s)) end)
  ), page as (select id, name from hit order by name, id offset greatest(0, coalesce(p_offset, 0)) limit greatest(1, least(coalesce(p_limit, 50), 500)))
  select jsonb_build_object('total', (select count(*) from hit), 'rows', coalesce((select jsonb_agg(ocpp_private.evcs_json(s) || jsonb_strip_nulls(jsonb_build_object(
      'hidden', s.hidden, 'flags', to_jsonb(ocpp_private.evcs_flags(s)), 'duplicateState', s.duplicate_state, 'updatedAt', s.updated_at,
      'duplicateOf', coalesce((select jsonb_build_object('id', d.id, 'name', d.name, 'onAchargex', false) from public.evcs_stations d where d.id = s.duplicate_of),
                              (select jsonb_build_object('id', a.id, 'name', a.name, 'onAchargex', true) from public.stations a where a.id = s.duplicate_station)))) order by p.name, p.id)
      from page p join public.evcs_stations s on s.id = p.id), '[]'::jsonb)));
end $$;

-- ---------------------------------------------------------------- Control: change (administrator)
-- p_records: EvcsRecord[] from packages/shared/src/evcs.ts. p_full: the file is the whole list, so stations that are not
-- in it are marked missing (never deleted). p_dry: do everything, report, and undo it.
create or replace function public.cf_admin_evcs_import(p_token text, p_source text, p_records jsonb, p_rejected jsonb, p_processed integer, p_origin text, p_full boolean, p_dry boolean, p_etag text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, true); src public.evcs_data_sources%rowtype; r jsonb; s public.evcs_stations%rowtype; v_log uuid; v_id uuid; v_ext text; v_old jsonb;
  v_created integer := 0; v_updated integer := 0; v_same integer := 0; v_missing integer := 0; v_dup integer := 0; v_geo integer := 0; v_known integer; v_err jsonb := coalesce(p_rejected, '[]'); v_bad integer; v_out jsonb;
begin
  select * into src from public.evcs_data_sources where id = p_source for update;
  if not found or p_source = 'drivers' then raise exception 'unknown source' using errcode = 'P0002'; end if;
  if src.license_status <> 'permitted' then raise exception 'Record the permission of this source first. Nothing was imported.' using errcode = '55000'; end if;
  if jsonb_typeof(p_records) is distinct from 'array' or jsonb_array_length(p_records) not between 1 and 5000 or jsonb_typeof(v_err) <> 'array' then
    raise exception 'the file has no usable station' using errcode = '22023';
  end if;
  v_bad := jsonb_array_length(v_err);
  select count(*) into v_known from public.evcs_stations x where x.source = p_source and x.missing_since is null;
  if p_full and jsonb_array_length(p_records) < v_known / 2.0 then
    raise exception 'This list has % stations and we have %. It looks incomplete, so nothing was imported.', jsonb_array_length(p_records), v_known using errcode = '55000';
  end if;
  begin
    insert into public.evcs_import_logs (source_id, origin, actor_id) values (p_source, left(coalesce(nullif(btrim(p_origin), ''), 'file'), 200), auth.uid()) returning id into v_log;
    for r in select * from jsonb_array_elements(p_records) loop
      v_ext := r ->> 'externalId';
      begin
        r := r - 'externalId';
        select * into s from public.evcs_stations x where x.source = p_source and x.external_source_id = v_ext;
        if not found then
          insert into public.evcs_stations (source, external_source_id, name, source_data, base_data) values (p_source, v_ext, r ->> 'name', r, r) returning id into v_id;
          perform ocpp_private.evcs_apply(v_id, null, v_log);
          v_created := v_created + 1;
        elsif s.source_data = r and s.missing_since is null then
          update public.evcs_stations set last_seen_at = now() where id = s.id;
          v_same := v_same + 1;
        else
          v_old := s.base_data || s.overrides;
          update public.evcs_stations set source_data = r, base_data = case when verification_status = 'operator_verified' then base_data else r end, last_seen_at = now(), missing_since = null where id = s.id;
          -- A record its operator confirmed keeps its details; the difference is flagged for a person.
          if s.verification_status <> 'operator_verified' then perform ocpp_private.evcs_apply(s.id, v_old, v_log); end if;
          v_updated := v_updated + 1;
        end if;
        if r ? 'lat' then v_geo := v_geo + 1; end if;
      exception when check_violation or not_null_violation or invalid_text_representation or numeric_value_out_of_range or datetime_field_overflow or invalid_datetime_format then
        v_bad := v_bad + 1;
        v_err := v_err || jsonb_build_array(jsonb_build_object('id', left(v_ext, 120), 'reason', 'refused by the database rules'));
      end;
    end loop;
    if p_full then
      update public.evcs_stations x set missing_since = now() where x.source = p_source and x.missing_since is null
         and not exists (select 1 from jsonb_array_elements(p_records) e where e ->> 'externalId' = x.external_source_id);
      get diagnostics v_missing = row_count;
    end if;
    v_dup := ocpp_private.evcs_find_duplicates(p_source);
    v_err := coalesce((select jsonb_agg(e) from (select e from jsonb_array_elements(v_err) e limit 50) q), '[]');
    update public.evcs_import_logs set records_processed = greatest(coalesce(p_processed, 0), jsonb_array_length(p_records)), records_created = v_created, records_updated = v_updated,
      records_unchanged = v_same, records_rejected = v_bad, records_missing = v_missing, error_summary = v_err where id = v_log;
    update public.evcs_data_sources set last_sync_at = now(), sync_status = case when v_bad > 0 then 'partial' else 'ok' end, feed_etag = p_etag, updated_at = now() where id = p_source;
    perform ocpp_private.audit('evcs.import', p_source, format('%s new, %s changed, %s refused, %s missing', v_created, v_updated, v_bad, v_missing));
    if p_dry then raise exception 'dry run' using errcode = 'AXDRY'; end if;
  exception when sqlstate 'AXDRY' then null;
  end;
  v_out := jsonb_build_object('dryRun', coalesce(p_dry, false), 'processed', greatest(coalesce(p_processed, 0), jsonb_array_length(p_records)), 'created', v_created, 'updated', v_updated, 'unchanged', v_same,
    'rejected', v_bad, 'missing', v_missing, 'suspected', v_dup, 'withCoordinates', v_geo, 'errors', v_err);
  return v_out;
end $$;

create or replace function public.cf_admin_evcs_source_set(p_token text, p_source text, p_name text, p_url text, p_license text, p_status text, p_evidence text, p_attribution text, p_feed_url text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, true); v_was text;
begin
  if p_source = 'drivers' then raise exception 'this source cannot be changed' using errcode = '55000'; end if;
  if p_status = 'permitted' and (length(btrim(coalesce(p_evidence, ''))) < 10 or length(btrim(coalesce(p_attribution, ''))) < 3) then
    raise exception 'To mark a source as permitted, enter the proof of permission and the credit line.' using errcode = '22023';
  end if;
  select license_status into v_was from public.evcs_data_sources where id = p_source for update;
  insert into public.evcs_data_sources as d (id, source_name, source_url, license, license_status, license_evidence, attribution, feed_url)
  values (p_source, btrim(p_name), nullif(btrim(p_url), ''), nullif(btrim(p_license), ''), p_status, nullif(btrim(p_evidence), ''), nullif(btrim(p_attribution), ''), nullif(btrim(p_feed_url), ''))
  on conflict (id) do update set source_name = excluded.source_name, source_url = excluded.source_url, license = excluded.license, license_status = excluded.license_status,
    license_evidence = excluded.license_evidence, attribution = excluded.attribution, feed_url = excluded.feed_url,
    feed_etag = case when d.feed_url is distinct from excluded.feed_url then null else d.feed_etag end, updated_at = now();
  perform ocpp_private.audit('evcs.source', p_source, format('%s to %s: %s', coalesce(v_was, 'new'), p_status, coalesce(btrim(p_evidence), 'no proof')));
  return jsonb_build_object('id', p_source, 'licenseStatus', p_status);
exception when check_violation or not_null_violation then
  raise exception 'Check the source: the name, the https:// addresses and the permission.' using errcode = '22023';
end $$;

-- A sync starts here, so that permission is checked before anything is fetched and a source is asked at most every 15 minutes.
create or replace function public.cf_admin_evcs_sync_begin(p_token text, p_source text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, true); d public.evcs_data_sources%rowtype;
begin
  select * into d from public.evcs_data_sources where id = p_source for update;
  if not found then raise exception 'unknown source' using errcode = 'P0002'; end if;
  if d.license_status <> 'permitted' then raise exception 'Record the permission of this source first.' using errcode = '55000'; end if;
  if d.feed_url is null then raise exception 'This source has no feed address. Import a file instead.' using errcode = '55000'; end if;
  if d.last_attempt_at > now() - interval '15 minutes' then raise exception 'This source was asked less than 15 minutes ago.' using errcode = '54000'; end if;
  update public.evcs_data_sources set last_attempt_at = now() where id = p_source;
  return jsonb_strip_nulls(jsonb_build_object('feedUrl', d.feed_url, 'etag', d.feed_etag));
end $$;

-- Ends a sync that imported nothing: the source had no change (p_error null) or it failed.
create or replace function public.cf_admin_evcs_sync_end(p_token text, p_source text, p_error text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, true);
begin
  update public.evcs_data_sources set sync_status = case when p_error is null then 'ok' else 'failed' end, last_sync_at = case when p_error is null then now() else last_sync_at end where id = p_source;
  if not found then raise exception 'unknown source' using errcode = 'P0002'; end if;
  insert into public.evcs_import_logs (source_id, origin, actor_id, error_summary)
  values (p_source, 'sync', auth.uid(), case when p_error is null then '[]' else jsonb_build_array(jsonb_build_object('reason', left(p_error, 300))) end);
  return jsonb_build_object('unchanged', p_error is null);
end $$;

create or replace function public.cf_admin_evcs_station_set(p_token text, p_station uuid, p_action text, p_fields jsonb, p_note text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, true); s public.evcs_stations%rowtype; v_note text := btrim(coalesce(p_note, '')); v_old jsonb;
begin
  select * into s from public.evcs_stations where id = p_station for update;
  if not found then raise exception 'station not found' using errcode = 'P0002'; end if;
  v_old := s.base_data || s.overrides;
  if p_action = 'edit' then
    if length(v_note) < 3 or coalesce(p_fields, '{}') = '{}' then raise exception 'Enter what changes and where you know it from.' using errcode = '22023'; end if;
    update public.evcs_stations set overrides = overrides || ocpp_private.evcs_fields(p_fields) where id = s.id;
    perform ocpp_private.evcs_apply(s.id, v_old, null);
  elsif p_action = 'verify' then
    if length(v_note) < 10 then raise exception 'Say who at the operator confirmed this station, and when.' using errcode = '22023'; end if;
    update public.evcs_stations set verification_status = 'operator_verified', verified_at = now(), updated_at = now() where id = s.id;
  elsif p_action = 'unverify' then
    update public.evcs_stations set verification_status = 'source_listed', verified_at = null, base_data = source_data where id = s.id;
    perform ocpp_private.evcs_apply(s.id, v_old, null);
  elsif p_action in ('hide','show') then
    update public.evcs_stations set hidden = p_action = 'hide', updated_at = now() where id = s.id;
  elsif p_action in ('duplicate','not_duplicate') then
    if s.duplicate_of is null and s.duplicate_station is null then raise exception 'there is no possible duplicate to decide on' using errcode = '55000'; end if;
    update public.evcs_stations set duplicate_state = case when p_action = 'duplicate' then 'confirmed' else 'dismissed' end, updated_at = now() where id = s.id;
  else
    raise exception 'unknown action' using errcode = '22023';
  end if;
  perform ocpp_private.audit('evcs.station_' || p_action, s.id::text, nullif(v_note, ''));
  select * into s from public.evcs_stations where id = p_station;
  return ocpp_private.evcs_json(s);
end $$;

create or replace function public.cf_admin_evcs_report_decide(p_token text, p_report uuid, p_approve boolean, p_note text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, true); r public.evcs_reports%rowtype; s public.evcs_stations%rowtype; v_id uuid; v_doc jsonb; v_note text := nullif(btrim(p_note), '');
begin
  select * into r from public.evcs_reports where id = p_report for update;
  if not found then raise exception 'report not found' using errcode = 'P0002'; end if;
  if r.status <> 'pending' then raise exception 'this report was already decided' using errcode = '55000'; end if;
  if p_approve is null or length(v_note) > 200 then raise exception 'choose approve or reject, with a note of up to 200 characters' using errcode = '22023'; end if;
  if p_approve and r.kind = 'correction' then
    if r.fields = '{}' then raise exception 'This report has only a message. Edit the station, then reject or close the report.' using errcode = '55000'; end if;
    select * into s from public.evcs_stations where id = r.station_id for update;
    update public.evcs_stations set overrides = overrides || r.fields where id = s.id;
    perform ocpp_private.evcs_apply(s.id, s.base_data || s.overrides, null);
    v_id := s.id;
  elsif p_approve then
    v_doc := jsonb_build_object('connectors', '[]'::jsonb, 'issues', '[]'::jsonb, 'state', 'unknown') || r.fields;
    insert into public.evcs_stations (source, external_source_id, name, source_data, base_data) values ('drivers', r.id::text, v_doc ->> 'name', v_doc, v_doc) returning id into v_id;
    perform ocpp_private.evcs_apply(v_id, null, null);
    perform ocpp_private.evcs_find_duplicates('drivers');
  end if;
  update public.evcs_reports set status = case when p_approve then 'approved' else 'rejected' end, note = v_note, decided_by = auth.uid(), decided_at = now(), station_id = coalesce(station_id, v_id) where id = r.id;
  perform ocpp_private.audit('evcs.report_' || case when p_approve then 'approved' else 'rejected' end, r.id::text, v_note);
  return jsonb_build_object('id', r.id, 'status', case when p_approve then 'approved' else 'rejected' end);
end $$;

do $$ declare f text; begin
  foreach f in array array['cf_evcs_report(text,text,uuid,jsonb,text)','cf_control_evcs(text)','cf_control_evcs_stations(text,text,text,text,integer,integer)',
    'cf_admin_evcs_import(text,text,jsonb,jsonb,integer,text,boolean,boolean,text)','cf_admin_evcs_source_set(text,text,text,text,text,text,text,text,text)','cf_admin_evcs_sync_begin(text,text)',
    'cf_admin_evcs_sync_end(text,text,text)','cf_admin_evcs_station_set(text,uuid,text,jsonb,text)','cf_admin_evcs_report_decide(text,uuid,boolean,text)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $$;

-- Deleting an account also cuts the link between a person and what they reported (0018, 0020).
create or replace function ocpp_private.scrub_profile_extras(p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.profiles set mobile = null where id = p_user;
  update public.evcs_reports set user_id = null, message = null where user_id = p_user;
end $$;
revoke all on function ocpp_private.scrub_profile_extras(uuid) from public, anon, authenticated;

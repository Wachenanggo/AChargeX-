-- 0011: the driver's garage on the Cloudflare backend (Worker routes /api/vehicles).
-- SECURITY INVOKER: every statement runs as the calling driver, so the existing RLS policy
-- vehicles_all (user_id = auth.uid()) is the only access rule. These functions add what a
-- single PostgREST table call cannot do atomically: the 10-vehicle limit, one selected
-- vehicle per driver, and re-selecting after a delete. Rules match the Node service.

create or replace function public.cf_vehicle_json(v public.vehicles)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object('id', v.id, 'userId', v.user_id, 'make', v.make, 'model', v.model,
    'nickname', v.nickname, 'batteryKwh', v.battery_kwh, 'connectors', to_jsonb(v.connectors), 'bodyType', v.body_type,
    'plate', v.plate, 'isSelected', v.is_selected));
$$;

create or replace function public.cf_vehicles()
returns jsonb language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(public.cf_vehicle_json(v) order by v.created_at, v.id), '[]'::jsonb)
    from public.vehicles v where v.user_id = auth.uid();
$$;

create or replace function public.cf_vehicle_connectors(p jsonb)
returns text[] language sql immutable set search_path = '' as $$
  select coalesce(array_agg(distinct c order by c), '{}') from jsonb_array_elements_text(
    case when jsonb_typeof(p) = 'array' then p else '[]'::jsonb end) c
  where c in ('CCS2','Type2','CHAdeMO','GBT','CCS1','Type1');
$$;

create or replace function public.cf_vehicle_add(p_vehicle jsonb)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  v_uid  uuid := auth.uid();
  v_make text := btrim(coalesce(p_vehicle ->> 'make', ''));
  v_model text := btrim(coalesce(p_vehicle ->> 'model', ''));
  v_conn text[] := public.cf_vehicle_connectors(p_vehicle -> 'connectors');
  v_bat  numeric;
  v_n    integer;
  v public.vehicles%rowtype;
begin
  if v_uid is null then raise exception 'sign in to continue' using errcode = '28000'; end if;
  if length(v_make) not between 1 and 40 then raise exception 'make must be 1-40 characters' using errcode = '22023'; end if;
  if length(v_model) not between 1 and 60 then raise exception 'model must be 1-60 characters' using errcode = '22023'; end if;
  if cardinality(v_conn) = 0 then raise exception 'Select at least one connector type' using errcode = '22023'; end if;
  if nullif(p_vehicle ->> 'batteryKwh', '') is not null then
    begin
      v_bat := (p_vehicle ->> 'batteryKwh')::numeric;
    exception when others then
      raise exception 'batteryKwh must be a number' using errcode = '22023';
    end;
    if v_bat is null or v_bat < 1 or v_bat > 250 then raise exception 'batteryKwh must be between 1 and 250' using errcode = '22023'; end if;
  end if;
  -- One add at a time per driver, so the limit and the first-vehicle selection cannot race.
  perform pg_advisory_xact_lock(hashtextextended('cf_vehicle:' || v_uid::text, 0));
  select count(*) into v_n from public.vehicles where user_id = v_uid;
  if v_n >= 10 then raise exception 'Vehicle limit reached' using errcode = '55000'; end if;
  insert into public.vehicles (user_id, make, model, nickname, battery_kwh, connectors, body_type, plate, is_selected, created_at)
  values (v_uid, v_make, v_model, nullif(left(btrim(coalesce(p_vehicle ->> 'nickname', '')), 40), ''), round(v_bat, 1), v_conn,
    case when p_vehicle ->> 'bodyType' in ('sedan','suv','hatch','trike','van') then p_vehicle ->> 'bodyType' else 'sedan' end,
    nullif(left(btrim(coalesce(p_vehicle ->> 'plate', '')), 12), ''), v_n = 0, clock_timestamp())
  returning * into v;
  return public.cf_vehicle_json(v);
end $$;

create or replace function public.cf_vehicle_update(p_vehicle_id uuid, p_patch jsonb)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare v_uid uuid := auth.uid(); v public.vehicles%rowtype; v_conn text[]; v_bat numeric;
begin
  if v_uid is null then raise exception 'sign in to continue' using errcode = '28000'; end if;
  perform pg_advisory_xact_lock(hashtextextended('cf_vehicle:' || v_uid::text, 0));
  select * into v from public.vehicles where id = p_vehicle_id and user_id = v_uid for update;
  if not found then raise exception 'Vehicle not found' using errcode = 'P0002'; end if;
  if p_patch ? 'batteryKwh' then
    begin
      v_bat := (p_patch ->> 'batteryKwh')::numeric;
    exception when others then
      raise exception 'batteryKwh must be a number' using errcode = '22023';
    end;
    if v_bat is null or v_bat < 1 or v_bat > 250 then raise exception 'batteryKwh must be between 1 and 250' using errcode = '22023'; end if;
    v.battery_kwh := round(v_bat, 1);
  end if;
  if jsonb_typeof(p_patch -> 'nickname') = 'string' then v.nickname := nullif(left(btrim(p_patch ->> 'nickname'), 40), ''); end if;
  if jsonb_typeof(p_patch -> 'plate') = 'string' then v.plate := nullif(left(btrim(p_patch ->> 'plate'), 12), ''); end if;
  if jsonb_typeof(p_patch -> 'connectors') = 'array' then
    v_conn := public.cf_vehicle_connectors(p_patch -> 'connectors');
    if cardinality(v_conn) > 0 then v.connectors := v_conn; end if;
  end if;
  if (p_patch -> 'isSelected') = 'true'::jsonb then
    update public.vehicles set is_selected = (id = v.id) where user_id = v_uid;
    v.is_selected := true;
  end if;
  update public.vehicles set nickname = v.nickname, plate = v.plate, battery_kwh = v.battery_kwh, connectors = v.connectors
   where id = v.id returning * into v;
  return public.cf_vehicle_json(v);
end $$;

create or replace function public.cf_vehicle_delete(p_vehicle_id uuid)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare v_uid uuid := auth.uid(); v public.vehicles%rowtype;
begin
  if v_uid is null then raise exception 'sign in to continue' using errcode = '28000'; end if;
  perform pg_advisory_xact_lock(hashtextextended('cf_vehicle:' || v_uid::text, 0));
  delete from public.vehicles where id = p_vehicle_id and user_id = v_uid returning * into v;
  if not found then raise exception 'Vehicle not found' using errcode = 'P0002'; end if;
  if v.is_selected then
    update public.vehicles set is_selected = true
     where id = (select id from public.vehicles where user_id = v_uid order by created_at, id limit 1);
  end if;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.cf_vehicles(), public.cf_vehicle_json(public.vehicles), public.cf_vehicle_connectors(jsonb),
  public.cf_vehicle_add(jsonb), public.cf_vehicle_update(uuid, jsonb), public.cf_vehicle_delete(uuid) from public, anon;
grant execute on function public.cf_vehicles(), public.cf_vehicle_json(public.vehicles), public.cf_vehicle_connectors(jsonb),
  public.cf_vehicle_add(jsonb), public.cf_vehicle_update(uuid, jsonb), public.cf_vehicle_delete(uuid) to authenticated;

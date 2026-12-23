-- 0031: a driver can change what car a saved vehicle is (AX-GO-004): make, model and body type, and clear the battery size.
-- Before, those fields were ignored without an error. Row access is unchanged: the function still runs as the caller, under
-- the RLS policy vehicles_all. Rollback: re-run cf_vehicle_update from 0011.

-- Copied from 0011; changed: make, model, bodyType, and batteryKwh null.
create or replace function public.cf_vehicle_update(p_vehicle_id uuid, p_patch jsonb)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare v_uid uuid := auth.uid(); v public.vehicles%rowtype; v_conn text[]; v_bat numeric;
begin
  if v_uid is null then raise exception 'sign in to continue' using errcode = '28000'; end if;
  perform pg_advisory_xact_lock(hashtextextended('cf_vehicle:' || v_uid::text, 0));
  select * into v from public.vehicles where id = p_vehicle_id and user_id = v_uid for update;
  if not found then raise exception 'Vehicle not found' using errcode = 'P0002'; end if;
  if p_patch ? 'make' then
    v.make := btrim(coalesce(p_patch ->> 'make', ''));
    if length(v.make) not between 1 and 40 then raise exception 'make must be 1-40 characters' using errcode = '22023'; end if;
  end if;
  if p_patch ? 'model' then
    v.model := btrim(coalesce(p_patch ->> 'model', ''));
    if length(v.model) not between 1 and 60 then raise exception 'model must be 1-60 characters' using errcode = '22023'; end if;
  end if;
  if p_patch ->> 'bodyType' in ('sedan','suv','hatch','trike','van') then v.body_type := p_patch ->> 'bodyType'; end if;
  if jsonb_typeof(p_patch -> 'batteryKwh') = 'null' then
    v.battery_kwh := null;
  elsif p_patch ? 'batteryKwh' then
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
  update public.vehicles set make = v.make, model = v.model, body_type = v.body_type, nickname = v.nickname, plate = v.plate, battery_kwh = v.battery_kwh, connectors = v.connectors
   where id = v.id returning * into v;
  return public.cf_vehicle_json(v);
end $$;

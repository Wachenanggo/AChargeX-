-- 0022_cf_owner_availability.sql: station owners take their own chargers out of service and back.
-- Same durable remote_commands row and dispatch as Control (0021); the owner may only send
-- "availability" for a charger at a station they own. Anyone else reads "not found".
-- Rollback: drop the two functions.

create or replace function public.cf_owner_charger_availability(p_token text, p_command_id uuid, p_station_id text, p_identity text, p_type text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_caller(p_token); st public.stations%rowtype; c public.remote_commands%rowtype; v_params jsonb;
begin
  if p_command_id is null then raise exception 'command id is required' using errcode = '22023'; end if;
  if p_type not in ('Operative','Inoperative') then raise exception 'type must be Operative or Inoperative' using errcode = '22023'; end if;
  st := ocpp_private.managed_station(p_station_id, false);
  if not exists (select 1 from public.chargers ch where ch.ocpp_identity = p_identity and ch.station_id = st.id) then
    raise exception 'charger not found' using errcode = 'P0002';
  end if;
  select * into c from public.remote_commands where id = p_command_id;
  if found then
    if c.requested_by is distinct from auth.uid() then raise exception 'command id already used' using errcode = '55000'; end if;
    return ocpp_private.command_json(c) || jsonb_build_object('created', false);
  end if;
  v_params := jsonb_build_object('connectorId', 0, 'type', p_type);
  insert into public.remote_commands (id, charger_identity, command, params, requested_by, requested_role)
  values (p_command_id, p_identity, 'availability', v_params, auth.uid(), v_role) returning * into c;
  perform ocpp_private.audit('command.availability', p_identity, v_params::text);
  return ocpp_private.command_json(c) || jsonb_build_object('created', true);
end $$;
revoke all on function public.cf_owner_charger_availability(text, uuid, text, text, text) from public, anon;
grant execute on function public.cf_owner_charger_availability(text, uuid, text, text, text) to authenticated;

-- The owner's own availability commands (to poll the charger's answer).
create or replace function public.cf_owner_command(p_token text, p_command_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare c public.remote_commands%rowtype;
begin
  perform ocpp_private.require_caller(p_token);
  select * into c from public.remote_commands x where x.id = p_command_id and x.requested_by = auth.uid() and x.command = 'availability';
  if not found then raise exception 'command not found' using errcode = 'P0002'; end if;
  return ocpp_private.command_json(c);
end $$;
revoke all on function public.cf_owner_command(text, uuid) from public, anon;
grant execute on function public.cf_owner_command(text, uuid) to authenticated;

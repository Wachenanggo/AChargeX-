-- 0021_cf_availability.sql: ChangeAvailability as a durable remote command ("availability").
-- Operators and admins may take a charger or connector out of service (Inoperative) and back
-- (Operative). Like every command, the row is written before dispatch and only the charger's
-- CALLRESULT settles it; "Scheduled" (applies after the running session) is recorded as Accepted
-- with the charger's word in detail. Redefines cf_control_command_create from 0009 with one new case.
-- Rollback: re-run the 0009 definition and restore the old check constraint.

alter table public.remote_commands drop constraint if exists remote_commands_command_check;
alter table public.remote_commands add constraint remote_commands_command_check
  check (command in ('reset','unlock','getConfig','setConfig','stopSession','availability'));

create or replace function public.cf_control_command_create(p_token text, p_command_id uuid, p_identity text, p_command text, p_params jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_role   text := ocpp_private.require_staff(p_token, false);
  v_admin  boolean := v_role in ('admin','super_admin');
  c        public.remote_commands%rowtype;
  v_params jsonb := coalesce(p_params, '{}'::jsonb);
  v_conn   integer;
  s        public.charging_sessions%rowtype;
begin
  if p_command_id is null then raise exception 'command id is required' using errcode = '22023'; end if;
  select * into c from public.remote_commands where id = p_command_id;
  if found then
    if c.requested_by is distinct from auth.uid() then raise exception 'command id already used' using errcode = '55000'; end if;
    return ocpp_private.command_json(c) || jsonb_build_object('created', false);
  end if;
  if p_command not in ('reset','unlock','getConfig','setConfig','stopSession','availability') then
    raise exception 'unsupported command' using errcode = '22023';
  end if;
  if p_command in ('reset','unlock','setConfig') and not v_admin then
    raise exception 'your role cannot run %', p_command using errcode = '42501';
  end if;
  if not exists (select 1 from public.chargers ch where ch.ocpp_identity = p_identity) then
    raise exception 'charger not found' using errcode = 'P0002';
  end if;
  if jsonb_typeof(v_params) <> 'object' then raise exception 'params must be an object' using errcode = '22023'; end if;

  case p_command
    when 'reset' then
      if coalesce(v_params ->> 'kind', 'soft') not in ('soft','hard') then raise exception 'kind must be soft or hard' using errcode = '22023'; end if;
      v_params := jsonb_build_object('kind', coalesce(v_params ->> 'kind', 'soft'));
    when 'unlock' then
      if jsonb_typeof(v_params -> 'connectorId') <> 'number' then raise exception 'connectorId is required' using errcode = '22023'; end if;
      v_conn := (v_params ->> 'connectorId')::numeric;
      if v_conn < 1 or v_conn > 99 then raise exception 'connectorId must be 1 to 99' using errcode = '22023'; end if;
      v_params := jsonb_build_object('connectorId', v_conn);
    when 'getConfig' then
      if v_params ? 'keys' and (jsonb_typeof(v_params -> 'keys') <> 'array' or jsonb_array_length(v_params -> 'keys') > 50) then
        raise exception 'keys must be a list of up to 50' using errcode = '22023';
      end if;
      v_params := case when v_params ? 'keys' then jsonb_build_object('keys', v_params -> 'keys') else '{}'::jsonb end;
    when 'setConfig' then
      if jsonb_typeof(v_params -> 'key') <> 'string' or length(v_params ->> 'key') not between 1 and 50
         or jsonb_typeof(v_params -> 'value') <> 'string' or length(v_params ->> 'value') > 500 then
        raise exception 'key (1-50) and value (up to 500 characters) are required' using errcode = '22023';
      end if;
      v_params := jsonb_build_object('key', v_params ->> 'key', 'value', v_params ->> 'value');
    when 'availability' then
      -- ChangeAvailability: connectorId 0 = whole charger. Operators may take a charger out of service.
      if jsonb_typeof(v_params -> 'connectorId') <> 'number' or coalesce(v_params ->> 'type', '') not in ('Operative','Inoperative') then
        raise exception 'connectorId (0-99) and type (Operative or Inoperative) are required' using errcode = '22023';
      end if;
      v_conn := (v_params ->> 'connectorId')::numeric;
      if v_conn < 0 or v_conn > 99 then raise exception 'connectorId must be 0 to 99' using errcode = '22023'; end if;
      v_params := jsonb_build_object('connectorId', v_conn, 'type', v_params ->> 'type');
    when 'stopSession' then
      if coalesce(v_params ->> 'sessionId', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'sessionId is required' using errcode = '22023';
      end if;
      select * into s from public.charging_sessions cs where cs.id = (v_params ->> 'sessionId')::uuid;
      if not found or s.charger_identity <> p_identity then raise exception 'session not found on this charger' using errcode = 'P0002'; end if;
      if s.state not in ('starting','charging','stopping') then raise exception 'session is %', s.state using errcode = '55000'; end if;
      v_params := jsonb_build_object('sessionId', s.id);
  end case;

  insert into public.remote_commands (id, charger_identity, command, params, requested_by, requested_role)
  values (p_command_id, p_identity, p_command, v_params, auth.uid(), v_role) returning * into c;
  perform ocpp_private.audit('command.' || p_command, p_identity, v_params::text);
  return ocpp_private.command_json(c) || jsonb_build_object('created', true);
end $$;

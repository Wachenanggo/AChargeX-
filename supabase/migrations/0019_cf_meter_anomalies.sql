-- 0019_cf_meter_anomalies.sql: flag implausible meter readings and charger clock drift.
--
-- Energy is still computed by the existing SQL (meter − meter_start, clamped at 0); this only
-- raises alerts so staff can review, it never changes money. One alert per session per kind.
--   meter_backwards     a reading lower than the previous reading of the session
--   meter_jump          energy between two readings implies > 1.25 × the connector's rated power
--   charger_clock_ahead a reading timestamped more than 5 minutes in the future
-- Rollback: drop the trigger, the function and the table.

create table if not exists ocpp_private.meter_anomalies (
  session_id  uuid not null references public.charging_sessions(id) on delete cascade,
  kind        text not null check (kind in ('meter_backwards','meter_jump','charger_clock_ahead')),
  detail      text not null,
  at          timestamptz not null default now(),
  primary key (session_id, kind)
);

create or replace function ocpp_private.check_meter_value() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  prev public.meter_values%rowtype;
  s    public.charging_sessions%rowtype;
  v_kw numeric;
  v_hours numeric;
  v_kind text;
  v_detail text;
begin
  if new.energy_wh is null then return new; end if;
  select * into s from public.charging_sessions where id = new.session_id;
  if new.at > now() + interval '5 minutes' then
    v_kind := 'charger_clock_ahead';
    v_detail := 'reading timestamped ' || to_char(new.at - now(), 'HH24:MI:SS') || ' ahead of server time';
  else
    select * into prev from public.meter_values m
     where m.session_id = new.session_id and m.id <> new.id and m.energy_wh is not null and m.at <= new.at
     order by m.at desc, m.id desc limit 1;
    if prev.id is not null then
      if new.energy_wh < prev.energy_wh then
        v_kind := 'meter_backwards';
        v_detail := 'register went from ' || prev.energy_wh || ' Wh to ' || new.energy_wh || ' Wh';
      else
        select c.power_kw into v_kw from public.connectors c where c.id = s.connector_id;
        v_hours := extract(epoch from (new.at - prev.at)) / 3600.0;
        if v_kw is not null and v_hours > 0
           and (new.energy_wh - prev.energy_wh) > v_kw * 1000 * v_hours * 1.25 + 50 then
          v_kind := 'meter_jump';
          v_detail := (new.energy_wh - prev.energy_wh) || ' Wh in ' || round(v_hours * 3600) || ' s on a ' || v_kw || ' kW connector';
        end if;
      end if;
    end if;
  end if;
  if v_kind is not null then
    insert into ocpp_private.meter_anomalies (session_id, kind, detail) values (new.session_id, v_kind, v_detail)
    on conflict do nothing;
    if found then
      insert into public.alerts (severity, charger_identity, station_id, message)
      values ('warning', s.charger_identity, s.station_id,
              'Meter check (' || v_kind || ') on session ' || left(s.id::text, 8) || ': ' || v_detail || '. Billing unchanged; review the readings.');
    end if;
  end if;
  return new;
end $$;
revoke all on function ocpp_private.check_meter_value() from public, anon, authenticated;
drop trigger if exists check_meter_value on public.meter_values;
create trigger check_meter_value after insert on public.meter_values
  for each row execute function ocpp_private.check_meter_value();

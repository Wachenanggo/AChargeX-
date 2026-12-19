-- Meter anomalies (0019): backwards, jump, clock ahead; one alert per session per kind; normal readings silent.
\set ON_ERROR_STOP 1
begin;

\ir helpers.psql

insert into ctx values ('D', 'd0000000-0000-0000-0000-000000000071');
insert into auth.users (id, email) values (pg_temp.c('D')::uuid, 'd@meter.test.ph');
insert into public.stations (id, name, address, city, lat, lng, listing_status) values ('stn-mtr', 'Meter test', 'Addr', 'Davao', 7.07, 125.6, 'approved');
insert into public.chargers (id, station_id, ocpp_identity, connected, commissioned) values ('chg-mtr', 'stn-mtr', 'CF-TEST-MTR', true, false);
insert into public.connectors (id, charger_id, station_id, ocpp_connector_id, label, type, current_type, power_kw, status)
values ('con-mtr', 'chg-mtr', 'stn-mtr', 1, 'A', 'Type2', 'AC', 7.4, 'Charging');
insert into public.charging_sessions (id, user_id, station_id, connector_id, charger_identity, state, limit_php, price_per_kwh, meter_start_wh)
values ('50000000-0000-0000-0000-000000000071', pg_temp.c('D')::uuid, 'stn-mtr', 'con-mtr', 'CF-TEST-MTR', 'charging', 100, 20, 1000),
       ('50000000-0000-0000-0000-000000000072', pg_temp.c('D')::uuid, 'stn-mtr', 'con-mtr', 'CF-TEST-MTR', 'completed', 100, 20, 1000);
create function pg_temp.mv(p_s int, p_secs int, p_wh bigint) returns void language sql as $$
  insert into public.meter_values (session_id, at, energy_wh) values (('50000000-0000-0000-0000-0000000000' || p_s)::uuid, now() - interval '1 hour' + make_interval(secs => p_secs), p_wh) $$;
create function pg_temp.alerts() returns text language sql as $$
  select count(*)::text from public.alerts where charger_identity = 'CF-TEST-MTR' $$;

select pg_temp.mv(71, 0, 1000);
select pg_temp.mv(71, 60, 1100);   -- 100 Wh in 60 s = 6 kW on 7.4 kW: fine
select pg_temp.chk('normal readings raise nothing', pg_temp.alerts(), '0');
select pg_temp.mv(71, 120, 1400);  -- 300 Wh in 60 s = 18 kW: jump
select pg_temp.chk('jump flagged', (select kind from ocpp_private.meter_anomalies where session_id = '50000000-0000-0000-0000-000000000071'), 'meter_jump');
select pg_temp.mv(71, 180, 1900);  -- second jump, same session
select pg_temp.chk('one alert per session per kind', pg_temp.alerts(), '1');
select pg_temp.mv(71, 240, 1500);  -- backwards
select pg_temp.chk('backwards flagged', (select count(*)::text from ocpp_private.meter_anomalies where session_id = '50000000-0000-0000-0000-000000000071' and kind = 'meter_backwards'), '1');
insert into public.meter_values (session_id, at, energy_wh) values ('50000000-0000-0000-0000-000000000072', now() + interval '1 hour', 1000);
select pg_temp.chk('clock ahead flagged', (select kind from ocpp_private.meter_anomalies where session_id = '50000000-0000-0000-0000-000000000072'), 'charger_clock_ahead');
select pg_temp.chk('alerts are warnings on the station', (select string_agg(distinct severity || '@' || station_id, ',') from public.alerts where charger_identity = 'CF-TEST-MTR'), 'warning@stn-mtr');
select pg_temp.chk('billing untouched', (select energy_wh::text || '/' || cost_php::text from public.charging_sessions where id = '50000000-0000-0000-0000-000000000071'), '0.0/0.00');
select pg_temp.chk('anomalies table not readable by users', pg_temp.try_as('authenticated', pg_temp.c('D'), 'select count(*)::text from ocpp_private.meter_anomalies'), 'ERR 42501%');

\ir report.psql
rollback;

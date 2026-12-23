-- 0029: chargers that tried to connect with an identity nobody registered (AX-CTL-001).
-- They are still refused with 404. Operators see the identity, so a typo during installation is easy to spot.
-- Anyone can cause a row without a password, so the table is small (50 identities, oldest dropped), holds only
-- a checked identity and two times, and writes at most once a minute per identity.
-- Rollback: re-run cf_control_overview from 0009, then drop function public.ocpp_worker_unregistered(text, text)
-- and table ocpp_private.unregistered_chargers. The Worker ignores a missing function.
create table if not exists ocpp_private.unregistered_chargers (
  identity   text primary key check (identity ~ '^[A-Za-z0-9._:*-]{1,48}$'),
  first_seen timestamptz not null default now(),
  last_seen  timestamptz not null default now()
);
alter table ocpp_private.unregistered_chargers enable row level security;
revoke all on ocpp_private.unregistered_chargers from public, anon, authenticated;

create or replace function public.ocpp_worker_unregistered(p_token text, p_identity text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
begin
  perform ocpp_private.assert_worker_token(p_token);
  if p_identity is null or p_identity !~ '^[A-Za-z0-9._:*-]{1,48}$' then
    raise exception 'invalid identity' using errcode = '22023';
  end if;
  insert into ocpp_private.unregistered_chargers as u (identity) values (p_identity)
    on conflict (identity) do update set last_seen = now() where u.last_seen < now() - interval '1 minute';
  delete from ocpp_private.unregistered_chargers where identity in
    (select identity from ocpp_private.unregistered_chargers order by last_seen desc, identity offset 50);
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.ocpp_worker_unregistered(text, text) from public, anon, authenticated;
grant execute on function public.ocpp_worker_unregistered(text, text) to anon, service_role;

-- Copied from 0009; changed: 'unregistered', the last 7 days, without identities registered since.
create or replace function public.cf_control_overview(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, false);
begin
  return jsonb_build_object(
    'stations', (select jsonb_build_object('total', count(*), 'approved', count(*) filter (where listing_status = 'approved'),
                  'pending', count(*) filter (where listing_status = 'pending')) from public.stations),
    'chargers', (select jsonb_build_object('total', count(*), 'online', count(*) filter (where connected),
                  'simulated', count(*) filter (where is_simulated)) from public.chargers),
    'connectors', (select jsonb_build_object(
                  'available', count(*) filter (where k.status = 'Available' and ch.connected),
                  'charging', count(*) filter (where k.status in ('Charging','Preparing','SuspendedEV','SuspendedEVSE','Finishing') and ch.connected),
                  'faulted', count(*) filter (where k.status = 'Faulted'),
                  'offline', count(*) filter (where not ch.connected or k.status in ('Offline','Unavailable','Unknown')))
                  from public.connectors k join public.chargers ch on ch.id = k.charger_id),
    'sessions', (select jsonb_build_object('active', count(*) filter (where state in ('starting','charging','stopping')),
                  'completed', count(*) filter (where state = 'completed'),
                  'energyKwh', round(coalesce(sum(energy_wh) filter (where state = 'completed'), 0) / 1000.0, 2)) from public.charging_sessions),
    'alerts', (select count(*) from public.alerts where not acknowledged),
    'ownerApplications', (select count(*) from public.owners where status = 'pending'),
    'pendingCommands', (select count(*) from public.remote_commands where status = 'pending'),
    'unregistered', coalesce((select jsonb_agg(jsonb_build_object('identity', u.identity, 'firstSeen', u.first_seen, 'lastSeen', u.last_seen,
                                'connected', false) order by u.last_seen desc)
                  from ocpp_private.unregistered_chargers u
                 where u.last_seen > now() - interval '7 days'
                   and not exists (select 1 from public.chargers c where c.ocpp_identity = u.identity)), '[]'::jsonb));
end $$;

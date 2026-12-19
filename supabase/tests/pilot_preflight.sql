-- Pilot preflight: read-only readiness report for the first physical charger on a Supabase project.
-- Paste into the SQL editor (or run with psql) on the target project. Reads catalog and counts only; prints no
-- personal data, credentials or tokens. One row per check: status PASS / WARN / FAIL / INFO.
-- FAIL = the pilot cannot run; WARN = it can run, but read the detail (e.g. DEMO money on a real charger).
-- See docs/deployment/PILOT_ACCEPTANCE.md.
with
  roles as (select role::text r, count(*) n from public.profiles group by 1),
  live_chargers as (
    select c.*, s.listing_status, (cr.ocpp_identity is not null) has_cred,
           (select count(*) from public.connectors k where k.charger_id = c.id) connectors,
           (select count(*) from public.connectors k where k.charger_id = c.id and k.tariff_id is not null) priced
      from public.chargers c join public.stations s on s.id = c.station_id
      left join public.charger_credentials cr on cr.ocpp_identity = c.ocpp_identity
     where not c.is_simulated and c.ocpp_identity !~ '^CF-TEST-'),
  checks(n, name, status, detail) as (
    select 1, 'schema: reconciliation function present (0009+)',
           case when to_regprocedure('public.cf_control_reconciliation(text)') is not null then 'PASS' else 'FAIL' end, ''
    union all
    select 2, 'schema: availability commands (0021)',
           case when exists (select 1 from pg_constraint where conname like '%remote_commands%command%' and pg_get_constraintdef(oid) like '%availability%')
                  or to_regprocedure('public.cf_owner_charger_availability(text,uuid,text,text,text)') is not null then 'PASS' else 'WARN' end, ''
    union all
    select 3, 'Worker registry token stored (cloudflare-ocpp)',
           case when exists (select 1 from ocpp_private.worker_tokens where name = 'cloudflare-ocpp') then 'PASS' else 'FAIL' end,
           'without it the Worker fails closed (503)'
    union all
    select 4, 'an admin account exists (approves stations, Control)',
           case when coalesce((select sum(n) from roles where r in ('admin','super_admin')), 0) > 0 then 'PASS' else 'FAIL' end,
           coalesce((select string_agg(r || '=' || n, ', ' order by r) from roles), 'no profiles')
    union all
    select 5, 'an approved owner exists',
           case when exists (select 1 from public.owners where status = 'approved') then 'PASS' else 'FAIL' end,
           (select count(*) || ' approved, ' || count(*) filter (where status = 'pending') || ' pending' from public.owners)
    union all
    select 6, 'an approved station with a real (non CF-TEST, non SIM) charger',
           case when exists (select 1 from live_chargers where listing_status = 'approved') then 'PASS' else 'FAIL' end,
           (select count(*) || ' real charger(s), ' || count(*) filter (where listing_status = 'approved') || ' on approved stations' from live_chargers)
    union all
    select 7, 'every real charger has a password verifier',
           case when not exists (select 1 from live_chargers) then 'INFO'
                when exists (select 1 from live_chargers where not has_cred) then 'FAIL' else 'PASS' end,
           (select count(*) filter (where not has_cred) || ' without' from live_chargers)
    union all
    select 8, 'every connector of a real charger has a tariff',
           case when not exists (select 1 from live_chargers) then 'INFO'
                when exists (select 1 from live_chargers where connectors = 0 or priced < connectors) then 'FAIL' else 'PASS' end,
           (select coalesce(string_agg(ocpp_identity || ' ' || priced || '/' || connectors, ', '), '') from live_chargers)
    union all
    select 9, 'real charger commissioned (BootNotification seen on the open socket)',
           case when not exists (select 1 from live_chargers) then 'INFO'
                when exists (select 1 from live_chargers where commissioned) then 'PASS' else 'WARN' end,
           'commissioning happens during the pilot (Control → commission)'
    union all
    select 10, 'DEMO payments on real chargers (billing_settings.allow_demo_on_live)',
           case when coalesce((select allow_demo_on_live from ocpp_private.billing_settings where singleton), false) then 'WARN' else 'INFO' end,
           case when coalesce((select allow_demo_on_live from ocpp_private.billing_settings where singleton), false)
                then 'ON: pilot sessions are free (DEMO), nothing is collected; set false before any real customer'
                else 'off: a real charger needs an enabled live gateway' end
    union all
    select 11, 'payment gateways enabled',
           case when exists (select 1 from ocpp_private.payment_gateways where enabled and mode = 'live') then 'INFO'
                when coalesce((select allow_demo_on_live from ocpp_private.billing_settings where singleton), false) then 'PASS'
                else 'FAIL' end,
           coalesce((select string_agg(gateway || ':' || mode, ', ') from ocpp_private.payment_gateways where enabled), 'none enabled')
    union all
    select 12, 'charging rate limit per driver (starts/min)', 'INFO',
           coalesce((select max_starts_per_min::text from ocpp_private.billing_settings where singleton), 'default 5')
    union all
    select 13, 'no sessions stuck in an active state for more than 24 h',
           case when exists (select 1 from public.charging_sessions where state in ('starting','charging','stopping') and created_at < now() - interval '24 hours') then 'WARN' else 'PASS' end,
           (select count(*) || ' stuck' from public.charging_sessions where state in ('starting','charging','stopping') and created_at < now() - interval '24 hours')
    union all
    select 14, 'unacknowledged critical alerts',
           case when exists (select 1 from public.alerts where severity = 'critical' and acknowledged_at is null) then 'WARN' else 'PASS' end,
           (select count(*) || ' open' from public.alerts where severity = 'critical' and acknowledged_at is null)
    union all
    select 15, 'notification outbox not failing',
           case when exists (select 1 from public.notifications where status = 'failed') then 'WARN' else 'PASS' end,
           (select coalesce(string_agg(status || '=' || c, ', '), 'empty') from (select status, count(*) c from public.notifications group by 1) x)
  )
select status, name, detail from checks order by n;

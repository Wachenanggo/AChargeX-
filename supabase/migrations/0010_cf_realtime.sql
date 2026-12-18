-- 0010: live updates on the Cloudflare backend (docs/decisions/ADR-003-live-updates-on-cloudflare.md).
-- Publishes the client-readable business tables to Supabase Realtime. Realtime delivers a change to a
-- subscriber only when that subscriber's RLS SELECT policy allows the row, so isolation is the same as
-- for direct reads. Browsers use a change only as a signal to reload through the Worker.
-- Not published (not client-readable): remote_commands, qr_labels, charger_credentials, ocpp_private.*.
-- A no-op where the supabase_realtime publication does not exist (plain Postgres).
do $$
declare t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    raise notice 'supabase_realtime publication not found; skipping';
    return;
  end if;
  foreach t in array array['stations','chargers','connectors','charging_sessions','payment_transactions','alerts'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

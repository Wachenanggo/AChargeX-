-- 0010 (Realtime publication), on a Supabase-like database: the publication exists and is
-- empty, as on a new Supabase project. One transaction, rolled back. Run through sql_check.sh.
\set ON_ERROR_STOP 1
begin;

\ir helpers.psql

-- On plain Postgres (how sql_check.sh applied the migrations) 0010 was a no-op.
select pg_temp.chk('no publication on plain Postgres: 0010 is a no-op',
  (select count(*)::text from pg_publication where pubname = 'supabase_realtime'), '0');

create publication supabase_realtime;
\ir ../migrations/0010_cf_realtime.sql
\ir ../migrations/0010_cf_realtime.sql

select pg_temp.chk('client-readable business tables are published (and only once after a re-run)',
  (select string_agg(tablename, ',' order by tablename collate "C") from pg_publication_tables where pubname = 'supabase_realtime'),
  'alerts,chargers,charging_sessions,connectors,payment_transactions,stations');
select pg_temp.chk('nothing from ocpp_private is published',
  (select count(*)::text from pg_publication_tables where pubname = 'supabase_realtime' and schemaname <> 'public'), '0');
select pg_temp.chk('commands, QR labels and credentials are not published',
  (select count(*)::text from pg_publication_tables where pubname = 'supabase_realtime'
     and tablename in ('remote_commands','qr_labels','charger_credentials','audit_logs','owners','profiles')), '0');
-- Every published table has RLS on, so Realtime filters each change by the subscriber's policies.
select pg_temp.chk('every published table has row level security enabled',
  (select count(*)::text from pg_publication_tables p join pg_class c on c.relname = p.tablename
     join pg_namespace n on n.oid = c.relnamespace and n.nspname = p.schemaname
   where p.pubname = 'supabase_realtime' and not c.relrowsecurity), '0');

\ir report.psql
rollback;

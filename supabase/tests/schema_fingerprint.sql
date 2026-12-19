-- Schema fingerprint: one md5 per database object in the AChargeX schemas (public, ocpp_private).
-- Run the same query on a database built from supabase/migrations (see schema_drift.sh) and on
-- the live project (read-only; e.g. the Supabase SQL editor), then compare. Covers functions
-- (full definition incl. SECURITY DEFINER and search_path), function grants, table columns,
-- constraints, indexes, RLS flags, policies, table grants, triggers and views.
-- Normalised so a live project compares equal to a local build: full-line "--" comments inside
-- function bodies are ignored (the Supabase SQL editor/MCP strips them), extension-owned functions
-- (pgcrypto lives in "public" locally, in "extensions" on Supabase) are skipped, and grants are
-- compared for PUBLIC, anon and authenticated only (service_role defaults differ by platform).
-- Output: one row per object (kind, name, h). For a one-row-per-kind summary, see the footer.
-- Read-only: only catalog reads.
with objs as (
  select 'function' as kind, n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as name,
         md5(regexp_replace(pg_get_functiondef(p.oid), '\n[ \t]*--[^\n]*', '', 'g')) as h
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public','ocpp_private') and p.prokind in ('f','p')
     and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  union all
  select 'function_acl', n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
         md5(coalesce((select string_agg(x, ',' order by x collate "C") from (
           select case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end || ':' || a.privilege_type as x
             from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
            where a.grantee = 0 or a.grantee::regrole::text in ('anon','authenticated')) s), ''))
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public','ocpp_private') and p.prokind in ('f','p')
     and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  union all
  select 'columns', table_schema || '.' || table_name,
         md5(string_agg(column_name || ' ' || data_type || ' ' || is_nullable || ' ' || coalesce(column_default, ''), '|' order by column_name))
    from information_schema.columns where table_schema in ('public','ocpp_private') group by table_schema, table_name
  union all
  select 'constraint', n.nspname || '.' || c.relname || '.' || co.conname, md5(pg_get_constraintdef(co.oid))
    from pg_constraint co join pg_class c on c.oid = co.conrelid join pg_namespace n on n.oid = c.relnamespace
   where n.nspname in ('public','ocpp_private')
  union all
  select 'index', schemaname || '.' || indexname, md5(indexdef) from pg_indexes where schemaname in ('public','ocpp_private')
  union all
  select 'rls', n.nspname || '.' || c.relname, md5(c.relrowsecurity::text || c.relforcerowsecurity::text)
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname in ('public','ocpp_private') and c.relkind = 'r'
  union all
  select 'policy', schemaname || '.' || tablename || '.' || policyname,
         md5(cmd || coalesce(array_to_string(roles, ','), '') || coalesce(qual, '') || coalesce(with_check, '') || permissive)
    from pg_policies where schemaname in ('public','ocpp_private')
  union all
  select 'table_grant', table_schema || '.' || table_name,
         md5(string_agg(grantee || ':' || privilege_type, ',' order by grantee, privilege_type))
    from information_schema.role_table_grants
   where table_schema in ('public','ocpp_private') and grantee in ('anon','authenticated')
     and privilege_type in ('SELECT','INSERT','UPDATE','DELETE')
   group by table_schema, table_name
  union all
  select 'trigger', n.nspname || '.' || c.relname || '.' || t.tgname, md5(pg_get_triggerdef(t.oid))
    from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
   where n.nspname in ('public','ocpp_private') and not t.tgisinternal
  union all
  select 'view', schemaname || '.' || viewname, md5(definition) from pg_views where schemaname in ('public','ocpp_private')
)
select kind, name, h from objs order by kind, name;
-- Summary instead of the line above (paste-friendly for the live check):
-- select kind, count(*), md5(string_agg(name || ':' || h, '|' order by (name || ':' || h) collate "C")) from objs group by kind order by kind;

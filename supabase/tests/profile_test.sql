-- Profile (0020): read/update own name and PH mobile; validation; no role escalation; deletion clears mobile.
\set ON_ERROR_STOP 1
begin;

\ir helpers.psql

insert into ctx values ('T', 'tttttttttttttttttttttttttttttttttttttttt'),
  ('D', 'd0000000-0000-0000-0000-000000000081'), ('D2', 'd0000000-0000-0000-0000-000000000082'), ('AD', 'e0000000-0000-0000-0000-000000000081');
insert into auth.users (id, email) select v::uuid, k || '@prof.test.ph' from ctx where k in ('D','D2','AD');
update public.profiles set role = 'admin' where id = pg_temp.c('AD')::uuid;
create function pg_temp.as_(p_who text, p_sql text) returns text language sql as $$
  select pg_temp.try_as('authenticated', pg_temp.c(p_who), replace(p_sql, '$T', quote_literal(pg_temp.c('T')))) $$;

select pg_temp.chk('read own', pg_temp.as_('D', 'select public.cf_profile() ->> ''role'''), 'driver');
select pg_temp.chk('anon refused', pg_temp.try_as('anon', null, 'select public.cf_profile()::text'), 'ERR 42501%');
select pg_temp.chk('set name and mobile', pg_temp.as_('D', 'select public.cf_profile_update(''Ana Cruz'', ''+639171234567'') ->> ''mobile'''), '+639171234567');
select pg_temp.chk('null leaves fields unchanged', pg_temp.as_('D', 'select public.cf_profile_update(null, null) ->> ''fullName'''), 'Ana Cruz');
select pg_temp.chk('bad mobile refused', pg_temp.as_('D', 'select public.cf_profile_update(null, ''09171234567'')::text'), 'ERR 22023 enter a Philippine mobile%');
select pg_temp.chk('landline refused by the column too', pg_temp.as_('D', 'update public.profiles set mobile = ''+6328234567'' where id = auth.uid() returning 1'), 'ERR 23514%');
select pg_temp.chk('short name refused', pg_temp.as_('D', 'select public.cf_profile_update(''A'', null)::text'), 'ERR 22023%');
select pg_temp.chk('cannot change own role', pg_temp.as_('D', 'update public.profiles set role = ''admin'' where id = auth.uid() returning 1'), 'ERR 42501%');
select pg_temp.chk('cannot edit another profile', pg_temp.as_('D2', format('update public.profiles set mobile = ''+639170000000'' where id = %L returning 1', pg_temp.c('D'))), '<null>');
select pg_temp.chk('remove mobile with empty string', pg_temp.as_('D', 'select coalesce(public.cf_profile_update(null, '''') ->> ''mobile'', ''none'')'), 'none');
select pg_temp.as_('D', 'select public.cf_profile_update(null, ''+639171234567'')::text');
select pg_temp.as_('D', 'select public.cf_account_deletion(''request'')::text');
select pg_temp.as_('AD', format('select public.cf_admin_account_delete_complete($T, %L)::text', (select id from public.account_deletion_requests where user_id = pg_temp.c('D')::uuid)));
select pg_temp.chk('account deletion clears the mobile number', coalesce((select mobile from public.profiles where id = pg_temp.c('D')::uuid), 'cleared'), 'cleared');

\ir report.psql
rollback;

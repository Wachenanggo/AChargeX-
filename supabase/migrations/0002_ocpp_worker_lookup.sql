-- 0002: charger lookup for the Cloudflare OCPP Worker without the service-role key.
--
-- The Worker calls public.ocpp_worker_charger_lookup over PostgREST with the
-- project's PUBLISHABLE key (role anon) plus a 256-bit Worker token. The function
-- only answers when SHA-256(token) matches a row in ocpp_private.worker_tokens,
-- so the publishable key alone reads nothing. Only the token's hash is stored
-- here; the token itself exists only as a Cloudflare Worker secret.
--
-- RLS on existing tables is unchanged: charger_credentials still has no policies.

create schema if not exists ocpp_private;
revoke all on schema ocpp_private from public, anon, authenticated;

create table if not exists ocpp_private.worker_tokens (
  name          text primary key,
  token_sha256  bytea not null check (octet_length(token_sha256) = 32),
  created_at    timestamptz not null default now()
);
alter table ocpp_private.worker_tokens enable row level security;
revoke all on ocpp_private.worker_tokens from public, anon, authenticated;

-- Returns {ocpp_identity, is_simulated, password_hash} or null when the charger
-- is unknown. Raises 42501 (PostgREST 401/403) when the token is wrong.
create or replace function public.ocpp_worker_charger_lookup(p_identity text, p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  r jsonb;
begin
  if p_token is null or length(p_token) < 32 or not exists (
    select 1 from ocpp_private.worker_tokens t
    where t.token_sha256 = pg_catalog.sha256(pg_catalog.convert_to(p_token, 'UTF8'))
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select jsonb_build_object(
           'ocpp_identity', c.ocpp_identity,
           'is_simulated',  c.is_simulated,
           'password_hash', cc.password_hash)
    into r
    from public.chargers c
    left join public.charger_credentials cc on cc.ocpp_identity = c.ocpp_identity
   where c.ocpp_identity = p_identity;

  return r;
end
$$;

revoke all on function public.ocpp_worker_charger_lookup(text, text) from public, anon, authenticated;
grant execute on function public.ocpp_worker_charger_lookup(text, text) to anon;

-- 0014_cf_id_tag_admin.sql: administrators block or unblock an RFID card by its number.
-- A blocked card is answered Blocked at Authorize/StartTransaction (0013) on every charger,
-- cannot be armed, and the driver cannot unblock it while the admin block stands.
-- Owners blocking cards at their own stations needs the station in the Authorize path; not built.

alter table public.id_tags
  add column if not exists admin_blocked_at timestamptz,
  add column if not exists admin_block_reason text check (admin_block_reason is null or length(admin_block_reason) between 3 and 200);

-- Drivers cannot lift an admin block (0013's update, plus that rule).
create or replace function ocpp_private.id_tags_admin_block_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.admin_blocked_at is not null and new.admin_blocked_at is not null and new.status <> 'blocked' then
    raise exception 'this card was blocked by AChargeX support' using errcode = '55000';
  end if;
  return new;
end $$;
drop trigger if exists id_tags_admin_block_guard on public.id_tags;
create trigger id_tags_admin_block_guard before update on public.id_tags
  for each row execute function ocpp_private.id_tags_admin_block_guard();

create or replace function public.cf_admin_id_tag_block(p_token text, p_tag text, p_blocked boolean, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_role text := ocpp_private.require_staff(p_token, true);
  v_tag  text := upper(regexp_replace(coalesce(p_tag, ''), '[\s:.-]', '', 'g'));
  v_reason text := btrim(coalesce(p_reason, ''));
  t      public.id_tags%rowtype;
begin
  if length(v_reason) not between 3 and 200 then
    raise exception 'reason must be 3-200 characters' using errcode = '22023';
  end if;
  select x.* into t from public.id_tags x where x.tag = v_tag for update;
  if not found then raise exception 'card not found' using errcode = 'P0002'; end if;
  if p_blocked then
    update public.id_tags set status = case when status = 'expired' then status else 'blocked' end,
                              admin_blocked_at = now(), admin_block_reason = v_reason, updated_at = now()
     where id = t.id returning * into t;
  else
    -- Lifting the hold never re-enables the card: the driver turns it back on in Account.
    update public.id_tags set admin_blocked_at = null, admin_block_reason = null, updated_at = now()
     where id = t.id returning * into t;
  end if;
  insert into public.audit_logs (actor_id, actor_role, action, target, detail)
  values (auth.uid()::text, v_role, case when p_blocked then 'id_tag.admin_block' else 'id_tag.admin_unblock' end, t.id::text,
          'card ending ' || right(t.tag, 4) || ': ' || left(v_reason, 150));
  return jsonb_build_object('id', t.id, 'cardEnding', right(t.tag, 4), 'status', t.status, 'adminBlocked', t.admin_blocked_at is not null);
end $$;
revoke all on function public.cf_admin_id_tag_block(text, text, boolean, text) from public, anon;
grant execute on function public.cf_admin_id_tag_block(text, text, boolean, text) to authenticated, service_role;

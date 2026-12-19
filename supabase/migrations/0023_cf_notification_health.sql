-- 0023_cf_notification_health.sql: staff view of notification delivery (counts by status, recent failures).
-- No message bodies or full addresses: event, status, attempts, error and the email domain only.
-- Rollback: drop the function.
create or replace function public.cf_control_notification_health(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform ocpp_private.require_staff(p_token, false);
  return jsonb_build_object(
    'counts', coalesce((select jsonb_object_agg(status, n) from (select status, count(*) n from public.notifications group by status) x), '{}'::jsonb),
    'oldestQueuedAt', (select min(created_at) from public.notifications where status in ('queued','sending')),
    'recentFailures', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'event', f.event, 'attempts', f.attempts,
                          'error', f.last_error, 'emailDomain', split_part(u.email, '@', 2), 'createdAt', f.created_at) order by f.created_at desc)
       from (select * from public.notifications where status = 'failed' or (status = 'queued' and attempts > 0)
             order by created_at desc limit 20) f left join auth.users u on u.id = f.user_id), '[]'::jsonb));
end $$;
revoke all on function public.cf_control_notification_health(text) from public, anon;
grant execute on function public.cf_control_notification_health(text) to authenticated, service_role;

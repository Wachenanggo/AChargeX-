-- AX-GO-009: the Worker updates the stations from Open Charge Map once a month (apps/ocpp-worker/src/station-jobs.ts).
-- Needs 0032. Nothing runs until STATION_JOBS is "true" and OPENCHARGEMAP_KEY is set on the Worker.
-- The import of 0032 moves to ocpp_private.evcs_import without a change in what it does, so that both ways use the same rules.
-- Rollback: apply cf_admin_evcs_import from 0032 again, then drop ocpp_private.evcs_import and the two ocpp_worker_evcs_* functions.

-- p_min_share: a full list with fewer stations than this share of what we have looks incomplete and is refused.
create or replace function ocpp_private.evcs_import(p_source text, p_records jsonb, p_rejected jsonb, p_processed integer, p_origin text, p_full boolean, p_dry boolean, p_etag text, p_min_share numeric)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare src public.evcs_data_sources%rowtype; r jsonb; s public.evcs_stations%rowtype; v_log uuid; v_id uuid; v_ext text; v_old jsonb;
  v_created integer := 0; v_updated integer := 0; v_same integer := 0; v_missing integer := 0; v_dup integer := 0; v_geo integer := 0; v_known integer; v_err jsonb := coalesce(p_rejected, '[]'); v_bad integer; v_out jsonb;
begin
  select * into src from public.evcs_data_sources where id = p_source for update;
  if not found or p_source = 'drivers' then raise exception 'unknown source' using errcode = 'P0002'; end if;
  if src.license_status <> 'permitted' then raise exception 'Record the permission of this source first. Nothing was imported.' using errcode = '55000'; end if;
  if jsonb_typeof(p_records) is distinct from 'array' or jsonb_array_length(p_records) not between 1 and 5000 or jsonb_typeof(v_err) <> 'array' then
    raise exception 'the file has no usable station' using errcode = '22023';
  end if;
  v_bad := jsonb_array_length(v_err);
  select count(*) into v_known from public.evcs_stations x where x.source = p_source and x.missing_since is null;
  if p_full and jsonb_array_length(p_records) < v_known * p_min_share then
    raise exception 'This list has % stations and we have %. It looks incomplete, so nothing was imported.', jsonb_array_length(p_records), v_known using errcode = '55000';
  end if;
  begin
    insert into public.evcs_import_logs (source_id, origin, actor_id) values (p_source, left(coalesce(nullif(btrim(p_origin), ''), 'file'), 200), auth.uid()) returning id into v_log;
    for r in select * from jsonb_array_elements(p_records) loop
      v_ext := r ->> 'externalId';
      begin
        r := r - 'externalId';
        select * into s from public.evcs_stations x where x.source = p_source and x.external_source_id = v_ext;
        if not found then
          insert into public.evcs_stations (source, external_source_id, name, source_data, base_data) values (p_source, v_ext, r ->> 'name', r, r) returning id into v_id;
          perform ocpp_private.evcs_apply(v_id, null, v_log);
          v_created := v_created + 1;
        elsif s.source_data = r and s.missing_since is null then
          update public.evcs_stations set last_seen_at = now() where id = s.id;
          v_same := v_same + 1;
        else
          v_old := s.base_data || s.overrides;
          update public.evcs_stations set source_data = r, base_data = case when verification_status = 'operator_verified' then base_data else r end, last_seen_at = now(), missing_since = null where id = s.id;
          -- A record its operator confirmed keeps its details; the difference is flagged for a person.
          if s.verification_status <> 'operator_verified' then perform ocpp_private.evcs_apply(s.id, v_old, v_log); end if;
          v_updated := v_updated + 1;
        end if;
        if r ? 'lat' then v_geo := v_geo + 1; end if;
      exception when check_violation or not_null_violation or invalid_text_representation or numeric_value_out_of_range or datetime_field_overflow or invalid_datetime_format then
        v_bad := v_bad + 1;
        v_err := v_err || jsonb_build_array(jsonb_build_object('id', left(v_ext, 120), 'reason', 'refused by the database rules'));
      end;
    end loop;
    if p_full then
      update public.evcs_stations x set missing_since = now() where x.source = p_source and x.missing_since is null
         and not exists (select 1 from jsonb_array_elements(p_records) e where e ->> 'externalId' = x.external_source_id);
      get diagnostics v_missing = row_count;
    end if;
    v_dup := ocpp_private.evcs_find_duplicates(p_source);
    v_err := coalesce((select jsonb_agg(e) from (select e from jsonb_array_elements(v_err) e limit 50) q), '[]');
    update public.evcs_import_logs set records_processed = greatest(coalesce(p_processed, 0), jsonb_array_length(p_records)), records_created = v_created, records_updated = v_updated,
      records_unchanged = v_same, records_rejected = v_bad, records_missing = v_missing, error_summary = v_err where id = v_log;
    update public.evcs_data_sources set last_sync_at = now(), sync_status = case when v_bad > 0 then 'partial' else 'ok' end, feed_etag = p_etag, updated_at = now() where id = p_source;
    -- The monthly update has no signed-in person.
    insert into public.audit_logs (actor_id, actor_role, action, target, detail)
    values (coalesce(auth.uid()::text, 'system'), coalesce(ocpp_private.caller_role(), 'system'), 'evcs.import', p_source, format('%s new, %s changed, %s refused, %s missing', v_created, v_updated, v_bad, v_missing));
    if p_dry then raise exception 'dry run' using errcode = 'AXDRY'; end if;
  exception when sqlstate 'AXDRY' then null;
  end;
  v_out := jsonb_build_object('dryRun', coalesce(p_dry, false), 'processed', greatest(coalesce(p_processed, 0), jsonb_array_length(p_records)), 'created', v_created, 'updated', v_updated, 'unchanged', v_same,
    'rejected', v_bad, 'missing', v_missing, 'suspected', v_dup, 'withCoordinates', v_geo, 'errors', v_err);
  return v_out;
end $$;
revoke all on function ocpp_private.evcs_import(text,jsonb,jsonb,integer,text,boolean,boolean,text,numeric) from public, anon, authenticated;

create or replace function public.cf_admin_evcs_import(p_token text, p_source text, p_records jsonb, p_rejected jsonb, p_processed integer, p_origin text, p_full boolean, p_dry boolean, p_etag text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_role text := ocpp_private.require_staff(p_token, true);
begin
  return ocpp_private.evcs_import(p_source, p_records, p_rejected, p_processed, p_origin, p_full, p_dry, p_etag, 0.5);
end $$;

-- Says whether the monthly update is due and claims it, so two runs cannot both start. After a failure the next try is a day later.
create or replace function public.ocpp_worker_evcs_update_begin(p_token text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_etag text;
begin
  perform ocpp_private.assert_worker_token(p_token);
  update public.evcs_data_sources set last_attempt_at = now()
   where id = 'openchargemap' and license_status = 'permitted'
     and (last_sync_at is null or last_sync_at < now() - interval '1 month')
     and (last_attempt_at is null or last_attempt_at < now() - interval '1 day')
  returning feed_etag into v_etag;
  if not found then return '{"due":false}'; end if;
  return jsonb_strip_nulls(jsonb_build_object('due', true, 'etag', v_etag));
end $$;

-- Ends it: with the full list, with p_error, or with neither when the source had no change.
create or replace function public.ocpp_worker_evcs_update_end(p_token text, p_records jsonb, p_rejected jsonb, p_processed integer, p_etag text, p_error text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_error text := left(p_error, 300);
begin
  perform ocpp_private.assert_worker_token(p_token);
  if v_error is null and p_records is not null then
    begin
      return ocpp_private.evcs_import('openchargemap', p_records, p_rejected, p_processed, 'monthly update', true, false, p_etag, 0.8);
    exception when sqlstate '55000' or sqlstate '22023' then
      v_error := left(sqlerrm, 300); -- refused: the old list stays, and Control shows why
    end;
  end if;
  update public.evcs_data_sources set sync_status = case when v_error is null then 'ok' else 'failed' end, last_sync_at = case when v_error is null then now() else last_sync_at end where id = 'openchargemap';
  insert into public.evcs_import_logs (source_id, origin, error_summary)
  values ('openchargemap', 'monthly update', case when v_error is null then '[]' else jsonb_build_array(jsonb_build_object('reason', v_error)) end);
  return jsonb_strip_nulls(jsonb_build_object('unchanged', v_error is null, 'error', v_error));
end $$;

revoke all on function public.ocpp_worker_evcs_update_begin(text), public.ocpp_worker_evcs_update_end(text,jsonb,jsonb,integer,text,text) from public;
grant execute on function public.ocpp_worker_evcs_update_begin(text), public.ocpp_worker_evcs_update_end(text,jsonb,jsonb,integer,text,text) to anon, authenticated, service_role;

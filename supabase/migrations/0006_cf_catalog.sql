-- 0006: read helpers for the Cloudflare customer API.
--
-- cf_public_config: the non-secret billing switch the app needs to decide
-- whether the DEMO payment method may be offered on a live charger. Readable
-- by everyone; it reveals one boolean.
--
-- cf_test_stations: the CF-TEST-* test station(s), shown only to the account in
-- ocpp_private.test_settings (0004), through the Worker (token required). The
-- station stays draft and is never public. Returned in the app's
-- StationWithDetail shape, labelled isDemo + testOnly, with the test price as a
-- synthetic tariff ('test-price'). Connector status is reported as Offline
-- while the charger is not connected, never as Available.

create or replace function public.cf_public_config()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'allowDemoOnLive', coalesce((select b.allow_demo_on_live from ocpp_private.billing_settings b where b.singleton), false)
  );
$$;
revoke all on function public.cf_public_config() from public;
grant execute on function public.cf_public_config() to anon, authenticated, service_role;

create or replace function public.cf_test_stations(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_price numeric;
begin
  perform ocpp_private.assert_worker_token(p_token);
  select t.price_per_kwh into v_price from ocpp_private.test_settings t
   where t.singleton and t.test_user_id = v_uid;
  if v_uid is null or v_price is null then
    return '[]'::jsonb;
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', st.id, 'ownerId', st.owner_id, 'name', st.name, 'address', st.address, 'city', st.city,
      'lat', st.lat, 'lng', st.lng, 'listingStatus', st.listing_status, 'openingHours', st.opening_hours,
      'is24h', st.is_24h, 'access', st.access, 'amenities', to_jsonb(st.amenities), 'isDemo', true,
      'testOnly', true, 'source', st.source, 'updatedAt', st.updated_at,
      'chargers', (select jsonb_agg(jsonb_build_object(
          'id', c.id, 'stationId', c.station_id, 'ocppIdentity', c.ocpp_identity, 'vendor', c.vendor,
          'model', c.model, 'firmware', c.firmware, 'ocppVersion', c.ocpp_version, 'isSimulated', c.is_simulated,
          'connected', c.connected, 'lastHeartbeatAt', c.last_heartbeat_at, 'commissioned', c.commissioned))
        from public.chargers c where c.station_id = st.id and c.ocpp_identity like 'CF-TEST-%' and not c.is_simulated),
      'connectors', (select jsonb_agg(jsonb_build_object(
          'id', k.id, 'chargerId', k.charger_id, 'ocppConnectorId', k.ocpp_connector_id, 'label', k.label,
          'type', k.type, 'current', k.current_type, 'powerKw', k.power_kw,
          'status', case when c.connected then k.status else 'Offline' end,
          'statusUpdatedAt', k.status_updated_at, 'tariffId', 'test-price'))
        from public.connectors k join public.chargers c on c.id = k.charger_id
       where k.station_id = st.id and c.ocpp_identity like 'CF-TEST-%' and not c.is_simulated),
      'tariffs', jsonb_build_array(jsonb_build_object('id', 'test-price', 'pricePerKwh', v_price, 'label', 'DEMO test price'))
    ))
    from public.stations st
   where st.listing_status = 'draft'
     and exists (select 1 from public.chargers c where c.station_id = st.id and c.ocpp_identity like 'CF-TEST-%' and not c.is_simulated)
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.cf_test_stations(text) from public, anon;
grant execute on function public.cf_test_stations(text) to authenticated, service_role;

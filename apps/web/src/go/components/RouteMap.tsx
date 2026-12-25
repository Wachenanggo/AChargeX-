/** The planned route on the same map as Find. While driving it stays on the car. North is always up. */
import { useEffect } from 'react';
import { MapContainer, Marker, Polyline, TileLayer, useMap } from 'react-leaflet';
import L from 'leaflet';
import type { Point, Route } from '../routing';
import type { TripStop } from '../trip';

const dot = (text: string, bg: string, fg: string) =>
  L.divIcon({
    html: `<div style="width:32px;height:32px;border-radius:16px;background:${bg};color:${fg};border:3px solid #fff;box-sizing:border-box;display:flex;align-items:center;justify-content:center;font:700 13px Inter,sans-serif;box-shadow:0 4px 10px rgba(25,35,56,.3)">${text}</div>`,
    className: 'ax-pin',
    iconSize: [32, 32],
    iconAnchor: [16, 16],
  });
const FLAG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="M4 22V4c5-3 9 3 16 0v11c-7 3-11-3-16 0"/></svg>';
const carIcon = (heading: number) =>
  L.divIcon({
    html: `<div style="width:44px;height:44px;border-radius:22px;background:#192338;border:4px solid #fff;box-sizing:border-box;display:flex;align-items:center;justify-content:center;box-shadow:0 4px 14px rgba(25,35,56,.4)"><svg width="20" height="20" viewBox="0 0 24 24" fill="#00BF80" style="transform:rotate(${Math.round(heading)}deg)"><path d="M12 2 4 21l8-4 8 4z"/></svg></div>`,
    className: 'ax-pin',
    iconSize: [44, 44],
    iconAnchor: [22, 22],
  });

function View({ route, car }: { route: Route; car?: Point }) {
  const map = useMap();
  const driving = !!car;
  useEffect(() => {
    map.attributionControl?.setPrefix(false);
    const fit = () => !driving && map.fitBounds(L.latLngBounds(route.line), { padding: [36, 36], animate: false });
    fit();
    const ro = new ResizeObserver(() => {
      map.invalidateSize();
      fit();
    });
    ro.observe(map.getContainer());
    return () => ro.disconnect();
  }, [map, route, driving]);
  useEffect(() => {
    if (car) map.setView([car.lat, car.lng], Math.max(map.getZoom(), 16));
  }, [map, car?.lat, car?.lng]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

export function RouteMap({ route, stops, car, heading = 0, className }: { route: Route; stops: TripStop[]; car?: Point; heading?: number; className?: string }) {
  const end = route.line[route.line.length - 1];
  return (
    <div className={className} style={{ position: 'relative', isolation: 'isolate' }}>
      <MapContainer center={route.line[0]} zoom={13} zoomControl={false} scrollWheelZoom={!!car} className="h-full w-full">
        <TileLayer url="https://tile.openstreetmap.org/{z}/{x}/{y}.png" attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' maxZoom={19} />
        <View route={route} car={car} />
        <Polyline positions={route.line} pathOptions={{ color: '#FFFFFF', weight: 9 }} />
        <Polyline positions={route.line} pathOptions={{ color: '#007A55', weight: 5 }} />
        {!car && <Marker position={route.line[0]} icon={dot('A', '#192338', '#fff')} title="Start" alt="Start" />}
        {stops.map((s, i) => (
          <Marker key={s.station.id} position={[s.station.lat, s.station.lng]} icon={dot(String(i + 1), '#00BF80', '#192338')} title={`Stop ${i + 1}: ${s.station.name}`} alt={`Stop ${i + 1}: ${s.station.name}`} />
        ))}
        <Marker position={end} icon={dot(FLAG, '#192338', '#fff')} title="Destination" alt="Destination" />
        {car && <Marker position={[car.lat, car.lng]} icon={carIcon(heading)} title="Your car" alt="Your car" zIndexOffset={1000} />}
      </MapContainer>
    </div>
  );
}

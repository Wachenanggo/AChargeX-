/** Stations from open data that are not on AChargeX. Information only: no live status, and charging can never start there. */
import type { ConnectorType, Vehicle } from '@achargex/shared';
import data from '../external-stations.json';
import { distanceKm } from '../../lib/format';
import type { Filters } from './station-utils';

export interface ExternalStation {
  id: string;
  name: string;
  lat: number;
  lng: number;
  source: 'osm' | 'overture';
  /** OpenStreetMap object, such as node/123 */
  ref?: string;
  updated: string;
  operator?: string;
  connectors?: ConnectorType[];
  access?: 'customers';
}

export const EXTERNAL_STATIONS = data.stations as ExternalStation[];

/** Same search and filters as our stations. What the source does not say (price, power, live status) never matches. */
export function applyExternalFilters(list: ExternalStation[], f: Filters, vehicle: Vehicle | undefined, from: { lat: number; lng: number }) {
  if (f.availableOnly || f.minKw || f.maxPrice || f.dcOnly || f.open24h) return [];
  const q = f.q.trim().toLowerCase();
  return list
    .filter((s) => !q || `${s.name} ${s.operator ?? ''}`.toLowerCase().includes(q))
    .filter((s) => !f.types.length || s.connectors?.some((c) => f.types.includes(c)))
    .filter((s) => !f.myConnectors || !vehicle || s.connectors?.some((c) => vehicle.connectors.includes(c)))
    .map((s) => ({ s, distance: distanceKm(from, s) }))
    .sort((a, b) => a.distance - b.distance);
}

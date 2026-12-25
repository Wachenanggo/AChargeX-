/**
 * Stations that are not on AChargeX: from the directory (/api/directory), or from the copy built into the app when the
 * directory cannot answer or a source has not been imported yet. Information only: no live status, and no start.
 */
import { useEffect, useState } from 'react';
import type { ConnectorType, EvcsConnector, EvcsPublicPage, EvcsPublicSource, EvcsPublicStation, Vehicle } from '@achargex/shared';
import data from '../external-stations.json';
import openChargeMap from '../openchargemap-stations.json';
import { api } from '../../lib/api';
import { CHARGING_API_URL } from '../../lib/config';
import { distanceKm } from '../../lib/format';
import type { Filters } from './station-utils';

export type ExternalStation = Omit<EvcsPublicStation, 'confidence' | 'lat' | 'lng'> & { lat: number; lng: number; confidence?: number };

const CURRENT: Partial<Record<ConnectorType, 'AC' | 'DC'>> = { CCS1: 'DC', CCS2: 'DC', CHAdeMO: 'DC', Type1: 'AC', Type2: 'AC' };
type BuiltIn = { id: string; name: string; lat: number; lng: number; source: string; sourceUrl?: string; updated: string; operator?: string; address?: string; city?: string; province?: string; region?: string; operatingHours?: string; chargingPoints?: number; status?: string; connectors?: { type: string; current?: string; powerKw?: number; quantity?: number }[]; access?: string };

const PLUGS = ['CCS1', 'CCS2', 'CHAdeMO', 'Type1', 'Type2', 'GBT'];

/** The built-in copy (scripts/openchargemap.mts and scripts/external-stations.py). */
export const EXTERNAL_STATIONS: ExternalStation[] = [...(openChargeMap.stations as BuiltIn[]), ...(data.stations as BuiltIn[])].map(({ updated, connectors, access, status, ...s }) => ({
  ...s,
  externalId: s.id,
  sourceUpdatedAt: updated,
  connectors: (connectors ?? []).map((c): EvcsConnector => ({
    ...c,
    ...(PLUGS.includes(c.type) ? { type: c.type as ConnectorType } : { type: 'Other', raw: c.type }),
    current: CURRENT[c.type as ConnectorType] ?? (c.current as EvcsConnector['current']),
  })),
  access: access === 'customers' ? access : undefined,
  is24h: s.operatingHours === '24/7' || undefined,
  state: status === 'active' ? 'active' : 'unknown',
  verification: 'source_listed',
}));
export const BUILT_IN_SOURCES: EvcsPublicSource[] = [
  { id: 'openchargemap', name: 'Open Charge Map', attribution: 'Open Charge Map contributors (CC BY 4.0)', url: 'https://creativecommons.org/licenses/by/4.0/', imported: false },
  { id: 'osm', name: 'OpenStreetMap', attribution: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright', imported: false },
  { id: 'overture', name: 'Overture Maps', attribution: 'Overture Maps Foundation', url: 'https://docs.overturemaps.org/attribution/', imported: false },
];

export interface Directory {
  stations: ExternalStation[];
  sources: EvcsPublicSource[];
  /** The directory answered, so a report can be sent. */
  live: boolean;
}
export const BUILT_IN: Directory = { stations: EXTERNAL_STATIONS, sources: BUILT_IN_SOURCES, live: false };

/** The directory wins. The built-in copy fills in only for a source that is allowed and was never imported. */
export function mergeDirectory(pages: EvcsPublicPage[]): Directory {
  const sources = pages[0].sources;
  const waiting = new Set(sources.filter((s) => !s.imported).map((s) => s.id));
  const listed = pages.flatMap((p) => p.stations).filter((s): s is EvcsPublicStation & { lat: number; lng: number } => s.lat !== undefined && s.lng !== undefined);
  return { stations: [...listed, ...EXTERNAL_STATIONS.filter((s) => waiting.has(s.source))], sources, live: true };
}

let cached: Directory | undefined;
export function useDirectory(): Directory {
  const [dir, setDir] = useState<Directory>(cached ?? BUILT_IN);
  useEffect(() => {
    if (!CHARGING_API_URL) return; // the Node demo service has no directory
    const ctl = new AbortController();
    void (async () => {
      const pages: EvcsPublicPage[] = [];
      let next: string | undefined;
      do {
        const page: EvcsPublicPage = await api<EvcsPublicPage>('/api/directory' + (next ? `?after=${next}` : ''), { signal: ctl.signal });
        pages.push(page);
        next = page.next;
      } while (next && pages.length < 40);
      cached = mergeDirectory(pages);
      setDir(cached);
    })().catch(() => undefined); // the built-in copy stays
    return () => ctl.abort();
  }, []);
  return dir;
}

export const maxKw = (s: ExternalStation) => Math.max(0, ...s.connectors.map((c) => c.powerKw ?? 0));
export const operatorsOf = (list: ExternalStation[]) => [...new Set(list.map((s) => s.operator).filter((o): o is string => !!o))].sort((a, b) => a.localeCompare(b));

/** Same search and filters as our stations. What the source does not say (live status, price, often power) never matches. */
export function applyExternalFilters(list: ExternalStation[], f: Filters, vehicle: Vehicle | undefined, from: { lat: number; lng: number }) {
  if (f.availableOnly || f.maxPrice || f.kind === 'ours') return [];
  const q = f.q.trim().toLowerCase();
  return list
    .filter((s) => !q || [s.name, s.operator, s.address, s.city, s.province].join(' ').toLowerCase().includes(q))
    .filter((s) => f.kind === 'all' || (f.kind === 'verified') === (s.verification === 'operator_verified'))
    .filter((s) => !f.operator || s.operator === f.operator)
    .filter((s) => !f.current || s.connectors.some((c) => c.current === f.current))
    .filter((s) => !f.minKw || maxKw(s) >= f.minKw)
    .filter((s) => !f.open24h || s.is24h)
    .filter((s) => !f.types.length || s.connectors.some((c) => f.types.includes(c.type as ConnectorType)))
    .filter((s) => !f.myConnectors || !vehicle || s.connectors.some((c) => vehicle.connectors.includes(c.type as ConnectorType)))
    .map((s) => ({ s, distance: distanceKm(from, s) }))
    .sort((a, b) => a.distance - b.distance);
}

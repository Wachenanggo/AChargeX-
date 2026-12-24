import { ExternalLink, Navigation, Zap } from 'lucide-react';
import { CONNECTOR_LABEL } from '@achargex/shared';
import { cx, directionsUrl, fmtKm } from '../../lib/format';
import type { ExternalStation } from './external-stations';

const SOURCE = {
  osm: { name: 'OpenStreetMap', url: (s: ExternalStation) => `https://www.openstreetmap.org/${s.ref}` },
  overture: { name: 'Overture Maps', url: () => 'https://docs.overturemaps.org/attribution/' },
};

/** A station that is not on AChargeX: where it is and who says so. No price, live status or start. */
export function ExternalStationCard({ station, distance, onSelect, selected }: { station: ExternalStation; distance: number; onSelect?: () => void; selected?: boolean }) {
  const src = SOURCE[station.source];
  const head = (
    <>
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px] border border-ax-navy bg-white">
        <Zap className="h-[22px] w-[22px] text-ax-navy" aria-hidden />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[16px] font-bold">{station.name}</span>
        <span className="flex min-w-0 text-[13px] text-ax-muted">
          {station.operator && <span className="truncate">{station.operator}</span>}
          <span className="shrink-0 whitespace-pre">{station.operator ? ' · ' : ''}{fmtKm(distance)}</span>
        </span>
      </span>
      <span className="shrink-0 self-start rounded-md bg-ax-surface px-1.5 py-1 text-[11px] font-semibold text-ax-navy">Not on AChargeX</span>
    </>
  );
  return (
    <article className={cx('rounded-[20px] border bg-white p-4', selected ? 'border-ax-navy ring-2 ring-ax-navy/20' : 'border-ax-border')}>
      {onSelect ? (
        <button type="button" onClick={onSelect} aria-pressed={selected} className="flex w-full items-start gap-3 text-left">{head}</button>
      ) : (
        <div className="flex items-start gap-3">{head}</div>
      )}
      <p className="mt-3 text-[13px]">
        {station.connectors ? station.connectors.map((c) => CONNECTOR_LABEL[c]).join(' / ') : 'Connector types not listed'}
        {station.access === 'customers' ? ' · customers only' : ''}
      </p>
      <div className="mt-2 flex items-center justify-between gap-3 border-t border-ax-border pt-2">
        <a href={src.url(station)} target="_blank" rel="noreferrer" className="inline-flex min-h-[44px] items-center gap-1 text-[12px] text-ax-muted underline">
          {src.name}, updated {station.updated.slice(0, 4)}
          <ExternalLink className="h-3 w-3 shrink-0" aria-hidden />
        </a>
        <a href={directionsUrl(station.lat, station.lng)} target="_blank" rel="noreferrer" className="inline-flex min-h-[44px] items-center gap-2 rounded-full border border-ax-border px-4 text-[13px] font-semibold">
          <Navigation className="h-4 w-4" aria-hidden />
          Directions
        </a>
      </div>
    </article>
  );
}

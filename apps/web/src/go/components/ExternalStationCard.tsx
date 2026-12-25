import { BadgeCheck, ExternalLink, Flag, Navigation, Zap } from 'lucide-react';
import { CONNECTOR_LABEL, type ConnectorType, type EvcsConnector } from '@achargex/shared';
import { cx, directionsUrl, fmtKm } from '../../lib/format';
import { savedKey } from '../saved';
import { SaveButton } from './SaveButton';
import type { ExternalStation } from './external-stations';

const plug = (c: EvcsConnector) =>
  [c.quantity && `${c.quantity}×`, c.type === 'BatterySwap' ? 'Battery swap' : c.type === 'Other' ? (c.raw ?? 'Other plug') : CONNECTOR_LABEL[c.type as ConnectorType], c.powerKw && `${c.powerKw} kW`].filter(Boolean).join(' ');

/** A station that is not on AChargeX: where it is and who says so. No live status and no start. */
export function ExternalStationCard({ station, sourceName, distance, onSelect, selected, onReport }: { station: ExternalStation; sourceName: string; distance: number; onSelect?: () => void; selected?: boolean; onReport?: () => void }) {
  const verified = station.verification === 'operator_verified';
  const operator = station.operator && !station.name.includes(station.operator) ? station.operator : undefined;
  const place = [station.address, station.city].filter(Boolean).join(', ');
  const more = [station.operatingHours, station.access === 'customers' && 'customers only', station.pricing].filter(Boolean).join(' · ');
  const source = `${sourceName}${station.sourceUpdatedAt ? `, updated ${station.sourceUpdatedAt.slice(0, 4)}` : ''}`;
  const head = (
    <>
      <span className={cx('flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px] border bg-white', verified ? 'border-ax-green-text' : 'border-ax-navy')}>
        <Zap className={cx('h-[22px] w-[22px]', verified ? 'text-ax-green-text' : 'text-ax-navy')} aria-hidden />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="line-clamp-2 text-[16px] font-bold leading-snug">{station.name}</span>
        <span className="flex min-w-0 text-[13px] text-ax-muted">
          {operator && <span className="truncate">{operator}</span>}
          <span className="shrink-0 whitespace-pre">{operator ? ' · ' : ''}{fmtKm(distance)}</span>
        </span>
        {place && <span className="line-clamp-2 text-[13px] text-ax-muted">{place}</span>}
        <span className="mt-1 self-start rounded-md bg-ax-surface px-1.5 py-1 text-[11px] font-semibold text-ax-navy">Not on AChargeX</span>
      </span>
    </>
  );
  return (
    <article className={cx('rounded-[20px] border bg-white p-4', selected ? 'border-ax-navy ring-2 ring-ax-navy/20' : 'border-ax-border')}>
      <div className="flex items-start gap-2">
        {onSelect ? (
          <button type="button" onClick={onSelect} aria-pressed={selected} className="flex min-w-0 flex-1 items-start gap-3 text-left">{head}</button>
        ) : (
          <div className="flex min-w-0 flex-1 items-start gap-3">{head}</div>
        )}
        <SaveButton id={savedKey.external(station)} name={station.name} />
      </div>
      <p className="mt-3 text-[13px]">{station.connectors.length ? station.connectors.map(plug).join(' / ') : 'Connector types not listed'}</p>
      {more && <p className="mt-1 break-words text-[13px] text-ax-muted">{more}</p>}
      {verified && (
        <p className="mt-1 flex items-center gap-1 text-[13px] font-semibold text-ax-green-text">
          <BadgeCheck className="h-4 w-4 shrink-0" aria-hidden />
          Details confirmed by the operator
        </p>
      )}
      <div className="mt-2 flex items-center justify-between gap-3 border-t border-ax-border pt-2">
        <span className="flex min-w-0 flex-col text-[12px] text-ax-muted">
          {station.sourceUrl ? (
            <a href={station.sourceUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-[44px] items-center gap-1 underline">
              {source}
              <ExternalLink className="h-3 w-3 shrink-0" aria-hidden />
            </a>
          ) : (
            <span className="flex min-h-[44px] items-center">{source}</span>
          )}
          {onReport && (
            <button type="button" onClick={onReport} className="-mt-1 inline-flex min-h-[44px] items-center gap-1 text-left underline">
              <Flag className="h-3 w-3 shrink-0" aria-hidden />
              Report wrong information
            </button>
          )}
        </span>
        <a href={directionsUrl(station.lat, station.lng)} target="_blank" rel="noreferrer" className="inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-full border border-ax-border px-4 text-[13px] font-semibold">
          <Navigation className="h-4 w-4" aria-hidden />
          Directions
        </a>
      </div>
    </article>
  );
}

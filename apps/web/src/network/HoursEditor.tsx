import { formatOpeningHours, parseOpeningHours, validRange, type OpeningHours, type TimeRange } from '@achargex/shared';
import { Segmented } from '../ui';

export interface Hours {
  is24h: boolean;
  openingHours: string;
}
const DAY: TimeRange = { open: '08:00', close: '21:00' };
type Mode = 'always' | 'daily' | 'split';

export const hoursValid = (h: Hours) => h.is24h || !!parseOpeningHours(h.openingHours);

/** Opening hours as fields, saved as the standard text of packages/shared/src/opening-hours.ts. */
export function HoursEditor({ value, onChange }: { value: Hours; onChange: (h: Hours) => void }) {
  const parsed = parseOpeningHours(value.openingHours);
  const mode: Mode = value.is24h ? 'always' : (parsed?.kind ?? 'daily');
  const set = (h: OpeningHours) => onChange({ is24h: false, openingHours: formatOpeningHours(h) });
  const first = (parsed?.kind === 'daily' ? parsed.every : (parsed?.weekdays ?? parsed?.weekend)) ?? DAY;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <span className="text-[13px] font-semibold">Operating hours</span>
      <Segmented<Mode>
        label="Operating hours"
        value={mode}
        onChange={(m) => (m === 'always' ? onChange({ ...value, is24h: true }) : set(m === 'daily' ? { kind: 'daily', every: first } : { kind: 'split', weekdays: first, weekend: first }))}
        options={[{ value: 'always', label: '24 hours' }, { value: 'daily', label: 'Daily' }, { value: 'split', label: 'Weekends differ' }]}
      />
      {mode === 'daily' && <Range name="Every day" value={parsed?.kind === 'daily' ? parsed.every : DAY} onChange={(r) => r && set({ kind: 'daily', every: r })} />}
      {mode === 'split' && parsed?.kind === 'split' && (
        <>
          <Range name="Monday to Friday" closable value={parsed.weekdays} onChange={(r) => set({ ...parsed, weekdays: r })} />
          <Range name="Saturday and Sunday" closable value={parsed.weekend} onChange={(r) => set({ ...parsed, weekend: r })} />
        </>
      )}
      {!value.is24h && !parsed && <p className="text-[13px] text-ax-muted">Now saved as “{value.openingHours}”. Choose times to replace it.</p>}
    </div>
  );
}

function Range({ name, value, closable, onChange }: { name: string; value: TimeRange | null; closable?: boolean; onChange: (r: TimeRange | null) => void }) {
  // A half-typed or equal time is not saved; the field goes back to the last valid one.
  const change = (r: TimeRange) => validRange(r) && onChange(r);
  const field = 'num h-11 min-w-0 flex-1 rounded-[12px] border border-ax-border bg-white px-3 text-[14px]';
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1 text-[13px] text-ax-muted">{name}</legend>
      <div className="flex flex-wrap items-center gap-2">
        {value && (
          <div className="flex min-w-0 flex-1 basis-56 items-center gap-2">
            <input type="time" className={field} aria-label={`${name}: opens`} value={value.open} onChange={(e) => change({ ...value, open: e.target.value })} />
            <span className="text-ax-muted" aria-hidden>–</span>
            <input type="time" className={field} aria-label={`${name}: closes`} value={value.close} onChange={(e) => change({ ...value, close: e.target.value })} />
          </div>
        )}
        {closable && (
          <label className="flex h-11 items-center gap-2 text-[14px]">
            <input type="checkbox" className="h-5 w-5 accent-ax-navy" checked={!value} onChange={(e) => onChange(e.target.checked ? null : DAY)} /> Closed
          </label>
        )}
      </div>
      {value && value.close < value.open && value.close !== '00:00' && <p className="mt-1 text-[12px] text-ax-muted">Closes the next day.</p>}
    </fieldset>
  );
}

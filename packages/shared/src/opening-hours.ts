/**
 * Opening hours are stored as short text (60 characters at most, both backends). This is its one standard form:
 *   "8:00 AM – 9:00 PM"                                   every day
 *   "Mon–Fri 8:00 AM – 9:00 PM; Sat–Sun closed"           weekdays and weekends apart
 * Older text that does not match stays as it is, and nothing is concluded from it.
 */
export interface TimeRange {
  /** "HH:MM", 24-hour clock. A closing time at or before opening means the next day. */
  open: string;
  close: string;
}
export type OpeningHours = { kind: 'daily'; every: TimeRange } | { kind: 'split'; weekdays: TimeRange | null; weekend: TimeRange | null };

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;
const T = '(\\d{1,2}):([0-5]\\d) (AM|PM)';
const RANGE = new RegExp(`^${T} – ${T}$`);

export const validRange = (r: TimeRange) => CLOCK.test(r.open) && CLOCK.test(r.close) && r.open !== r.close;

function clock12(t: string): string {
  const [h, m] = t.split(':');
  return `${Number(h) % 12 || 12}:${m} ${Number(h) < 12 ? 'AM' : 'PM'}`;
}
const rangeText = (r: TimeRange | null) => (r ? `${clock12(r.open)} – ${clock12(r.close)}` : 'closed');

export function formatOpeningHours(h: OpeningHours): string {
  return h.kind === 'daily' ? rangeText(h.every) : `Mon–Fri ${rangeText(h.weekdays)}; Sat–Sun ${rangeText(h.weekend)}`;
}

function parseRange(text: string): TimeRange | null | undefined {
  if (text === 'closed') return null;
  const m = RANGE.exec(text);
  if (!m) return undefined;
  const to24 = (h: string, min: string, half: string) => {
    const n = Number(h);
    return n >= 1 && n <= 12 ? `${String((n % 12) + (half === 'PM' ? 12 : 0)).padStart(2, '0')}:${min}` : '';
  };
  const r = { open: to24(m[1], m[2], m[3]), close: to24(m[4], m[5], m[6]) };
  return validRange(r) ? r : undefined;
}

export function parseOpeningHours(text: string): OpeningHours | undefined {
  const split = /^Mon–Fri ([^;]+); Sat–Sun ([^;]+)$/.exec(text);
  if (split) {
    const weekdays = parseRange(split[1]);
    const weekend = parseRange(split[2]);
    return weekdays === undefined || weekend === undefined ? undefined : { kind: 'split', weekdays, weekend };
  }
  const every = parseRange(text);
  return every ? { kind: 'daily', every } : undefined;
}

/** Whether a station is open at `at` in the Philippines (UTC+8, no summer time). Undefined when its text cannot be read. */
export function isOpenAt(station: { openingHours: string; is24h: boolean }, at: Date): boolean | undefined {
  if (station.is24h) return true;
  const h = parseOpeningHours(station.openingHours);
  if (!h) return undefined;
  const manila = new Date(at.getTime() + 8 * 3600_000);
  const now = manila.toISOString().slice(11, 16);
  const rangeOn = (day: number) => (h.kind === 'daily' ? h.every : day === 0 || day === 6 ? h.weekend : h.weekdays);
  const today = rangeOn(manila.getUTCDay());
  const yesterday = rangeOn((manila.getUTCDay() + 6) % 7);
  if (yesterday && yesterday.close < yesterday.open && now < yesterday.close) return true;
  if (!today || now < today.open) return false;
  return today.close < today.open || now < today.close;
}

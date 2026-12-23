import { describe, expect, it } from 'vitest';
import { formatOpeningHours, isOpenAt, parseOpeningHours, type OpeningHours } from './opening-hours';
import { buildDemoNetwork } from './demo-data';

const day = { open: '08:00', close: '21:00' };
/** A time in Manila; 2026-12-21 is a Monday. */
const at = (local: string) => new Date(`${local}:00+08:00`);
const open = (openingHours: string, local: string) => isOpenAt({ openingHours, is24h: false }, at(local));

describe('opening hours', () => {
  it('writes and reads back every form, within 60 characters', () => {
    const cases: [OpeningHours, string][] = [
      [{ kind: 'daily', every: day }, '8:00 AM – 9:00 PM'],
      [{ kind: 'daily', every: { open: '00:00', close: '12:30' } }, '12:00 AM – 12:30 PM'],
      [{ kind: 'split', weekdays: day, weekend: null }, 'Mon–Fri 8:00 AM – 9:00 PM; Sat–Sun closed'],
      [{ kind: 'split', weekdays: { open: '10:30', close: '22:30' }, weekend: { open: '11:30', close: '23:30' } }, 'Mon–Fri 10:30 AM – 10:30 PM; Sat–Sun 11:30 AM – 11:30 PM'],
    ];
    for (const [h, text] of cases) {
      expect(formatOpeningHours(h)).toBe(text);
      expect(parseOpeningHours(text)).toEqual(h);
      expect(text.length).toBeLessThanOrEqual(60);
    }
  });

  it('concludes nothing from other text', () => {
    for (const t of ['By appointment', '8-9', '13:00 AM – 9:00 PM', '8:00 AM – 8:00 AM', 'closed', '', 'Mon–Fri closed; Sat–Sun closed; Sat–Sun closed']) expect(open(t, '2026-12-21T12:00')).toBeUndefined();
  });

  it('uses Philippine time, whatever the device is set to', () => {
    expect(open('8:00 AM – 9:00 PM', '2026-12-21T07:59')).toBe(false);
    expect(open('8:00 AM – 9:00 PM', '2026-12-21T08:00')).toBe(true);
    expect(open('8:00 AM – 9:00 PM', '2026-12-21T21:00')).toBe(false);
    expect(isOpenAt({ openingHours: 'Open 24 hours', is24h: true }, at('2026-12-21T03:00'))).toBe(true);
  });

  it('can read the hours of every DEMO station', () => {
    for (const s of buildDemoNetwork()) expect(isOpenAt(s, new Date()), s.openingHours).toBeDefined();
  });

  it('handles midnight, nights and weekends', () => {
    expect(open('6:00 AM – 12:00 AM', '2026-12-21T23:59')).toBe(true);
    expect(open('6:00 AM – 12:00 AM', '2026-12-22T00:00')).toBe(false);
    const nights = 'Mon–Fri 6:00 PM – 2:00 AM; Sat–Sun closed';
    expect(open(nights, '2026-12-26T01:59')).toBe(true); // Saturday, still Friday night
    expect(open(nights, '2026-12-26T02:00')).toBe(false);
    expect(open(nights, '2026-12-26T19:00')).toBe(false);
    expect(open(nights, '2026-12-21T01:00')).toBe(false); // Monday, after a closed Sunday
  });
});

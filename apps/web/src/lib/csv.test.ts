import { describe, expect, it } from 'vitest';
import { csvCell, manilaStamp, toCsv } from './csv';

describe('csv', () => {
  it('quotes and escapes', () => {
    expect(csvCell('a"b,c')).toBe('"a""b,c"');
    expect(csvCell(null)).toBe('""');
    expect(csvCell(12.5)).toBe('"12.5"');
  });
  it('neutralises formulas', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('+1')).toBe(`"'+1"`);
    expect(csvCell('-5')).toBe(`"'-5"`);
    expect(csvCell('@SUM')).toBe(`"'@SUM"`);
  });
  it('builds a BOM-prefixed CRLF file', () => {
    expect(toCsv(['a', 'b'], [[1, '₱']])).toBe('\uFEFF"a","b"\r\n"1","₱"\r\n');
  });
  it('uses Manila time', () => {
    expect(manilaStamp('2026-12-18T16:30:00Z')).toBe('2026-12-19 00:30');
    expect(manilaStamp(null)).toBe('');
  });
});

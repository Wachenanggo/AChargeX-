import { describe, expect, it } from 'vitest';
import { formatPhMobile, normalizePhMobile } from './phone';

describe('normalizePhMobile', () => {
  it('accepts common PH formats', () => {
    for (const v of ['09171234567', '0917-123-4567', '+63 917 123 4567', '639171234567', '9171234567', '(0917) 123.4567']) {
      expect(normalizePhMobile(v)).toBe('+639171234567');
    }
  });
  it('refuses landlines, foreign and malformed numbers', () => {
    for (const v of ['', '0282345678', '+6328234567', '+1 917 123 4567', '0917123456', '091712345678', '0917abc4567', '+9171234567', '0'.repeat(30)]) {
      expect(normalizePhMobile(v)).toBeNull();
    }
  });
  it('formats for display', () => {
    expect(formatPhMobile('+639171234567')).toBe('+63 917 123 4567');
  });
});

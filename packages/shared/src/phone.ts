/**
 * Philippine mobile numbers. Accepts 09XXXXXXXXX, 9XXXXXXXXX, 639XXXXXXXXX and +639XXXXXXXXX with
 * spaces, dashes, dots or brackets, and returns E.164 (+639XXXXXXXXX), or null when it is not a PH
 * mobile number. The database applies the same rule (check constraint, migration 0020).
 */
export const PH_MOBILE_E164 = /^\+639\d{9}$/;

export function normalizePhMobile(input: string): string | null {
  const raw = input.trim();
  if (!raw || raw.length > 24 || !/^[+\d\s().-]+$/.test(raw)) return null;
  const digits = raw.replace(/\D/g, '');
  let national: string;
  if (/^639\d{9}$/.test(digits)) national = digits.slice(2);
  else if (/^09\d{9}$/.test(digits)) national = digits.slice(1);
  else if (/^9\d{9}$/.test(digits) && !raw.startsWith('+')) national = digits;
  else return null;
  return `+63${national}`;
}

/** Display form: +63 917 123 4567 */
export function formatPhMobile(e164: string): string {
  return PH_MOBILE_E164.test(e164) ? `+63 ${e164.slice(3, 6)} ${e164.slice(6, 9)} ${e164.slice(9)}` : e164;
}

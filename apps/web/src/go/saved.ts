/** Saved stations, kept on this device only (AX-GO-008). */
import { useSyncExternalStore } from 'react';

const KEY = 'ax.saved-stations';
const listeners = new Set<() => void>();
let raw: string | null | undefined;
let value: ReadonlySet<string> = new Set();

function get(): ReadonlySet<string> {
  let now: string | null = null;
  try {
    now = localStorage.getItem(KEY);
  } catch {
    return value;
  }
  if (now !== raw) {
    raw = now;
    try {
      const v = JSON.parse(now ?? '[]') as unknown;
      value = new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    } catch {
      value = new Set();
    }
  }
  return value;
}
export function toggleSaved(key: string) {
  const next = new Set(get());
  if (!next.delete(key)) next.add(key);
  try {
    localStorage.setItem(KEY, JSON.stringify([...next]));
  } catch {
    value = next; // private mode: kept until the page closes
  }
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  window.addEventListener('storage', l);
  return () => {
    listeners.delete(l);
    window.removeEventListener('storage', l);
  };
};
export const useSaved = () => useSyncExternalStore(subscribe, get);

export const savedKey = {
  ours: (s: { id: string }) => `ax:${s.id}`,
  /** The id at the source: it stays the same when the directory is imported again. */
  external: (s: { source: string; externalId?: string; id: string }) => `${s.source}:${s.externalId ?? s.id}`,
};

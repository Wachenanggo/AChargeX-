/**
 * Live updates with typed subscribers.
 * - Node backend: one shared Server-Sent Events connection carrying full objects.
 * - Cloudflare backend (VITE_CHARGING_API_URL + Supabase): Supabase Realtime Postgres Changes
 *   (migration 0010, ADR-003). Realtime applies the subscriber's RLS to every change; each change is
 *   only a `changed` signal (table and keys) and pages reload through the Worker, so the browser
 *   never shows a pushed row as data.
 */
import { useEffect, useRef } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import type { StationWithDetail, Connector, Charger, ChargingSession, PaymentTransaction, CommandResult, Alert, OcppLogEntry, Vehicle } from '@achargex/shared';
import { eventsUrl } from './api';
import { CHARGING_API_URL } from './config';
import { supabase } from './supabase';

/** Tables published to Realtime by migration 0010. */
export const LIVE_TABLES = ['stations', 'chargers', 'connectors', 'charging_sessions', 'payment_transactions', 'alerts'] as const;
export type LiveTable = (typeof LIVE_TABLES)[number];

export type LiveEvent =
  | { type: 'station'; station: StationWithDetail }
  | { type: 'connector'; stationId: string; connector: Connector }
  | { type: 'charger'; stationId: string; charger: Charger }
  | { type: 'session'; session: ChargingSession }
  | { type: 'payment'; payment: PaymentTransaction }
  | { type: 'command'; command: CommandResult }
  | { type: 'alert'; alert: Alert }
  | { type: 'log'; entry: OcppLogEntry }
  | { type: 'vehicles'; userId: string; vehicles: Vehicle[] }
  /** Cloudflare backend: a row this user may read changed; reload it from the API. */
  | { type: 'changed'; table: LiveTable; id?: string; stationId?: string; userId?: string; sessionId?: string };

type Sub = (e: LiveEvent) => void;
const subs = new Set<Sub>();
const emit = (e: LiveEvent) => {
  for (const s of subs) s(e);
};

/** True when live updates come from Supabase Realtime instead of the Node event stream. */
export const REALTIME_LIVE = !!CHARGING_API_URL && !!supabase;

// ---- Node: Server-Sent Events ----
let es: EventSource | null = null;
let key = '';
let withLog = false;

async function connectSse() {
  const url = await eventsUrl(withLog);
  if (es && url === key) return;
  es?.close();
  key = url;
  es = new EventSource(url);
  es.onmessage = (m) => {
    try {
      emit(JSON.parse(m.data) as LiveEvent);
    } catch {
      /* ignore */
    }
  };
}

// ---- Cloudflare: Supabase Realtime ----
let channel: RealtimeChannel | null = null;

const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

function connectRealtime() {
  if (channel || !supabase) return;
  let ch = supabase.channel('ax-live');
  for (const table of LIVE_TABLES) {
    ch = ch.on('postgres_changes', { event: '*', schema: 'public', table }, (p) => {
      const row = (p.new && Object.keys(p.new).length ? p.new : p.old) as Record<string, unknown>;
      emit({ type: 'changed', table, id: str(row.id), stationId: str(row.station_id), userId: str(row.user_id), sessionId: str(row.session_id) });
    });
  }
  channel = ch.subscribe();
}

function disconnect() {
  es?.close();
  es = null;
  key = '';
  withLog = false;
  if (channel && supabase) void supabase.removeChannel(channel);
  channel = null;
}

function connect() {
  if (REALTIME_LIVE) connectRealtime();
  else void connectSse();
}

/** Reconnect (e.g. after role/sign-in changes, so the new token's RLS applies). */
export function reconnectLive() {
  key = '';
  if (REALTIME_LIVE && channel && supabase) {
    void supabase.removeChannel(channel);
    channel = null;
  }
  if (subs.size) connect();
}

export function useLive(handler: Sub, opts: { log?: boolean } = {}) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const s: Sub = (e) => ref.current(e);
    subs.add(s);
    if (opts.log && !withLog && !REALTIME_LIVE) {
      withLog = true;
      key = '';
    }
    connect();
    return () => {
      subs.delete(s);
      if (!subs.size) disconnect();
    };
  }, [opts.log]);
}

/**
 * Cloudflare backend: call `reload` (at most once a second) when a row in `tables` changes and
 * `match` accepts it. No effect on the Node backend, whose events carry the data itself.
 */
export function useRefreshOn(tables: readonly LiveTable[], reload: () => void, match?: (e: Extract<LiveEvent, { type: 'changed' }>) => boolean) {
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  const last = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  useLive((e) => {
    if (e.type !== 'changed' || !tables.includes(e.table) || (match && !match(e))) return;
    const wait = 1000 - (Date.now() - last.current);
    if (wait <= 0) {
      last.current = Date.now();
      reloadRef.current();
    } else if (!timer.current) {
      timer.current = setTimeout(() => {
        timer.current = undefined;
        last.current = Date.now();
        reloadRef.current();
      }, wait);
    }
  });
}

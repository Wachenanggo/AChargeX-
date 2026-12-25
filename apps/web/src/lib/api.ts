import { API_URL, CHARGING_API_URL, CONTROL_API_ON_WORKER, OWNER_API_ON_WORKER } from './config';
import { supabase } from './supabase';
import type { Role } from '@achargex/shared';

/** Demo role used in DEMO mode only (set by AuthProvider). */
let demoRole: Role = 'guest';
export function setDemoRole(r: Role) {
  demoRole = r;
}

/** Demo staff token (from POST /api/demo/unlock). Lets staff demo roles through the server's lock. */
const STAFF_TOKEN_KEY = 'ax.demoStaffToken';
export function getDemoStaffToken(): string | null {
  try {
    const t = localStorage.getItem(STAFF_TOKEN_KEY);
    if (!t) return null;
    if (Number(t.split('.')[0]) <= Date.now()) {
      localStorage.removeItem(STAFF_TOKEN_KEY);
      return null;
    }
    return t;
  } catch {
    return null;
  }
}
export function setDemoStaffToken(t: string | null) {
  try {
    if (t) localStorage.setItem(STAFF_TOKEN_KEY, t);
    else localStorage.removeItem(STAFF_TOKEN_KEY);
  } catch {
    /* storage unavailable */
  }
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export class OfflineError extends Error {
  constructor() {
    super('The AChargeX service is unreachable.');
  }
}

async function authHeaders(): Promise<Record<string, string>> {
  if (supabase) {
    const { data } = await supabase.auth.getSession();
    const t = data.session?.access_token;
    if (t) return { Authorization: `Bearer ${t}` };
  }
  const staff = getDemoStaffToken();
  return staff ? { 'x-demo-role': demoRole, 'x-demo-token': staff } : { 'x-demo-role': demoRole };
}

/** Customer charging calls the Worker serves (see apps/ocpp-worker/src/customer-api.ts). */
const WORKER_GET = /^\/api\/(config|directory|stations|stations\/[^/?]+|sessions|sessions\/[^/?]+|payments|refund-claims|vehicles|id-tags|reservations|notifications|account\/deletion|profile)$/;
const WORKER_POST = /^\/api\/(directory\/reports|account\/deletion|notifications\/read|notifications\/preferences|sessions|sessions\/[^/?]+\/stop|vehicles|id-tags|reservations|reservations\/[^/?]+\/cancel)$/;
/** The driver's garage (migration 0011). */
const WORKER_VEHICLE = /^\/api\/(vehicles|id-tags)\/[^/?]+$/;
/** Owner (Network) calls the Worker serves when OWNER_API_ON_WORKER (see apps/ocpp-worker/src/owner-api.ts). */
const OWNER_GET = /^\/api\/(owner\/[^?]+|network\/[^/?]+|stations\/[^/?]+\/qr|stations\/[^/?]+\/chargers\/[^/?]+\/connection|qr\/[^/?]+|admin\/owner-applications)$/;
const OWNER_POST =
  /^\/api\/(owner\/apply|stations|stations\/[^/?]+\/(status|qr)|stations\/[^/?]+\/chargers\/[^/?]+\/(rotate-password|commission|availability)|qr\/[^/?]+\/revoke|admin\/owner-applications\/[^/?]+)$/;
const OWNER_PATCH = /^\/api\/stations\/[^/?]+$/;
/** Operator console calls the Worker serves when CONTROL_API_ON_WORKER (see apps/ocpp-worker/src/operator-api.ts). */
const CONTROL = /^\/api\/control\/[^?]+$/;
/** Staff station review and commissioning: owner-api.ts routes, called from the Control console. */
const CONTROL_STATION_POST = /^\/api\/stations\/[^/?]+\/(status|chargers\/[^/?]+\/commission)$/;

/** Which backend serves this call: the Worker when VITE_CHARGING_API_URL is set and it handles the path. */
export function apiBase(path: string, method = 'GET'): string {
  if (!CHARGING_API_URL) return API_URL;
  const [p, qs = ''] = path.split('?');
  const m = method.toUpperCase();
  if (m === 'GET' && WORKER_GET.test(p) && !new URLSearchParams(qs).has('scope')) return CHARGING_API_URL;
  if (m === 'POST' && WORKER_POST.test(p)) return CHARGING_API_URL;
  if ((m === 'PATCH' || m === 'DELETE') && WORKER_VEHICLE.test(p)) return CHARGING_API_URL;
  if (m === 'PATCH' && p === '/api/profile') return CHARGING_API_URL;
  if (OWNER_API_ON_WORKER) {
    const scope = new URLSearchParams(qs).get('scope');
    if (m === 'GET' && (OWNER_GET.test(p) || (p === '/api/stations' && scope === 'mine'))) return CHARGING_API_URL;
    if (m === 'POST' && OWNER_POST.test(p)) return CHARGING_API_URL;
    if (m === 'PATCH' && OWNER_PATCH.test(p)) return CHARGING_API_URL;
  }
  if (CONTROL_API_ON_WORKER) {
    if ((m === 'GET' || m === 'POST') && CONTROL.test(p)) return CHARGING_API_URL;
    if (m === 'GET' && p === '/api/stations' && new URLSearchParams(qs).get('scope') === 'all') return CHARGING_API_URL;
    if (m === 'POST' && CONTROL_STATION_POST.test(p)) return CHARGING_API_URL;
  }
  return API_URL;
}

export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(apiBase(path, init.method) + path, {
      method: init.method ?? 'GET',
      headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: init.signal,
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new OfflineError();
  }
  const ct = res.headers.get('content-type') ?? '';
  if (!ct.includes('application/json')) {
    // e.g. static host returned index.html because no API is deployed
    throw new OfflineError();
  }
  const data = await res.json();
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? `Request failed (${res.status})`);
  return data as T;
}

/** A file from the API, saved by the browser under the given name. */
export async function apiFile(path: string, name: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(apiBase(path) + path, { headers: await authHeaders() });
  } catch {
    throw new OfflineError();
  }
  if (!res.ok) throw new ApiError(res.status, ((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Request failed (${res.status})`);
  const url = URL.createObjectURL(new Blob([await res.arrayBuffer()], { type: 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function eventsUrl(withLog = false): Promise<string> {
  const qs = new URLSearchParams();
  if (supabase) {
    const { data } = await supabase.auth.getSession();
    if (data.session?.access_token) qs.set('token', data.session.access_token);
  }
  if (!qs.has('token')) {
    qs.set('role', demoRole);
    const staff = getDemoStaffToken();
    if (staff) qs.set('demo_token', staff);
  }
  if (withLog) qs.set('log', '1');
  return `${API_URL}/api/events?${qs}`;
}

export function idempotencyKey(): string {
  const a = new Uint8Array(12);
  crypto.getRandomValues(a);
  return 'ik_' + Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

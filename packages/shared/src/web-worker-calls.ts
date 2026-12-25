/**
 * Every API call the web app (Go, Network, Control) makes that the Cloudflare Worker serves when
 * VITE_CHARGING_API_URL, VITE_OWNER_API_ON_WORKER and VITE_CONTROL_API_ON_WORKER are all set.
 *
 * Checked three ways:
 * - apps/web/src/lib/worker-contract.test.ts: the web source makes exactly these calls (plus NODE_ONLY_CALLS),
 *   and apiBase() sends each of them to the Worker;
 * - apps/ocpp-worker/test/registry/web-contract.test.ts: the Worker router handles each one (never the
 *   router's own 404 "Not found.");
 * - scripts/verify-worker-routes.mts: the same against a deployed Worker (public calls answer, signed-in
 *   calls are refused with 401 without a session).
 *
 * `path` uses ":name" placeholders; `sample` is a concrete path with well-formed ids.
 */
export interface WebWorkerCall {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  sample: string;
  app: 'go' | 'network' | 'control';
  /** public: no session needed (anon); user: needs a signed-in Supabase session (role checked in SQL). */
  access: 'public' | 'user';
}

const U = '00000000-0000-4000-8000-000000000001';
const ST = 'STN-CONTRACT-1';
const CH = 'CF-TEST-CONTRACT';
const QR = 'AbCdEfGhIjKlMnOpQrSt';

const c = (method: WebWorkerCall['method'], path: string, app: WebWorkerCall['app'], access: WebWorkerCall['access'] = 'user'): WebWorkerCall => ({
  method,
  path,
  app,
  access,
  sample: path
    .replace(':station', ST)
    .replace(':charger', CH)
    .replace(':identity', CH)
    .replace(':qr', QR)
    .replace(/:[a-z]+/g, U),
});

export const WEB_WORKER_CALLS: readonly WebWorkerCall[] = [
  // Go (driver)
  c('GET', '/api/config', 'go', 'public'),
  c('GET', '/api/stations', 'go', 'public'),
  c('GET', '/api/directory', 'go', 'public'),
  c('POST', '/api/directory/reports', 'go'),
  c('GET', '/api/stations/:station', 'go', 'public'),
  c('GET', '/api/qr/:qr', 'go', 'public'),
  c('GET', '/api/sessions', 'go'),
  c('POST', '/api/sessions', 'go'),
  c('GET', '/api/sessions/:id', 'go'),
  c('POST', '/api/sessions/:id/stop', 'go'),
  c('GET', '/api/payments', 'go'),
  c('GET', '/api/refund-claims', 'go'),
  c('GET', '/api/vehicles', 'go'),
  c('POST', '/api/vehicles', 'go'),
  c('PATCH', '/api/vehicles/:id', 'go'),
  c('DELETE', '/api/vehicles/:id', 'go'),
  c('GET', '/api/id-tags', 'go'),
  c('POST', '/api/id-tags', 'go'),
  c('PATCH', '/api/id-tags/:id', 'go'),
  c('DELETE', '/api/id-tags/:id', 'go'),
  c('GET', '/api/reservations', 'go'),
  c('POST', '/api/reservations', 'go'),
  c('POST', '/api/reservations/:id/cancel', 'go'),
  c('GET', '/api/notifications', 'go'),
  c('POST', '/api/notifications/read', 'go'),
  c('POST', '/api/notifications/preferences', 'go'),
  c('GET', '/api/account/deletion', 'go'),
  c('POST', '/api/account/deletion', 'go'),
  c('GET', '/api/profile', 'go'),
  c('PATCH', '/api/profile', 'go'),
  // Network (owner)
  c('GET', '/api/owner/earnings', 'network'),
  c('GET', '/api/stations?scope=mine', 'network'),
  c('POST', '/api/stations', 'network'),
  c('PATCH', '/api/stations/:station', 'network'),
  c('POST', '/api/stations/:station/status', 'network'),
  c('GET', '/api/stations/:station/qr', 'network'),
  c('POST', '/api/stations/:station/qr', 'network'),
  c('POST', '/api/qr/:qr/revoke', 'network'),
  c('GET', '/api/stations/:station/chargers/:charger/connection', 'network'),
  c('POST', '/api/stations/:station/chargers/:charger/rotate-password', 'network'),
  c('POST', '/api/stations/:station/chargers/:charger/availability', 'network'),
  c('GET', '/api/owner/commands/:id', 'network'),
  c('GET', '/api/network/sessions', 'network'),
  // Control (operator / admin)
  c('GET', '/api/stations?scope=all', 'control'),
  c('POST', '/api/stations/:station/chargers/:charger/commission', 'control'),
  c('GET', '/api/control/overview', 'control'),
  c('GET', '/api/control/chargers', 'control'),
  c('GET', '/api/control/chargers/:identity', 'control'),
  c('POST', '/api/control/chargers/:identity/commands', 'control'),
  c('GET', '/api/control/commands/:id', 'control'),
  c('GET', '/api/control/sessions', 'control'),
  c('GET', '/api/control/payments', 'control'),
  c('POST', '/api/control/payments/:id/refund', 'control'),
  c('POST', '/api/control/refunds/:id/retry', 'control'),
  c('GET', '/api/control/settlements', 'control'),
  c('POST', '/api/control/owners/:id/terms', 'control'),
  c('POST', '/api/control/owners/:id/adjust', 'control'),
  c('POST', '/api/control/payouts', 'control'),
  c('POST', '/api/control/payouts/:id', 'control'),
  c('GET', '/api/control/directory', 'control'),
  c('GET', '/api/control/directory/stations', 'control'),
  c('POST', '/api/control/directory/import', 'control'),
  c('POST', '/api/control/directory/sync', 'control'),
  c('POST', '/api/control/directory/sources', 'control'),
  c('POST', '/api/control/directory/stations/:id', 'control'),
  c('POST', '/api/control/directory/reports/:id', 'control'),
  c('GET', '/api/control/chargers/:identity/diagnostics', 'control'),
  c('GET', '/api/control/alert-email', 'control'),
  c('POST', '/api/control/alert-email', 'control'),
  c('GET', '/api/control/users?q=:text', 'control'),
  c('POST', '/api/control/users/:id/role', 'control'),
  c('GET', '/api/control/alerts', 'control'),
  c('POST', '/api/control/alerts/:id/ack', 'control'),
  c('GET', '/api/control/audit', 'control'),
  c('GET', '/api/control/reconciliation', 'control'),
  c('GET', '/api/control/notifications', 'control'),
  c('GET', '/api/control/account-deletions', 'control'),
  c('POST', '/api/control/account-deletions/:id/complete', 'control'),
  c('POST', '/api/control/id-tags/block', 'control'),
  c('GET', '/api/control/vouchers', 'control'),
  c('POST', '/api/control/vouchers', 'control'),
  c('POST', '/api/control/vouchers/off', 'control'),
];

/** Calls the web app makes that stay on the Node service by design. */
export const NODE_ONLY_CALLS: readonly string[] = [
  'POST /api/demo/unlock', // DEMO-mode staff unlock; there is no demo mode on the Worker
];

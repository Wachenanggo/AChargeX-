# AChargeX route and integration audit

> **Dated audit (2026-12-19).** Migrations 0008–0024 and the test Worker flags went live later that day. Open items are tracked in [TASK.md](../../TASK.md).

**Audited:** 2026-12-19  
**Branch:** `migration/cloudflare`  
**Scope:** rendered route ownership, frontend-to-backend routing, live data, map/discovery behavior, and verified gaps. This is a source audit, not a claim that the public preview or production services were browser-tested in this session.

## 1. Rendered route map

The router is `apps/web/src/App.tsx`. It wraps the app in `AuthProvider`, uses the Vite base path as the React Router basename, and lazy-loads Find, Network, and Control.

| Route | Rendered component | Gate / provider |
|---|---|---|
| `/` | `go/pages/Home.tsx` | `FirstRunGate`, `GoLayout`, `GoDataProvider` |
| `/find` | `go/pages/Find.tsx` | Go layout/data |
| `/station/:id` | `go/pages/StationDetails.tsx` | Go layout/data |
| `/scan`, `/q/:token` | `go/pages/Scan.tsx` | Go layout/data |
| `/charge/:connectorId` | `go/pages/ChargeSetup.tsx` | `sessions:start` |
| `/session/:id` | `go/pages/LiveSession.tsx` | `sessions:own`; its own `GoDataProvider` |
| `/sessions` | `go/pages/Sessions.tsx` | Go layout/data |
| `/garage` | `go/pages/Garage.tsx` | Go layout/data; vehicle permission enforced by API |
| `/wallet` | `go/pages/Wallet.tsx` | Go layout/data; `payments:own` and online API required |
| `/account` | `go/pages/Account.tsx` | Go layout/data |
| `/network/*` | `network/NetworkApp.tsx` | `network:manage_own_stations` |
| `/control/*` | `control/ControlApp.tsx` | `control:view`; dark operational shell |

Unknown routes redirect to `/`. The Go shell switches from a five-item bottom navigation on small screens to a sidebar on large screens. Find switches to a map/list split layout at the 768px breakpoint; below that it uses a map/list toggle. Network has a mobile bottom tab bar; Control has a horizontally scrollable mobile navigation row.

### Network routes

- `/network`: owner dashboard
- `/network/stations`: station list
- `/network/stations/new`: onboarding form
- `/network/stations/:id`: station management
- `/network/sessions`: owner-scoped sessions

### Control routes

- `/control`: operational overview
- `/control/chargers`, `/control/chargers/:identity`: charger fleet and detail/commands
- `/control/sessions`: sessions
- `/control/approvals`: station/owner approvals
- `/control/alerts`: alerts
- `/control/payments`: payment administration
- `/control/audit`: audit log
- `/control/access`: access/role tools

## 2. Frontend data and backend selection

- `apps/web/src/go/data.tsx` loads `/api/stations` and `/api/config`. If the API is unreachable, it loads approved demo stations from `buildDemoNetwork()`, marks the app offline, and explicitly disables live charging. The default map center is Davao City (7.0731, 125.6128); this is a fallback center, not a claim about the user's location.
- `apps/web/src/lib/api.ts` chooses the backend per route and HTTP method. `VITE_CHARGING_API_URL` sends supported customer calls to the Cloudflare Worker. `VITE_OWNER_API_ON_WORKER=true` and `VITE_CONTROL_API_ON_WORKER=true` additionally move Network and Control calls to the Worker. Calls not matched by those route/method allowlists remain on `VITE_API_URL` (the Node service).
- The browser Supabase client uses only `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`; server-only keys belong in Worker secrets.
- `apps/web/src/lib/live.ts` uses the Node SSE event stream when the Worker/Supabase Realtime mode is not active. In Cloudflare mode, Supabase Realtime sends change signals and the UI reloads authorized data through the API; it does not trust pushed row contents.
- The Worker routes customer API first, then optional Network/Control routes from the customer API dispatcher. The Cloudflare flags are independently controlled in `apps/ocpp-worker/wrangler.jsonc`.

## 3. Find map and the old provider/key error

The current implementation is not Google Maps and does not require a Google Maps API key:

- `apps/web/src/go/components/StationMap.tsx` uses Leaflet + React Leaflet with OpenStreetMap's public tile endpoint, custom SVG pins, low-zoom grid clustering, map resize handling, and attribution.
- `apps/web/src/go/pages/Find.tsx` owns search, connector/availability/price/power filters, vehicle compatibility, selected station, map/list mode, and geolocation.
- `apps/web/src/go/data.tsx` uses the browser Geolocation API for precise location only after the user requests it. Free-text place search uses the Philippines-restricted Nominatim endpoint.
- If map tiles fail, the map displays a connection warning; the station list/search remains available. The code does not currently implement a second tile provider. Some restricted preview/sandbox networks block public tile hosts, which can produce a blank map even though the UI and station API work.
- Station availability is derived from connected chargers and their connector statuses in `station-utils.ts`; disconnected/no-live-connector stations are treated as offline. Do not interpret demo rows or a tile failure as live availability.

**Operational caveat:** OSM tile and Nominatim public services have usage policies and are not a production SLA. Before high-volume public launch, choose a compliant hosted tile/geocoding provider or self-hosted service, set attribution, and test rate/usage limits. Do not rotate in an undocumented tile URL as a workaround.

## 4. Integration inventory

| Area | Current implementation | Remaining verification / limitation |
|---|---|---|
| Authentication | Supabase Auth when configured; explicit local demo mode otherwise | Verify deployed preview environment and real account role provisioning |
| Authorization | Shared permission checks in routes/UI plus SQL/RLS/Worker checks | Repeat negative-role and cross-owner checks against the live project after later migrations |
| Stations | Supabase-backed catalog; demo network only when API unreachable | Live API/browser check for the selected preview environment |
| Map | Leaflet + OSM tiles; Nominatim place lookup | Tile-host availability, attribution, quota and mobile permission UX |
| Sessions | Node CSMS or Cloudflare customer API; server-calculated limits/totals | Live browser call requires `VITE_CHARGING_API_URL` and matching Worker/API migrations |
| Payments | Gateway-neutral checkout, signed webhook contract, settlement/refund/reconciliation; DEMO path | No real gateway credentials/provider enabled; keep real-money methods off |
| QR | Owner/Worker QR label flow and customer resolution | Verify production public URL, revocation, and camera permission on physical devices |
| OCPP | Node reference service plus Cloudflare Worker/one Durable Object per charger, OCPP 1.6J | Physical charger pilot; OCPP 2.0.1 is not ported to the Worker |
| Network | Owner application, onboarding, station/charger management and scoped sessions | Cloudflare API remains disabled until migration 0008 is applied and owner approves flag enablement |
| Control | Charger monitoring, approvals, remote commands, sessions, alerts, payments, audit | Cloudflare API remains disabled until migration 0009 is applied and operator flag is enabled; Worker does not persist OCPP frame log or list unknown chargers |
| Realtime | Node SSE or Supabase Realtime change notifications | Cloudflare Realtime needs migration 0010 applied to the target live project |
| Wallet | Current Go Wallet displays provider methods and payment/hold transaction history | Stored-value wallet/top-ups are not implemented; legal/product approval is a prerequisite, not a reason to add a second money ledger casually |
| DOE station layer | Research and source/terms checklist only | No data imported; requires a licensed/authorized dataset and explicit owner confirmation |

## 5. Responsive and visual verification

The source has distinct responsive structures rather than a single desktop page merely scaled down:

- Go: mobile bottom navigation, large-screen sidebar, and responsive Home grid.
- Find: mobile map/list toggle; split list/map from 768px upward.
- Network: desktop sidebar and mobile bottom tabs.
- Control: desktop sidebar and mobile horizontal navigation.
- StationMap observes container resizing and calls Leaflet `invalidateSize()`.

This source inspection does **not** replace current screenshots. Record new screenshots at 320, 390, 768, 1024 and 1440px for Home, Find, station detail, Network and Control before marking the visual audit complete. Include iPad portrait/landscape and verify map tile loading on a normal browser network.

## 6. Reproducible quality commands

From repository root:

```bash
npm ci
npm run typecheck
npm test
npm run test:worker
npm run build
node scripts/screens.mjs http://localhost:4173 screenshots
node scripts/e2e.mjs http://localhost:4173 screenshots/e2e
```

For the Cloudflare backend and full integration evidence, see:

- `docs/deployment/CLOUDFLARE_WORKERS.md`
- `docs/cloudflare-owner-operator-api.md`
- `docs/ocpp-conformance.md`
- `docs/security/CLOUDFLARE_SECURITY_REVIEW.md`
- `docs/deployment/PILOT_ACCEPTANCE.md`

## 7. Release-critical open items

1. Apply and verify the remaining approved Supabase migrations in the correct order; do not turn on Worker flags before their database contract is live.
2. Enable Network and Control Worker routes only after migration 0008/0009, live RLS checks, and a successful preview smoke test.
3. Keep payment gateways and scheduled payment jobs disabled until a real provider, signed webhook secrets, refund/settlement operations and reconciliation are approved and tested.
4. Remove test-only console access before production; keep CF-TEST identities isolated from physical chargers.
5. Complete the physical charger pilot, reconnect/eviction tests, and usage/load measurements before production routing.
6. Obtain DOE data and explicit reuse permission before building/importing an external station layer.
7. Complete the responsive screenshot and map-host checks listed above.

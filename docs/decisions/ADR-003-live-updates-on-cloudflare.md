# ADR-003: Live updates on the Cloudflare backend

- **Status:** Accepted for `migration/cloudflare` (migration 0010 is live on the test project since 2026-12-19; the real Realtime service is still unverified, AX-QA-001)
- **Date:** 2026-12-18
- **Decision owners:** AChargeX maintainers

## Context

The Node service pushes Server-Sent Events from its in-memory store. On the Cloudflare backend, the business data lives in Supabase. The Worker and the per-charger Durable Objects only write it, through the SQL functions in migrations 0003–0009. The three apps need to see changes without reloading:

- **Go:** the driver's live session (energy, power and cost from meter values), payment capture, and connector availability in Find.
- **Network:** connector and charger status for the owner's own stations.
- **Control:** fleet status, sessions, alerts, station approvals and payments.

Constraints:

- The Workers Free plan allows 10 ms of CPU per invocation.
- No state may live in Worker memory.
- Isolation is enforced by RLS, with roles taken from the database.
- The data shown must be the server's. In particular, the live session's numbers change only when the charger reports meter values or the stop meter reading.

## Options

1. **Durable Object fan-out.** A hub DO (per user, per station, or global for staff) keeps browser WebSockets. Charger DOs send it events after each registry write.
   - Needs its own authorization model for sockets, decided per event and per role. That would duplicate RLS in TypeScript.
   - Adds DO-to-DO traffic on every meter value.
   - Holds subscription state in DO storage.
   - Costs Worker CPU for every message to every viewer.
2. **Supabase Realtime (Postgres Changes) as a change signal.** Add the business tables to the `supabase_realtime` publication. The browser subscribes with the user's own JWT, and Realtime delivers a change only if that user's RLS SELECT policy allows the row. On a change, the page reloads the affected data through the existing Worker API.
3. **Polling only.** Simple, but slow (seconds) and wasteful as the network grows. It stays as the fallback in every page.

## Decision

Option 2, with polling kept as a fallback.

- Migration `0010_cf_realtime.sql` adds these tables to `supabase_realtime`, only if the publication exists, so it is a no-op elsewhere:
  - `stations`, `chargers`, `connectors`
  - `charging_sessions`, `payment_transactions`
  - `alerts`
- `remote_commands`, `qr_labels`, credentials and every `ocpp_private` table stay out. Clients cannot read them, so they must not be published.
- `apps/web/src/lib/live.ts`, in Cloudflare mode (`VITE_CHARGING_API_URL` set and Supabase configured): subscribes to those tables instead of opening the Node event stream.
  - Each change becomes a `changed` event carrying only `table`, `id`, `stationId` and `userId`.
  - Pages throttle and reload through the Worker. The Worker's mapping stays the only row→API shape, and the browser never trusts a pushed row as data.
- In Node mode nothing changes.

## Consequences

- **No Worker CPU and no DO state for live updates.** Isolation is the same RLS that guards direct reads: a driver gets only their own sessions and payments, staff get alerts, and the public gets approved stations.
- **The live session follows meter values.** Energy, cost and power on `charging_sessions` are written only by the `meter` and `stop` events in `ocpp_worker_call` (0003) and the customer stop path (0005). A change signal leads to a reload of that server state; nothing is extrapolated in the browser.
- **Owners do not receive session rows** (RLS: sessions are visible to their driver and to staff). The Network pages refresh on connector, charger and station changes and keep their polling for sessions.
- **Command results are not pushed** (`remote_commands` is not client-readable). The Control console keeps polling pending commands, which the "pending until the charger answers" rule needs anyway.
- **Realtime limits:**
  - Postgres Changes checks RLS once per subscriber per change, which suits a 1–10 charger pilot. At larger scale, move to broadcast from SQL triggers or revisit option 1.
  - Free-tier Realtime connection and message quotas apply.
- **Verification so far:**
  - The publication change is tested locally (`supabase/tests/realtime_test.sql`).
  - The browser path is tested against a scripted Realtime socket in the browser E2E.
  - The Realtime service itself has **not** been exercised: there is no local Realtime server, and the live project needs migration 0010 first (maintainer approval).

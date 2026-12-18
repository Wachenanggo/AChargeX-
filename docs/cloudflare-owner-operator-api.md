# Cloudflare Owner and Operator API Migration

Status: design/implementation contract. This document does not claim the routes below are implemented.

Target branch: `migration/cloudflare`
Existing customer API: `apps/ocpp-worker/src/customer-api.ts`
Node reference contract: `apps/ocpp/src/api.ts`

## Objective

Move Network/Owner and Control/Operator API operations from the Node service's in-memory `Store` to the Cloudflare Worker backed by Supabase. Preserve existing route paths and response shapes where safe. The Worker must not use Durable Object storage or module memory as the system of record for business data.

## Non-negotiable trust rules

1. Require a Supabase access JWT for every non-public route. Forward the original JWT to PostgREST/RPC so PostgreSQL evaluates the real `auth.uid()`.
2. Treat JWT payload decoding in Worker code as routing/validation only. It is not authentication. Never accept role, owner ID, or actor ID from request bodies or demo headers.
3. Enforce role and station ownership inside SECURITY DEFINER RPCs or RLS-protected SQL, using `auth.uid()` and `profiles.role` read from the database.
4. All business writes (station, charger, connector, tariff, QR, command, alert acknowledgement, audit) must be transactional in Supabase. Do not mirror writes into a Worker Map or Durable Object as the source of truth.
5. Never expose credential hashes, worker tokens, provider secrets, or password verifiers. Generate charger identity/password server-side. Return a newly generated charger password only once, on create/rotate.
6. Persist a remote-command row before dispatching to the charger's Durable Object. A command is successful only after a matching OCPP CALLRESULT. Distinguish accepted, rejected, timed out, offline/queued, and dispatch failure.
7. QR tokens must be cryptographically random, stored as a secure verifier/hash where feasible, revocable, optionally expiring, and audited. Public QR resolution is read-only and must not start/authorize a session.
8. CORS is not authorization. Reject disallowed browser origins for state-changing requests, but still enforce JWT/DB authorization for all callers.
9. Use stable error mapping: 400 invalid input, 401 unauthenticated, 403 forbidden, 404 absent/not visible, 409 invalid state transition, 429 rate limit, 503 database/worker dependency unavailable.
10. Never log JWTs, passwords, QR bearer tokens, worker tokens, or full payment payloads.

## Route parity

### Owner / Network

| Route | Required behavior |
|---|---|
| GET /api/stations?scope=mine | Owner's stations only; DB filters by auth.uid(). |
| POST /api/stations | Create draft station, 1–20 chargers, 1–8 connectors per charger, tariffs, credentials; atomic transaction. |
| PATCH /api/stations/:id | Owner-only editable station fields and existing tariff updates; audit. |
| POST /api/stations/:id/status | Enforce owner/admin transition matrix in SQL; suspension decommissions chargers; audit. |
| GET /api/stations/:id/qr | Owner/admin only; return active and revoked labels with lifecycle metadata, never verifier. |
| POST /api/stations/:id/qr | Approved station only; validate connector belongs to station; reuse active non-expiring token unless forceNew; expiry 1h–90d; audit. |
| POST /api/qr/:token/revoke | Owner/admin of associated station only; idempotent revoke; audit. |
| GET /api/qr/:token | Public read-only resolution; malformed/revoked/expired/unapproved/unknown all fail closed; return stationId and optional connectorId only. |
| POST /api/stations/:id/chargers/:chargerId/commission | Admin/operator role policy explicitly defined; require approved station and live verified BootNotification; audit. |
| POST /api/stations/:id/chargers/:chargerId/rotate-password | Owner/admin policy; rotate verifier atomically; return plaintext once; audit. |
| GET /api/stations/:id/chargers/:chargerId/connection | Owner/admin only; DB charger data plus live DO connection status. |
| GET /api/network/sessions | Owner's station sessions only; redact driver identity and payment identifiers. |

### Operator / Control

| Route | Required behavior |
|---|---|
| GET /api/control/overview | Operator/admin/super-admin only; aggregate counts from persisted data and live connection registry. |
| GET /api/control/chargers | Role-gated list with station, connectors and current connection status. |
| GET /api/control/chargers/:identity | Role-gated detail, latest 20 sessions/commands and bounded OCPP event log. |
| POST /api/control/chargers/:identity/commands | Validate supported command + payload; persist command before DO dispatch; require correlated CALLRESULT. |
| GET /api/control/commands/:id | Role-gated durable command status. |
| GET /api/control/sessions | Role-gated, bounded latest 200. |
| GET /api/control/payments | Admin-audit permission only; bounded latest 200; redact provider secrets. |
| GET /api/control/alerts | Control permission; bounded latest 200. |
| POST /api/control/alerts/:id/ack | Control permission; transactional acknowledgement + audit. |
| GET /api/control/audit | Admin-audit permission only; bounded latest 300; redact sensitive detail. |

## Suggested implementation slices

### Slice A — schema and transactional RPCs
- Add QR token table with unique token hash, station/connector foreign keys, expiry/revocation timestamps, created_by, created_at.
- Add a DB transaction function for station onboarding. Validate all counts, ranges, connector types/current types, tariff prices, geographic bounds, and ownership in SQL. Generate or accept server-generated IDs only after strict validation.
- Add owner-scoped station update and listing-status transition RPCs.
- Add charger credential insert/rotate RPCs that accept only a server-generated salted verifier, never plaintext.
- Add audit writes inside the same transaction as the mutation.
- Add RLS/revokes/grants for every new table and function. No direct browser writes to privileged tables.

### Slice B — Worker owner API
- Add `owner-operator-api.ts` and route it from `index.ts` without changing the customer API.
- Reuse the JWT/PostgREST/error-handling patterns from `customer-api.ts`, but keep authorization in SQL.
- Implement public QR resolution separately from authenticated owner routes.
- Implement connection status through the exact `CHARGER.idFromName(identity)` DO. Never infer live status from stale database flags alone.

### Slice C — Operator API and command lifecycle
- Add durable command schema and RPCs for create/claim/complete/fail/timeout.
- Dispatch only after DB returns a command ID and authorized charger identity.
- Bind the OCPP CALLRESULT to the persisted command ID/action and reject stale or mismatched responses.
- Record offline queue state distinctly; a queued command is not a successful command.
- Add alerts/audit and bounded read APIs.

### Slice D — frontend cutover and tests
- Add `VITE_CHARGING_API_URL`-equivalent routing for owner/operator API (or use the same Worker base URL with the current customer API switch).
- Keep Node API fallback until Cloudflare route parity is verified.
- Add Worker unit tests, Supabase SQL tests (rolled back), and browser E2E for all success and denial cases.

## Required authorization matrix

Test each mutation and read path as:
- anonymous
- driver
- owner of target station
- owner of a different station
- operator
- admin
- super_admin

Expected: public QR resolution is the only unauthenticated route; drivers cannot manage stations or Control; wrong-owner requests never reveal whether a private station/charger/QR exists; owners cannot approve their own stations or commission chargers unless the explicitly approved role policy permits it; only admin-audit roles can read payments/audit.

## Required test cases

- Station create: valid minimum/maximum; invalid counts; invalid lat/lng; bad connector/current type; price outside 1–200; duplicate idempotency/retry; transaction rollback leaves no partial station/charger/connector/tariff/credential/audit rows.
- Ownership: owner A cannot read/update/QR/rotate credentials for owner B's station or chargers.
- Listing state: valid and invalid transitions; suspension clears commissioning; owner cannot self-approve.
- QR: random uniqueness; active-token reuse; forceNew; expiry boundaries; revoke; replay; malformed token; connector mismatch; unapproved station.
- Credential rotation: old password rejected, new password works, plaintext returned once, hash never returned/logged.
- Commission: station must be approved and charger must have a live authenticated OCPP connection with accepted BootNotification.
- Commands: supported and unsupported actions; offline; DO missing; CALLRESULT accepted/rejected; CALLERROR; timeout; duplicate request; reconnect; stale response; command record always durable.
- Operator read routes: pagination/limits, role denial, no private credential/payment data leakage.
- Alert ack/audit: transactional writes and actor identity derived from auth.uid().

## Release gates

- Do not deploy to production or change DNS/routes.
- Keep real payment providers disabled until webhook signature verification, idempotency, reconciliation and refund handling pass.
- Keep physical charging blocked until an OCPP 1.6J charger passes the documented pilot acceptance procedure.
- Disable `OCPP_TEST_CONSOLE`, remove localhost CORS, and enable Supabase leaked-password protection before any production exposure.
- OCPP 2.0.1 remains deferred until the OCPP 1.6J physical pilot passes.

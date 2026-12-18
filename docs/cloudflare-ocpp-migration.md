# AChargeX Cloudflare OCPP Migration

Status: implementation plan; no production traffic is routed here. Phase 1 slice (connect, BootNotification, Heartbeat, StatusNotification) is implemented in `apps/ocpp-worker` on branch `migration/cloudflare`, together with Phase 2 charger authentication (Security Profile 1; credential hash shared with the Node service), the Supabase status mirror, inbound Authorize/StartTransaction/MeterValues/StopTransaction and a durably correlated RemoteStopTransaction at the spending limit. Deployed to a workers.dev test endpoint only; remote start needs the web API (Phase 4). Runbook: `docs/deployment/CLOUDFLARE_WORKERS.md`.

## Decision

Replace the Node.js OCPP network entrypoint with a Cloudflare Worker and one Durable Object instance per charger identity. Keep the existing React/Vite app, shared domain contracts, Supabase PostgreSQL, and business rules where they can be made runtime-neutral.

Initial target: OCPP 1.6J vertical slice. OCPP 2.0.1 follows after 1.6J passes the same transport and lifecycle test suite.

## Repository findings (default branch: claude/nice-meitner-26a3s1)

- Monorepo workspaces: packages/* and apps/*.
- OCPP service is apps/ocpp, Node 20 + node:http + ws.
- OCPP version adapters are apps/ocpp/src/ocpp/v16.ts and v201.ts.
- Shared OCPP-J frame/RPC implementation is packages/shared/src/ocpp-rpc.ts and is runtime-neutral at the framing layer, but RpcEndpoint currently stores handlers and pending calls in process memory and uses timers.
- CSMS orchestration is apps/ocpp/src/csms.ts; it holds connections, transaction indexes, remote-start indexes and transaction ID counters in Maps.
- Runtime state is apps/ocpp/src/store.ts; it uses Maps and Node crypto (including scryptSync for charger credentials; replaced on 2026-12-17, see Phase 2).
- HTTP API is apps/ocpp/src/api.ts and uses IncomingMessage/ServerResponse.
- Supabase mirroring is apps/ocpp/src/supabase-mirror.ts and uses the service-role key. The service-role key must never be exposed to the browser or charger.
- Payment adapter is demo-only. No live payment provider is implemented.

## Target topology

- Cloudflare Pages: React/Vite frontend.
- Cloudflare Worker: HTTPS API routing, OCPP WebSocket upgrade, charger identity validation, OCPP subprotocol negotiation.
- Durable Object per charger identity: owns that charger's WebSocket, serialized inbound message processing, outbound command correlation, connection epoch and charger-local protocol state.
- Supabase: durable business records, sessions, charger registry/credentials, audit and payment records. Keep privileged credentials in Worker secrets only.
- GitHub Actions: tests, Worker typecheck/build, and explicit deployment workflow.

## Durable Object rules

1. Use the Durable Objects WebSocket Hibernation API (state.acceptWebSocket, webSocketMessage, webSocketClose, webSocketError) rather than relying on a process-local WebSocket listener.
2. Persist state needed after hibernation/restart in Durable Object storage or WebSocket attachments. Never assume a JavaScript Map, timer, or module global survives.
3. Persist pending outbound CALL metadata (message ID, action, expiry) before sending. Resolve CALLRESULT/CALLERROR after wake. Expire abandoned commands on message/alarms; do not depend on a long-lived setTimeout.
4. Store transaction correlation and charger protocol metadata durably. Make inbound frame processing idempotent where retries/reconnects can duplicate effects.
5. Serialize messages per charger and use a connection generation/epoch so a replaced socket cannot mutate current charger status.
6. Do not hold one global DO for all chargers. Partition by charger identity to avoid a single hot object.
7. A charger connection may be hibernated while remaining open; this is not a promise of uninterrupted service. Platform restarts, network loss, quotas and deployment events can still disconnect it. Chargers must reconnect with backoff.
8. Do not use Workers CPU time as a long-running session timer. Use alarms for durable scheduled work, and derive session state from charger meter/transaction events.

## Migration phases

### Phase 0 — preserve and establish baseline
- Keep the current Node service deployable as a local reference and test oracle.
- Do not change the repository default branch or route real chargers to the new endpoint.
- Add a single short-lived feature branch for this migration.

### Phase 1 — OCPP 1.6J transport vertical slice
- Add apps/ocpp-worker with Wrangler config and Durable Object class.
- Validate /ocpp/{identity} path, ocpp1.6 subprotocol, charger credential lookup and TLS-only public endpoint.
- Implement OCPP-J frame parsing and inbound BootNotification, Heartbeat, StatusNotification, Authorize, StartTransaction, MeterValues and StopTransaction.
- Implement outbound RemoteStartTransaction, RemoteStopTransaction, Reset and UnlockConnector with durable correlation.
- Add Worker/DO unit tests and a real WebSocket integration test using an OCPP simulator.
- First milestone is protocol correctness, not all web API routes.

### Phase 2 — durable CSMS state and Supabase integration
- Replace process-local charger/transaction maps with DO storage for charger-local connection/protocol state and Supabase for authoritative business records.
- Design atomic/idempotent session transitions and reconnect reconciliation.
- Keep secrets server-side. Use least-privilege access; do not ship service-role credentials to the browser.
- Replace Node-only password hashing with Web Crypto PBKDF2 or another reviewed Web Crypto-compatible credential scheme, including a migration plan for existing hashes. Do not silently change password verification.
  - Done 2026-12-17 (maintainer decision): both servers use HMAC-SHA256 with a random salt (`packages/shared/src/charger-credential.ts`). PBKDF2 or scrypt would exceed the Workers Free 10 ms CPU limit, and a fast keyed hash is sound because charger passwords are server-generated 120-bit secrets. Migration: none needed (0 credentials in the live database); legacy scrypt hashes are refused with a rotate-password log line.

### Phase 3 — OCPP 2.0.1
- Port and test the existing v201 adapter against the same Durable Object transport and persistence contracts.
- Preserve version-neutral domain contracts where practical.

### Phase 4 — web API and live updates
- Port API routes from IncomingMessage/ServerResponse to Fetch Request/Response.
- Replace in-process SSE/change bus with a supported Worker/DO/Supabase realtime design.
- Verify all roles, permissions, ownership checks, rate limits, CORS, audit and RLS behavior.

### Phase 5 — release gates
- Test charger reconnect after DO hibernation, Worker deployment, network drop and DO eviction.
- Test duplicate frames, out-of-order frames, delayed CALLRESULT, command timeout and charger replacement.
- Load-test heartbeat and meter traffic against actual Cloudflare plan limits.
- Verify billing/usage alerts and hard limits before connecting real chargers.
- Only after successful acceptance tests, publish a separate production OCPP URL and migrate chargers in a controlled pilot.

## Security and safety requirements

- Require WSS; reject malformed identities and unsupported subprotocols.
- Authenticate registered chargers before accepting a session. Do not permit unknown chargers in production.
- Never trust client-supplied station, owner, tariff, payment, or session totals.
- Keep Supabase service-role and signing secrets in Worker secrets; never expose them to Pages.
- Redact Authorization headers, charger passwords, bearer tokens and sensitive payload fields from logs.
- Rate-limit failed charger authentication and API control actions.
- Keep demo simulator identities isolated from physical chargers.
- Real payments remain disabled until provider checkout, webhook signature verification, idempotency, reconciliation, refunds and ledger tests are complete.

## Free-tier reality

The design targets Cloudflare's free tier but does not guarantee unlimited or permanently free production operation. WebSocket activity, Durable Object requests/storage, CPU, logs, and API calls consume quotas. Measure a realistic heartbeat/meter profile (e.g. 1, 5, and 10 chargers) and check current account limits before pilot use. If the free quota is exceeded, stop onboarding rather than silently dropping charger reliability.

## Acceptance criteria

- No regression to current Node OCPP tests.
- Worker and DO tests pass for OCPP 1.6J core flows.
- Simulator can connect over WSS, boot, heartbeat, report status, start/stop a session and send meter values.
- Remote commands correlate correctly across DO hibernation.
- Reconnect replaces stale sockets safely and reconciles state.
- Supabase persistence is verified after Worker/DO eviction.
- No secrets in frontend bundles or logs.
- Usage is measured and documented before real charger pilot.

## Explicit non-claims

This migration plan does not mean OCPP is already running on Cloudflare, the free tier is guaranteed to support any charger count, real payments are enabled, or production charger availability is guaranteed.
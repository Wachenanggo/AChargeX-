# AChargeX security plan

**Status:** Security plan; implementation and independent verification are tracked separately  
**Scope:** AChargeX Go, Network, Control, API/OCPP CSMS, Supabase, payment integration, deployment and mixed-owner charging network  
**Target:** supervised 1–10 charger pilot, with a path to a multi-operator network

This is an engineering security baseline, not a legal opinion, penetration-test report, PCI assessment, or claim of production readiness. No live credentials, payment account, cloud VM, or physical charger was configured as part of writing this plan.

## 1. Security objectives

1. Only authorized users can access the data and operations appropriate to their organization, station, charger and role.
2. Only authenticated, commissioned chargers can participate in live OCPP operations.
3. A charger cannot start a paid session based on a browser claim, QR scan alone, demo state, or unverified payment event.
4. Customer payments, charger meter readings, session costs, refunds and partner settlements are traceable and reconciled.
5. Secrets and sensitive operational endpoints are not exposed to browsers, Git, logs or unauthorized users.
6. Outages and restarts fail safely, preserve financial/audit records and permit controlled recovery.
7. Demo/simulator behavior is isolated from real users, money and physical chargers.

## 2. Assets to protect

- Customer identity, contact information, auth tokens and session history.
- Partner organization, ownership, staff and settlement information.
- Station/charger/connector identities, location and operational status.
- OCPP credentials, charger commands, remote start/stop permissions and firmware/configuration interfaces if added.
- Meter values, tariffs, session calculations and receipts.
- Payment provider credentials, webhook signing secrets, payment identifiers and refund authority.
- Supabase database, service-role key, JWT verification configuration and backups.
- VM SSH access, DNS tokens, TLS private keys, Docker daemon and deployment environment files.
- Audit logs, incident evidence and operational dashboards.

## 3. Trust boundaries and core architecture

- Browser/PWA: untrusted client. All input, role labels, amounts, QR payloads and redirects are untrusted.
- API/CSMS: trusted decision point for session state, charger commands, tariff calculations, payment state and authorization.
- OCPP network: untrusted transport until TLS and charger identity authentication succeed.
- Supabase: durable application data and Auth; RLS is a second enforcement boundary, not a replacement for server authorization.
- Payment provider: external authority for payment status. Browser callbacks are not authoritative.
- Partner organization: separate tenant. One partner must not read or mutate another partner's records.
- Simulator/demo: isolated environment and identities. Simulator credentials and demo privileges must never authorize physical charger actions.

## 4. Identity, roles and multi-tenant authorization

### Required model

- Every partner-owned resource must resolve to an owning organization and, where applicable, a separate operating organization.
- Model charger owner separately from station operator; they may be different entities.
- Use explicit organization membership and scoped permissions, not a client-provided role string.
- Apply least privilege: driver, owner, operator, support and platform administrator permissions must be explicit and auditable.
- Platform-wide administration must require a stronger protected path than ordinary demo/operator access.
- Privileged actions require server-side checks on every request, including remote start/stop, tariff changes, owner transfers, charger commissioning, refunds and settlements.

### Required tests

- Driver cannot access Network or Control administrative endpoints.
- Partner A cannot read or modify Partner B's stations, chargers, users, payments, sessions, meter values or settlements.
- Station operator cannot transfer ownership, issue refunds or access platform-wide controls unless explicitly granted.
- Owner cannot change another owner's tariff or charger configuration.
- Removing/revoking membership takes effect promptly, including for active sessions and long-lived connections.
- Forged role headers, query parameters, local storage values and browser state do not elevate privileges.
- Unknown, uncommissioned or disabled charger identities cannot issue operational commands.

## 5. Supabase and database security

- Review every migration, table, view, function, trigger and RLS policy before production use.
- Enable RLS on every table exposed through Supabase APIs. Default to deny; add explicit policies for required actions.
- Scope policies by authenticated user and organization membership. Avoid policies that trust user-editable profile role fields without a server-controlled authorization source.
- Keep `SUPABASE_SERVICE_ROLE_KEY` backend-only. It bypasses RLS and must be treated as a high-impact secret.
- Keep frontend `VITE_SUPABASE_URL` and anon/publishable key public by design; rely on RLS and server-side authorization for protection.
- Use separate Supabase projects for development/staging and production where feasible.
- Restrict database access, use TLS, rotate credentials after suspected exposure and remove unused keys.
- Use migration review and version control; avoid ad hoc production schema edits.
- Back up off-platform and test restoration. Verify retention, encryption, access and restore time.
- Avoid logging personal data, access tokens, payment secrets or full sensitive request bodies.

### Data integrity

- Use server-generated identifiers and timestamps for financial/session events.
- Enforce unique payment references and provider event IDs.
- Prevent duplicate transaction, refund and settlement ledger entries with database constraints/idempotency.
- Preserve append-only audit/financial history; use compensating entries instead of destructive edits.
- Store currency and monetary values in integer minor units (centavos) or exact decimal types, never binary floating-point for accounting.
- Store meter values with units, timestamps, source and charger/session association; validate monotonicity and handle resets/rollovers explicitly.

## 6. OCPP and charger security

- Require TLS for live OCPP connections (WSS).
- Use unique, high-entropy credentials per physical charger where supported. Never share one fleet-wide credential.
- Prefer OCPP Security Profile 2 or stronger supported authentication for deployed hardware; if constrained to Basic authentication, require TLS, unique credentials, credential rotation and source/network restrictions where feasible.
- Never treat charger identity from URL path alone as proof of identity.
- Commission each charger to an approved owner, operator, station and connector before marking it operational.
- Reject unknown/disabled identities and simulator identities on physical charger routes.
- Keep simulator secrets separate and prevent simulator headers/secrets from being accepted by physical charger identities.
- Enforce OCPP version/subprotocol and message schema validation; bound message sizes, request rates, concurrent sockets and timeouts.
- Authenticate and authorize remote commands at the API boundary; record actor, target charger, reason, command, result and correlation ID.
- Treat CALLRESULT/CALLERROR and transaction/meter messages as protocol events, not proof of payment.
- Validate meter timestamps, units, register context, sequence, plausibility and session association. Flag gaps, resets and outliers rather than silently fabricating values.
- Implement heartbeat/stale-connection detection, safe reconnect behavior and duplicate-event handling.
- Do not expose charger credentials or detailed security errors to the public UI.

## 7. Payments, prepaid charging and mixed ownership

### Payment authorization

- Use a provider-approved merchant account and documented integration (candidate: PayMongo dynamic QR Ph, subject to eligibility and written approval).
- Never use a personal QR screenshot, customer screenshot, client redirect or browser state as proof of payment.
- Generate unique server-side payment/session references and expected amounts.
- Verify webhook signatures exactly as documented by the provider, validate event type/status, amount, currency, reference and merchant account, and reject stale/replayed/invalid events.
- Make webhook processing idempotent using provider event IDs and database uniqueness constraints.
- Authorize a charger only after the backend has persisted a verified successful payment state.
- Use a strict state machine: pending → paid → start_requested → charging → stopped/completed → reconciled/refund_due/refunded as applicable. Invalid transitions must be rejected.
- Bound energy/cost by the paid amount and tariff; stop safely on limits, but handle charger non-response and meter-data loss explicitly.
- Reconcile provider payment reports against sessions, meter values, refunds and ledger entries daily.
- Keep payment provider secrets and webhook secrets only on the backend.
- Do not store card PAN/CVV. Prefer provider-hosted/redirected payment components where applicable.

### Mixed-owner money flow

- Store the legal merchant/merchant-of-record arrangement and charger owner/operator relationships explicitly.
- Separate gross customer payment, payment processing fee, tax, energy/host costs, platform fee, owner share, refund and settlement payable.
- Use a ledger with immutable entries and idempotent settlement batches.
- Do not assume standard QR Ph checkout supports marketplace split payments or payouts.
- Obtain payment provider approval for sub-merchant onboarding, split settlement and payout flow before holding or distributing partner funds.
- Do not introduce a transferable/reloadable stored-value wallet without legal and provider review.
- Define failed-start, charger-offline, interrupted-session, unused-prepaid-amount and refund handling before real-money launch.
- Require dual approval or elevated authorization for manual refunds, settlement changes and owner bank-detail changes.

## 8. Demo, simulator and public preview security

- Demo mode must be visibly labelled and isolated from production data, credentials, payment provider and physical charger connections.
- Do not rely on a hidden UI button or frontend route guard as authorization.
- Public demo access must not grant platform administrator capabilities.
- Staff demo access, if retained, must be restricted, short-lived, rate-limited and incapable of operating real chargers or accessing production records.
- Use separate demo identities, simulator secrets and data.
- Set live configuration explicitly: `DEMO_MODE=false`, `SIMULATOR=false`, `ALLOW_UNREGISTERED_CHARGERS=false`, and `ALLOW_DEMO_PAYMENT_ON_REAL=false` only after each production gate is reviewed.
- Unknown chargers must not be allowed to claim themselves into an operational state without an approval process.

## 9. Hosting, network and secrets

- Keep the OCPP/API service on a persistent host; static hosting is only for the frontend.
- Expose only TCP 80/443 publicly; restrict SSH TCP 22 to administrator IPs. Do not expose application port 8080, database ports, Docker API or internal dashboards.
- Use cloud network rules and host firewall as layered controls. Verify actual port exposure from outside the VM.
- SSH keys only; disable password and root SSH login; patch OS and Docker regularly.
- Run containers as non-root where supported; use minimal images, pin/update dependencies, scan images and avoid privileged mode/host mounts.
- Keep deployment env files mode 0600 and outside the repository. Restrict access to VM administrator accounts.
- Never put secrets in Vite variables, source control, screenshots, issue comments or logs.
- Use exact CORS origins, HTTPS, secure cookies where applicable, appropriate CSRF protection for cookie-authenticated endpoints, and rate limiting on authentication/payment/QR/charger-registration endpoints.
- Use automated certificate renewal and monitor certificate expiry.
- Maintain off-host encrypted backups of database and critical configuration. Do not treat Docker volumes as database backups.

## 10. Application and API security

- Validate all request bodies, path parameters, query values, QR contents, tariff values and payment amounts on the server.
- Use parameterized database operations; avoid dynamic SQL from user input.
- Apply rate limits and abuse controls to login, signup, password reset, QR lookup, payment creation, webhook and charger onboarding.
- Use secure session handling, short-lived access tokens where supported, refresh-token rotation/revocation and logout/session invalidation.
- Protect state-changing requests against CSRF where cookie-based auth is used.
- Add security headers and a restrictive Content Security Policy compatible with required map/payment resources.
- Avoid leaking stack traces, internal IDs, credentials or secrets in API responses.
- Keep dependencies patched and review lockfile changes.
- Add audit events for sign-in failures, role changes, owner/operator membership, charger commissioning, remote commands, tariff changes, payment/refund/settlement actions and secret/config changes.

## 11. Monitoring, incident response and recovery

Minimum pilot monitoring:
- Backend process/health and host CPU, memory, disk and restart count.
- OCPP connection count, charger heartbeat age, message errors and reconnects.
- Payment webhook delivery/failure/replay and reconciliation mismatches.
- Session start/stop failures, meter gaps, auto-stop failures and refund backlog.
- Database connection/storage limits, backup age and failed backup jobs.
- TLS certificate expiry and unexpected port exposure.

Incident procedure:
1. Protect customers and physical equipment first; use charger-side emergency stop/isolation procedures where appropriate.
2. Disable payment initiation or remote commands if integrity is uncertain.
3. Preserve logs, provider event IDs, session/meter records and audit evidence.
4. Revoke/rotate affected credentials and restrict compromised accounts/chargers.
5. Reconcile financial records before resuming paid charging.
6. Restore from a tested backup or previous known-good image where necessary.
7. Document cause, impact, customer/partner communication and corrective action.

Define named on-call responsibility and customer/partner contact procedure before unattended operation.

## 12. Security verification gates

| Gate | Evidence required | Release decision |
|---|---|---|
| S0 — Repository hygiene | Secret scan, dependency review, no committed env/secrets | Required for any hosted preview |
| S1 — Demo isolation | Simulator/physical isolation tests; no demo admin access to production | Required for public demo |
| S2 — Identity/tenant access | Positive and negative role/RLS tests across two organizations | Required before partner data |
| S3 — OCPP | TLS, unique charger auth, commissioning, unknown charger rejection, both protocol regression suites | Required before physical charger |
| S4 — Payments | Provider-approved account, signed webhook tests, idempotency, amount validation, refund and reconciliation tests | Required before real money |
| S5 — Operations | Off-host backup/restore, monitoring, incident owner, restart/reconnect and rollback test | Required before public pilot |
| S6 — Production | Independent security review, provider/legal sign-off, operational SLA and documented release approval | Required before commercial scale |

## 13. Immediate priorities for the 1–10 charger pilot

1. Audit current demo/admin role behavior and remove any public path to platform-wide privileged access.
2. Review all Supabase migrations and RLS policies, especially organization ownership and cross-tenant access.
3. Verify server-side authorization for every Network and Control mutation.
4. Verify OCPP charger identity authentication, commissioning and simulator isolation.
5. Prepare ARM64 host deployment with only required public ports.
6. Add payment provider adapter only after provider approval; keep payment and real charger operation disabled until end-to-end tests pass.
7. Implement a transaction/settlement ledger before onboarding third-party charger owners.
8. Add backup/restore, monitoring, audit logging and incident procedure.
9. Run security regression tests and record evidence in the task/roadmap.
10. Obtain explicit maintainer approval before switching demo mode off, enabling real payments, connecting production chargers or announcing a public paid service.

## 14. Known unresolved decisions

- Merchant of record and legal collection model for mixed ownership.
- PayMongo marketplace/sub-merchant/split-payout eligibility and commercial terms.
- Partner settlement schedule, platform fee, tax handling and refund allocation.
- Whether customer prepayment is per-session only or any stored balance is intended.
- Charger vendors' OCPP security profile and credential provisioning capability.
- Production hosting region, uptime target, backup retention and incident response owner.
- Final public demo access policy and whether staff demo access is required.

Do not mark a gate complete based on this document. Mark it complete only when the required implementation and test evidence are attached.

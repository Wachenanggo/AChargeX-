# Task history, 2026-12-24

**Purpose:** full records of tasks finished on 2026-12-23 and 2026-12-24. Current tasks: [TASK.md](../../TASK.md).

### AX-OCPP-005 — Prepare for Gold Cable chargers

- **Status:** DONE, 2026-12-24, approved by the maintainer
- **Module:** Worker and Node charger login; Network, charger setup
- **Priority:** P2
- **Risk:** OCPP, SECURITY, UI
- **Owner:** Claude Code session
- **Business requirement:** Maintainer request, 2026-12-24, with the manufacturer's guide (11 pages)
- **User story:** As a station owner, I want to know what to enter on my Gold Cable charger, so that it connects the first time.
- **Dependencies:** The real test is AX-OCPP-002
- **Technical design:** `/ocpp/<ID>/<ID>` is read as `/ocpp/<ID>`, because some chargers add their ID to the URL. The setup screens show the charger's own field names. Settings: [Gold Cable charger](../deployment/GOLD_CABLE_CHARGER.md)
- **Acceptance criteria:**
  - [x] Both forms of the address connect with the right password; a wrong password gets 401 and two different IDs get 404
  - [x] Identity, URL and password fit the limits in the guide
  - [x] The setup screens name the fields and say that no such charger has been tested
- **Test cases:** `auth.test.ts` (Worker), `csms.test.ts` (Node), Network checks in `web-cloudflare-mode.ts`
- **Security impact:** Reviewed by the same session. The password check, lockout and TLS rule are unchanged; the repeated ID must be identical
- **Database migration impact:** None
- **Deployment impact:** Worker deploy, with approval. The web part goes live with the merge
- **Rollback:** Revert the PR; Worker rollback to version `f1791cdc`
- **Evidence:** 2026-12-24, local tests. No Gold Cable charger has connected

### AX-GO-006 — New AChargeX logo and app icon

- **Status:** DONE, 2026-12-24, approved by the maintainer
- **Module:** Go, Network and Control headers; app icons
- **Priority:** P2
- **Risk:** UI
- **Owner:** Claude Code session
- **Business requirement:** Maintainer request with three pictures, 2026-12-24
- **User story:** As a driver, I want to see the same AChargeX logo in the app and on my home screen, so that I recognize it.
- **Dependencies:** None
- **Technical design:** The pictures are traced to vector shapes: the wordmark in `apps/web/src/ui/logo-paths.ts`, used by `Logo`; the icon in `apps/web/public/images/app-icon.svg`, from which `scripts/make-icons.mjs` makes the PNG files
- **Acceptance criteria:**
  - [x] Every header shows the wordmark, with white letters on dark screens
  - [x] Browser tab, home-screen and Android icons show the new mark without cutting it off
  - [x] No sideways scroll from 320 to 1440 px
- **Test cases:** Browser E2E with accessibility scans; screenshots looked at
- **Security impact:** None
- **Database migration impact:** None
- **Deployment impact:** Web only; goes live with the merge
- **Rollback:** Revert the PR
- **Evidence:** 2026-12-24, local checks

### AX-GO-005 — Open-data stations on the Find map and list

- **Status:** DONE
- **Merged:** 2026-12-24, PR #20, `84352be`. On the test site
- **Module:** Go, Find
- **Priority:** P2
- **Risk:** UI
- **Owner:** Claude Code session
- **Business requirement:** Maintainer request, 2026-12-24
- **User story:** As a driver, I want to see other charging stations on the same map, so that I can plan a trip where AChargeX has none.
- **Dependencies:** None. The official DOE list stays in AX-GO-003
- **Technical design:** A generated data file in the web app, 33 stations. Rules and licences: [external stations](../research/EXTERNAL_STATIONS.md)
- **Acceptance criteria:**
  - [x] Same map and same list as our stations, sorted by distance
  - [x] White pin, "Not on AChargeX", source and year; no price, status or start
  - [x] Filters on facts the source does not give hide them
- **Test cases:** `external-stations.test.ts`; Find checks in `web-cloudflare-mode.ts`
- **Security impact:** None: public data, read only
- **Database migration impact:** None
- **Deployment impact:** Web app only
- **Rollback:** Revert the PR
- **Evidence:** 2026-12-24, local: typecheck, unit tests and browser E2E with accessibility scans. No station was visited

### AX-GO-004 — Change the car and its plate number; set a new password

- **Status:** DONE
- **Merged:** 2026-12-23, PR #19, `97908cf`. Migration 0031 is on the live test project; the live function equals the file
- **Module:** Go, account; vehicle SQL function; Node vehicle route
- **Priority:** P1
- **Risk:** UI, DATA, SECURITY
- **Owner:** Claude Code session
- **Business requirement:** R-GO-4
- **User story:** As a driver, I want to change my car, its plate number and my password in Account, so that I need no help from staff.
- **Dependencies:** None
- **Technical design:** The Garage form is reused in Account. `PATCH /api/vehicles/:id` ignored make and model; migration 0031 and the Node route
  now accept them. The Worker passes the body through and does not change. `/new-password` is a new page; before, a reset link signed the user in but nothing could set a password.
- **Acceptance criteria:**
  - [x] Account shows the selected car and plate number, and opens the form to change them
  - [x] Make, model, body type, plate, battery and connectors can be changed; a car outside the list can be typed in
  - [x] A driver cannot change another driver's car
  - [x] A reset link leads to the new-password page, also when Supabase opens the site's front page instead
  - [x] From Account, the current password is needed; other devices are signed out after a change
  - [x] The sign-up page says that a known address gets no email, without saying whether this one is known; the email can be requested again
- **Test cases:** `vehicles_test.sql`; vehicle checks in `control-integration.mjs`; garage, account and sign-in phases of `web-cloudflare-mode.ts`; `demo-lock.test.ts`
- **Security impact:** Reviewed by the same session, not independently. The browser asks for the current password before a change; Supabase itself does
  not enforce that for a signed-in session unless its "Secure password change" setting is on. The plate number is personal data: only its driver can read it, and the draft privacy notice now lists it
- **Database migration impact:** 0031, one function replaced, no table or data change
- **Deployment impact:** Apply 0031 before merging, because the merge rebuilds the test site. Allow the site's address in Supabase Auth (AX-DEP-007)
- **Rollback:** Revert the PR; re-run `cf_vehicle_update` from 0011
- **Evidence:** 2026-12-23, local: typecheck; unit 102/102; Worker 97 + 127 + 10; SQL, RLS and restore suites pass; real-stack E2E 132/132; browser E2E 237/237 with
  accessibility scans; screens looked at. No real reset email was sent: Supabase Auth is faked in the browser tests

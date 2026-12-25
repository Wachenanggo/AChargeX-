# Live state verification (2026-12-19)

What is actually running on the live test project and the test Worker, checked read-only on
2026-12-19 ~08:30 UTC, and how it compares with `migration/cloudflare`. Earlier trackers said
"0008–0023 not applied live" and "redeploy blocked"; both were overtaken the same morning by
another session. This file is the record of what was found.

## 1. Supabase project `kxdoqropsbecmzjygwef`

### Applied migrations (from `supabase_migrations.schema_migrations`)

| Live name (version) | Repo file | Note |
|---|---|---|
| `init_schema` (20261211073202) … `0007_profiles_least_privilege` | 0001–0007 | applied 2026-12-11 / 12-18 |
| `harden_functions` (20261211073628) | **0024_harden_legacy_functions.sql** (added now) | was live-only; 2 statements |
| `0008_cf_owner_network_probe`, `0008_cf_owner_network` (2026-12-19 05:00) | 0008 | probe = a no-op check before the real apply |
| `0009` … `0014` (05:03–05:08) | 0009–0014 | one live migration per file |
| `0015a/b/c_cf_reservations_*` (07:10–07:11) | 0015 | file applied in three parts (size limit of the apply tool) |
| `0016a/b/c_cf_vouchers_*` (07:13–07:27) | 0016 | three parts |
| `0017` … `0023` (07:28–07:30) | 0017–0023 | one each |
| `0024_live_test_free_demo` (07:30) | **not in the repo, by design** | data toggle, see below |

### Schema comparison

`supabase/tests/schema_fingerprint.sql` hashes every function (definition, security, search_path),
function grant, column set, constraint, index, RLS flag, policy, table grant and trigger in `public`
and `ocpp_private`. `supabase/tests/schema_drift.sh` builds a database from the repo migrations and
prints the per-kind summary; the footer query of the fingerprint file gives the same summary on live.

Result after adding 0024 (all nine kinds equal):

| Kind | Objects | md5 (repo = live) |
|---|---|---|
| columns | 33 tables | `b460297066e3e0772e8d0b532044ae2d` |
| constraint | 179 | `9e3728b406e731dd734c94b7951db2a5` |
| function | 126 | `b61b741efab9e04e1c6a2531da27e278` |
| function_acl | 126 | `8e0011b1af28668709d4a57fe57a987e` |
| index | 86 | `e8253bf0353f8149fe158dcb4278bea7` |
| policy | 33 | `db32a53513b70e0f7f8210027f6baadd` |
| rls | 33 | `3d1481a78120128272c40aec8ba40194` |
| table_grant | 24 | `0bc4ef28c3ef9e4244f238bd1e27a87f` |
| trigger | 10 | `bc9754330f8e3b9d550124cc2c74ff34` |

Differences found on the way, and how each was settled:

1. **Comments**: the live apply tool strips full-line `--` comments inside function bodies (15 functions
   differed only by that). The fingerprint now ignores full-line comments.
2. **pgcrypto**: 36 extension functions sit in `public` locally and in `extensions` on Supabase.
   Extension-owned functions are skipped.
3. **`harden_functions`** (live-only since 2026-12-11): `revoke execute on handle_new_user()` and a fixed
   `search_path` on `enforce_payment_transition()`. Now migration 0024 in the repo. Applying it again
   live is a no-op.
4. **Default grants**: Supabase grants EXECUTE on new functions to anon/authenticated (in addition to
   PUBLIC) and table privileges incl. TRUNCATE/REFERENCES/TRIGGER and everything to service_role. The
   drift harness mirrors the function default; the fingerprint compares PUBLIC/anon/authenticated and
   SELECT/INSERT/UPDATE/DELETE only. Collation pinned to "C" (live sorts `PUBLIC` after `anon`).

Functions anon can execute, live and repo alike: the 18 token-gated `ocpp_worker_*` functions,
`cf_public_config`, `cf_payment_methods`, `cf_qr_resolve`, and `has_role`/`is_admin`/`is_staff`/
`enforce_payment_transition` (PUBLIC). Nothing else.

Hardening note (not a regression, not changed): anon/authenticated hold TRUNCATE on most public tables
(Supabase default). PostgREST cannot issue TRUNCATE, so it is not reachable through the API; revoking it
is a candidate for the production project.

### Live data and settings (counts only)

- `ocpp_private.billing_settings.allow_demo_on_live = true` — set by `0024_live_test_free_demo`.
  **DEMO (never charged) payments are accepted on real chargers.** This deliberately overrides the safety
  invariant "demo payments are refused on real chargers" for free test charging. Must be set back to
  `false` before any session that could involve a real customer or real money:
  `update ocpp_private.billing_settings set allow_demo_on_live = false;`
- 1 station (draft), 1 charger `CF-TEST-001` (not commissioned, never connected), 0 sessions,
  0 payments, 0 remote commands, 0 notifications.
- Profiles: 1, role `driver`. **No owner, operator or admin account exists live**, so Network
  (owner) and Control (staff) cannot be exercised live until accounts are created and promoted
  (`public.set_user_role`, admin-only, or SQL by the maintainer).

## 2. Test Worker `achargex-ocpp` (workers.dev)

Live version 12 (`cb512eec-0141-4dee-b693-c55297e7e0c5`), uploaded 2026-12-19 07:38 UTC by API, minified
(121 KB). It contains the latest routes (notification health, availability, account deletion,
profile, reservations, vouchers, id-tags), so it was built from roughly the current branch head.

Its vars were set by hand and differ from `wrangler.jsonc`:

| Var | Live v12 | Repo top-level (after this commit) |
|---|---|---|
| ENVIRONMENT | `production` | `test` |
| OCPP_TEST_CONSOLE | `true` (ignored: production refuses it, `/test` → 404) | `true` |
| OWNER_API / CONTROL_API | `true` / `true` | `true` / `true` (changed from `false` now that 0008/0009 are verified live) |
| CUSTOMER_API | `true` | `true` |
| PAYMENT_JOBS / NOTIFICATION_JOBS | `false` / `false` | same |
| ALLOWED_ORIGINS | includes `http://localhost:5173` (refused in production mode: preflight → 403) | no localhost |

Checked from outside: `/health` 200 (`environment: production`, `registry: lookup_token`),
`/api/stations` 200 `[]` (draft stations are not listed), `/api/owner/me` and `/api/control/fleet`
401 without a session, `/test` 404, localhost preflight 403.

**A redeploy from the repo changes ENVIRONMENT to `test`** (turns the `/test` console back on for
`CF-TEST-*` identities, as the tracker intended) and drops the localhost origin. Decide before deploying.

## 3. Cloudflare credentials

| Credential | Identity | Workers scripts read | Workers scripts write |
|---|---|---|---|
| Session proxy token for `api.cloudflare.com` (token id `0e0c4033…`) | account `ede2f3bd…` | yes | **no** — every write returns "No access to the specified resource." |
| Cloudflare MCP connector (OAuth) | the account owner | yes | **yes** — a deliberately invalid PUT to `…/secrets` passed authorization and failed validation (`10052 Binding must have a name`); nothing changed |

Required permission for a redeploy (from the API spec, any one of): **Workers Scripts Write**
("Workers Scripts: Edit" in the dashboard), Workers Admin, Workers Editor, or the per-script
Individual Workers Admin/Editor. A `wrangler deploy` also needs **Account Settings: Read** and, for
`workers_dev`, **Workers Scripts: Edit** covers the subdomain toggle. Durable Object migrations are part
of the script upload (same permission). The session token additionally lacks `User API Tokens: Read`, so
its own policy list cannot be read; the write probe above is the evidence.

Two ways forward:
- **A.** Replace the saved session token with one that adds *Account → Workers Scripts → Edit* (keep
  *Account Settings → Read*), scoped to account `ede2f3bd…` only. Then `wrangler deploy` works here.
- **B.** Deploy through the MCP connector (already has write): upload the `wrangler deploy --dry-run
  --outdir` bundle as a module Worker with the same bindings and `migrations` tag `v1`. Equivalent to
  how version 12 was uploaded.

Either way the deploy itself needs the maintainer's go-ahead on the ENVIRONMENT/console question above.

## 4. Checklist for applying 0008–0024 to another project (e.g. production)

The live test project already has all of them. For a new project, in this order:

Dependencies (objects each file uses from earlier files):

| File | Depends on |
|---|---|
| 0008 owner/network | 0001, 0003 |
| 0009 control | 0001, 0003, 0008 |
| 0010 realtime | 0001, 0008, 0009 (publication must exist on Supabase; skipped locally) |
| 0011 vehicles | 0001 |
| 0012 payments | 0001, 0003, 0004, 0005, 0008, 0009 |
| 0013 id tags | 0001, 0003–0005, 0008, 0009, 0012 |
| 0014 id-tag admin | 0001, 0008, 0009, 0013 |
| 0015 reservations | 0001, 0003–0006, 0008, 0012 |
| 0016 vouchers | 0001, 0003–0005, 0008, 0009, 0012, 0013, 0015 |
| 0017 notifications | 0001, 0003, 0008 |
| 0018 account deletion | 0001, 0008, 0009, 0013, 0015, 0017 |
| 0019 meter anomalies | 0001 |
| 0020 profile | 0001, 0018 |
| 0021 / 0022 availability | 0001, 0008, 0009 |
| 0023 notification health | 0008, 0009, 0017 |
| 0024 legacy hardening | 0001 |

Steps:
1. Backup / PITR point noted; project is not serving users, or a maintenance window is agreed.
2. `bash supabase/tests/sql_check.sh` and `rls_check.sh` green on the commit being applied.
3. Fingerprint the target (footer query) and keep the output.
4. Apply in numeric order, one file per migration, each in its own transaction. No file drops tables or
   columns; deletes appear only inside function bodies. 0008 backfills `owners.status` for existing owners.
   0015 and 0016 may need splitting if the apply tool has a size limit (split at statement boundaries
   only, as done live: schema → RPC → payment/worker parts).
5. After the last file: run the fingerprint footer query; all nine kinds must equal the
   `schema_drift.sh` output for the same commit.
6. Do **not** apply `0024_live_test_free_demo`; `allow_demo_on_live` stays `false` outside test projects.
7. Turn on Worker flags only after step 5: OWNER_API, CONTROL_API; PAYMENT_JOBS only with a real gateway;
   NOTIFICATION_JOBS only with a sender domain and provider key.
8. Rollback: 0017–0024 carry their own rollback note. 0008–0016 are additive (new tables, columns,
   functions); roll back by turning the Worker flags off — dropping objects would lose recorded data.

## 5. Go, Network and Control against the Worker API

The web app's Worker calls are now one list, `packages/shared/src/web-worker-calls.ts` (60 calls:
27 Go, 12 Network, 21 Control; plus `POST /api/demo/unlock`, Node-only by design). Three checks:

| Check | Where | Result (2026-12-19) |
|---|---|---|
| Web source makes exactly these calls; `apiBase()` sends each to the Worker with all flags on | `apps/web/src/lib/worker-contract.test.ts` (root `npm test`) | 4/4. Mutation check: removing or inventing a call fails it |
| Worker router handles each (never the router's 404 "Not found." / 405), and each signed-in call is 401 without a session | `apps/ocpp-worker/test/registry/web-contract.test.ts` (`npm run test:worker`) | 3/3. Mutation check: `GET /api/vehicles/:id` and `DELETE /api/control/alerts` are caught |
| Live Worker v12: public calls answer, signed-in calls 401, router miss 404, CORS app origin allowed, localhost refused | `npx tsx scripts/verify-worker-routes.mts https://achargex-ocpp.achargex.workers.dev` | **64/64** |

Not covered without a live session: signed-in behaviour on live (roles, SQL). Auth runs before routing,
so without a session a missing signed-in route cannot be told apart live; the in-process router test
covers that for the source, and the v12 bundle was checked to contain the newest route strings (§2).
Next step needs live test accounts: a driver, an owner (approved) and an admin, then a signed-in run.

## 6. Update of 2026-12-23

Sections 1 to 5 describe 2026-12-19. This section describes what runs now. Approved by the maintainer the same day.

**Database.** 0025–0030 applied, one live migration per file. Header comments were left out of the applied text. `billing_settings` is
otherwise unchanged (`allow_demo_on_live` is still true); `payouts_enabled` is false; both PayMongo gateways exist and are disabled.

| Kind | Objects | md5 (repo = live) |
|---|---|---|
| columns | 39 | `6c283f820a7d66828a1dcb9b1ba2e78a` |
| constraint | 200 | `5edfe938fa6442db57181a36cbfb232e` |
| function | 144 | `b179f0192346ed05d961136f160d4b6e` |
| function_acl | 144 | `9f6a230829137d9d55aa106db4d9711e` |
| index | 96 | `84937d15f8a20f2ceed0a746d43c0558` |
| policy | 33 | `db32a53513b70e0f7f8210027f6baadd` |
| rls | 38 | `e8e6e8fae7aa8a5876b8b29ba4041d6c` |
| table_grant | 24 | `0bc4ef28c3ef9e4244f238bd1e27a87f` |
| trigger | 11 | `16d8324ea9974809b6aae1c4746797b4` |
| view | 1 | `42a919a470dc53d5009d7ab854d63c7e` |

**Worker.** Version `f1791cdc-3125-4035-bc45-e25b1e4f3a5d`, uploaded through the Cloudflare connector. Source SHA-256
`8af8ac5d0e2774ece8dbe35e849b14cbeaa2c0760802943f7e17b1c0a618dbc0`, which is the `ac468a0` build with some variables renamed to make the
upload small; minifying both gives the same bytes. Variables equal `wrangler.jsonc`, the three secrets were kept, and localhost is no longer an
allowed origin. The schedule was not set. `/health` says `test`; `/test` answers 200; the route probe gives 71 passed, 0 failed.
Rollback: version `cb512eec-0141-4dee-b693-c55297e7e0c5`.

**Website.** Pages preview deployment `b541be76` of `ac468a0`, with five public preview variables: `VITE_CHARGING_API_URL`,
`VITE_OWNER_API_ON_WORKER`, `VITE_CONTROL_API_ON_WORKER`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (the publishable key).
Production deployments stay off and production variables were not changed.
Rollback: remove the five variables and rebuild.

## 7. Deploy of 2026-12-24, approved by the maintainer

**Worker.** Version `950ffd78-a725-4c26-abc2-a362671a702e` from `7eb6701`, uploaded through the Cloudflare connector. Source SHA-256
`2c239f3f6a49d50435dda2297399a9a877c1e8dad3c9e70c69f954f2474f87fb`. The code is version `f1791cdc` with one change, the charger address rule
(AX-OCPP-005); a fresh build of both commits differs only there. Variables and secrets are unchanged.
Checked live with an ID nobody registered: `/ocpp/<ID>` and `/ocpp/<ID>/<ID>` both answer "Unknown charger", two different IDs answer "Not Found".
The route probe gives 71 passed, 0 failed. Rollback: version `f1791cdc-3125-4035-bc45-e25b1e4f3a5d`.

**Website.** The integration-branch address serves the new logo, the new icon and the open-data stations.

**Database.** Migration 0031 was applied on 2026-12-23. The live function equals the file and its permissions did not change.

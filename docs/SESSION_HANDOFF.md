# Session handoff

1. **Last completed (2026-12-19, second session), commits 171915e → ac7bc9b on `migration/cloudflare`:**
   - **Live state reconciled** (171915e). Another session had already applied 0008–0023 live (+ test toggle
     `0024_live_test_free_demo`, `allow_demo_on_live = true`) and uploaded Worker v12 (ENVIRONMENT=production,
     OWNER/CONTROL on). Schema fingerprint (`supabase/tests/schema_fingerprint.sql`, `schema_drift.sh`): repo ≡ live
     on all 9 object kinds after adding the former live-only hardening as `0024_harden_legacy_functions.sql`.
     `wrangler.jsonc` OWNER/CONTROL now `true`. Record: `docs/deployment/LIVE_STATE_VERIFICATION.md`.
   - **Cloudflare permissions:** session proxy token = Workers read only (every write "No access"); the Cloudflare MCP
     connector has Workers Scripts write (probe passed auth). Needed: *Workers Scripts: Edit* (+ *Account Settings: Read*).
   - **Web ↔ Worker contract** (9c9ef94): 60 calls in `packages/shared/src/web-worker-calls.ts`; web test 4/4, Worker
     router test 3/3, live v12 probe 64/64 (`scripts/verify-worker-routes.mts`).
   - **Reconciliation gaps** (a327ead): migration 0025 (3 kinds + capture check on refunded payments), SQL 14/14,
     Control labels. **Not applied live.**
   - **Pilot prep** (5afd052): `supabase/tests/pilot_preflight.sql`, run live: 3 FAIL (no admin, no approved owner,
     no approved real station). PILOT_ACCEPTANCE.md corrected.
   - **E2E** (27cfcb6): mock browser 126/126, real stack 122/122. **Test flake fix** (ac7bc9b).
2. **Base commit:** 3badb24.
3. **Tests (local):** typecheck; `npm test` 96; Worker 71 + 121 + 10; `sql_check.sh` 16 suites / 569 checks, 0 failed;
   `rls_check.sh` 13/13; mock browser 126/126; real stack 122/122. **CI:** run 50467995600 on ac7bc9b, 6/6 jobs green.
4. **Next (needs approvals or people):**
   a. Decide the test Worker's ENVIRONMENT (repo `test` = /test console on; live v12 `production`), then redeploy
      (new token with Workers Scripts: Edit, or via the MCP connector).
   b. Apply 0025 live, then re-run the fingerprint.
   c. Create the first super admin (SQL in PILOT_ACCEPTANCE.md), an owner account; re-run `pilot_preflight.sql`.
   d. Signed-in live run of the contract once accounts exist.
   e. Physical charger visit (PILOT_ACCEPTANCE.md checklist). Set `allow_demo_on_live = false` before real money.
5. **Resume:** `git fetch origin migration/cloudflare && git checkout migration/cloudflare && npm ci && npm run typecheck && npm test && npm run test:worker && bash supabase/tests/sql_check.sh`
6. **Uncommitted work:** none.

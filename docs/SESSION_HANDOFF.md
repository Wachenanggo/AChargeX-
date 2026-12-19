# Session handoff

1. **Last completed (2026-12-19, second session):** live state reconciled. Found that another session had already
   applied 0008–0023 to the live project (plus test toggle `0024_live_test_free_demo`) and uploaded Worker v12.
   Built a schema fingerprint (`supabase/tests/schema_fingerprint.sql`, `schema_drift.sh`); repo ≡ live on all
   9 object kinds after adding the former live-only hardening as `0024_harden_legacy_functions.sql`.
   Cloudflare: proxy token read-only for Workers; MCP connector has Workers Scripts write.
   `wrangler.jsonc` OWNER/CONTROL flags now `true` to match live. Record: `docs/deployment/LIVE_STATE_VERIFICATION.md`.
2. **Base commit:** 3badb24.
3. **Tests run:** typecheck; `npm test` 96; Worker 71 + 121 + 10; `sql_check.sh` 16 suites, 0 failed (569 checks);
   `rls_check.sh` 13/13; schema drift vs live: equal.
4. **Also done:** web ↔ Worker contract (60 calls) — web test 4/4, Worker router test 3/3, live probe 64/64
   (`scripts/verify-worker-routes.mts`). Reconciliation gaps: migration 0025 (3 new kinds + refunded-capture check), SQL 14/14, Control labels; **not applied live**.
   Pilot prep: `supabase/tests/pilot_preflight.sql` (read-only; live: 3 FAIL = no admin, no approved owner, no approved
   real station), PILOT_ACCEPTANCE.md corrected (command support, wrong SQL columns, admin bootstrap).
   E2E: mock browser 126/126 (0025 labels), real stack 122/122 (0025: no false positives on paid / late-paid / failed
   paths; DEMO-on-real-charger listed). CI on a327ead/5afd052 failed one real-stack assertion that predates 0025
   (expected no entry for a settling payment; this stack runs allow_demo_on_live, so the new informational kind
   appears) — fixed in the next commit.
   **Next:**
   signed-in live run once test accounts exist.
5. **Blockers / approvals:** ENVIRONMENT for the test Worker redeploy (test vs production); live owner/admin test
   accounts; revert `allow_demo_on_live` before real money; payment gateway; physical charger.
6. **Resume:** `git fetch origin migration/cloudflare && git checkout migration/cloudflare && npm ci && npm run typecheck && npm test && npm run test:worker && bash supabase/tests/sql_check.sh`
7. **Uncommitted work:** none.

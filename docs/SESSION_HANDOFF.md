# Session handoff

**Purpose:** where the last session stopped and what to do next. Rewrite it at the end of each session; Git keeps the old versions.

**Updated:** 2026-12-25

## Last session

- PRs #18 to #22 were merged into `migration/cloudflare` (`7eb6701`) with the maintainer's approval: car and password settings, open-data
  stations on Find, Gold Cable charger setup, and the new logo.
- The Worker was deployed to the test account and migration 0031 applied to the test project.
- Working address: `https://migration-cloudflare.achargex.pages.dev`. No signed-in live run yet.
- PRs #24 and #25 were merged (`903e711`): 398 open-data stations, trip planner, driving view, cost log, saved stations. All work on the test site. Not live: station reports and Control's directory (migration 0032 and Worker), and the monthly update (0033, key, `STATION_JOBS`). The maintainer disconnected Supabase and Cloudflare for now.
- AX-CTL-002 built on `feat/control-tools`: start from Control, diagnostic files, alert emails, roles (migration 0034). Tested locally, not merged, not live. The branch also carries the notes of `docs/after-pr-25`, so that branch is no longer needed.
- Exact versions, checks and rollbacks: [live state](deployment/LIVE_STATE_VERIFICATION.md) sections 6 and 7.

## Next action

0. AX-CTL-002: merge its PR when the maintainer says so. With approval and reconnected accounts apply 0032, 0033 and 0034 in order, then deploy the Worker, then open Control as a super administrator and try each tool on a `CF-TEST-*` charger.
   AX-GO-007 and AX-GO-009: with approval and reconnected accounts follow "Turn it on" in `docs/EVCS_SYNC_OPERATIONS.md`. The maintainer sends the DOE request letter.
   For the monthly update follow "Monthly update" in the same document and watch the first run.
1. AX-OCPP-002: the maintainer asks Gold Cable the four questions in `docs/deployment/GOLD_CABLE_CHARGER.md`. The answers decide if the charger can connect.
2. AX-OPS-002: the maintainer has signed up. Two accounts exist, both drivers. They must say which one becomes admin and approve it.
3. AX-QA-001: the signed-in live run with that admin, an owner and a driver. It also closes AX-DEP-007.

There is no `READY` task. Do not start new features to fill the gap.

## Waiting for the maintainer

Exact decisions are in the blocked records of [TASK.md](../TASK.md). Besides the steps above:

- AX-DEP-005: delete merged branches, close PR #2, choose the default branch, turn on protection.
- AX-PAY-001: provider, business registration, bank and merchant accounts, test keys; exact payment or prepay with refund; refunds under ₱1.
- AX-OPS-006: lawyer and accountant, before collecting money for owners.
- AX-OPS-004: on-call person, a place for backups. AX-SEC-003: a Supabase Auth setting.
- AX-QA-003: a person with a screen reader. AX-OCPP-002: a real charger.

## Good to know

- The trip planner uses `routing.openstreetmap.de`: one request a second, no heavy use, credit required. Tests use a made-up route.
- PayMongo has never been called. Its answers in the tests are written from its documentation.
- The first database requests to Supabase can time out. On 2026-12-23 they worked after a few calls to its public REST address.
- Hosted sessions cannot delete branches (HTTP 403). They can open the test site and Worker since 2026-12-23. For Node scripts set `NODE_USE_ENV_PROXY=1`.
- Setup: `npm ci --no-audit --no-fund`, then the commands in [CLAUDE.md](../CLAUDE.md). A preview server left running on port 4173 makes browser tests check an old build.

**Uncommitted work:** none.

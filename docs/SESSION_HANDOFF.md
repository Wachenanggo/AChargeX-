# Session handoff

**Purpose:** where the last session stopped and what to do next. Rewrite it at the end of each session; Git keeps the old versions.

**Updated:** 2026-12-23

## Last session

- PRs #4 to #14 were merged into `migration/cloudflare` with the maintainer's approval. Checks on the result (`1a6c3df`) are green.
- The merged payment code was read again. Four gaps were fixed in PR #15 (AX-PAY-007, migration 0030).
- The documents were reconciled with GitHub in PR #16, based on #15 (AX-OPS-008). The branch inventory is in that task.
- The maintainer reported that the site does not work. Cause: no public address is connected to a backend (AX-DEP-007).
- Nothing was deployed and no live system was changed.

## Next action

1. Fix any failed check or review comment on PRs #15 and #16.
2. With the maintainer's approval, merge #15 first, set the other PR's base to `migration/cloudflare`, wait for CI, then merge it. Set AX-PAY-007 and AX-OPS-008 to `DONE`.
3. To get a working site, ask for approval for each step, in this order:
   1. AX-DB-001: check that the database answers, take a backup, apply 0025–0030.
   2. AX-DEP-004: choose the test Worker's mode and deploy it.
   3. AX-DEP-007: set the preview variables on Cloudflare Pages and rebuild.
   4. AX-OPS-002: staff sign-up and promotion. Then AX-QA-001, the signed-in live run.

There is no `READY` task. Do not start new features to fill the gap.

## Waiting for the maintainer

Exact decisions are in the blocked records of [TASK.md](../TASK.md). Besides the steps above:

- AX-DEP-005: delete merged branches, close PR #2, choose the default branch, turn on protection.
- AX-PAY-001: provider, business registration, bank and merchant accounts, test keys; exact payment or prepay with refund; refunds under ₱1.
- AX-OPS-006: lawyer and accountant, before collecting money for owners.
- AX-OPS-004: on-call person, a place for backups. AX-SEC-003: a Supabase Auth setting.
- AX-QA-003: a person with a screen reader. AX-OCPP-002: a real charger.

## Good to know

- PayMongo has never been called. Its answers in the tests are written from its documentation.
- Database requests to Supabase from hosted sessions timed out three times on 2026-12-23, although the project reports itself healthy.
- Hosted sessions cannot delete branches (HTTP 403) or open `*.pages.dev`.
- Setup: `npm ci --no-audit --no-fund`, then the commands in [CLAUDE.md](../CLAUDE.md). A preview server left running on port 4173 makes browser tests check an old build.

**Uncommitted work:** none.

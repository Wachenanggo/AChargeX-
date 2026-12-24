# Session handoff

**Purpose:** where the last session stopped and what to do next. Rewrite it at the end of each session; Git keeps the old versions.

**Updated:** 2026-12-23

## Last session

- PRs #4 to #17 were merged into `migration/cloudflare` (`ac468a0`) with the maintainer's approval.
- The maintainer reported that the site does not work, and approved the three steps that fix it. All three are done on the **test** systems:
  migrations 0025–0030, the Worker in `test` mode, and the website preview connected to it.
- Working address: `https://migration-cloudflare.achargex.pages.dev`. Checked as a guest only. It shows no stations, because none is approved.
- Exact versions, checks and rollbacks: [live state](deployment/LIVE_STATE_VERIFICATION.md) section 6.

## Next action

1. AX-OCPP-005 (in review): with approval, merge the PR and deploy the Worker to the test account. Ask Gold Cable the three questions in `docs/deployment/GOLD_CABLE_CHARGER.md`.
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

- PayMongo has never been called. Its answers in the tests are written from its documentation.
- The first database requests to Supabase can time out. On 2026-12-23 they worked after a few calls to its public REST address.
- Hosted sessions cannot delete branches (HTTP 403). They can open the test site and Worker since 2026-12-23. For Node scripts set `NODE_USE_ENV_PROXY=1`.
- Setup: `npm ci --no-audit --no-fund`, then the commands in [CLAUDE.md](../CLAUDE.md). A preview server left running on port 4173 makes browser tests check an old build.

**Uncommitted work:** none.

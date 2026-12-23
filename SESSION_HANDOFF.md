# Session handoff

**Purpose:** where the last session stopped and what to do next. Rewrite it at the end of each session; Git keeps the old versions.

**Updated:** 2026-12-23

## Last session

Every task that needs no approval, account or hardware is done and in a pull request. Nothing was merged or deployed, and no live system was changed.
The pull requests are stacked: each one starts from the one above it.

| PR | Branch | Tasks |
|---|---|---|
| #4 | `claude/friendly-cori-6z3h5d` | AX-OPS-003 process and documents |
| #5 | `security/dependency-advisories` | AX-SEC-004 |
| #6 | `feat/paymongo-adapter` | AX-PAY-004, migration 0026 |
| #7 | `feat/owner-ledger` | AX-PAY-005, migration 0027 |
| #8 | docs/payment-provider-pack | AX-PAY-001 provider comparison and application texts |
| #9 | `qa/accessibility` | AX-QA-002 |
| #10 | `security/ci-scanning` | AX-SEC-005 |
| #11 | `fix/late-payment-refund` | AX-PAY-006, migration 0028 |
| #12 | `ops/restore-rehearsal` | AX-OPS-007 |
| #13 | `feat/worker-frame-log` | AX-CTL-001, migration 0029 |
| #14 | `feat/opening-hours` | AX-NET-001, AX-GO-001 |

## Next action

1. Read review comments on #4 to #14 and resolve them on the branch they belong to, then merge that branch into the later ones.
2. When the maintainer approves merging: merge in the order above with merge commits, not squash. After each merge, set the next PR's base to `migration/cloudflare` and wait for CI.
3. Set the merged tasks to `DONE`. Then ask for approval for AX-DB-001 (migrations 0025–0029), and after it AX-DEP-004 (deploy the test Worker).

## Waiting for the maintainer

The exact decisions are in the blocked records of [TASK.md](TASK.md). In order of effect:

1. Review and merge the pull requests.
2. AX-DB-001, then AX-DEP-004: live migrations, Worker mode, deploy.
3. AX-OPS-002: staff sign-up and promotion. Payouts need two admins.
4. AX-PAY-001: provider, business registration, bank account, merchant account, test keys; exact payment or prepay with refund; refunds under ₱1.
5. AX-OPS-006: lawyer and accountant, before collecting money for owners.
6. AX-OPS-004: on-call person, a place for backups, approval for the first live backup.
7. AX-DEP-005: branches and protection; closing PR #2, whose useful parts are in #10.
8. AX-QA-003: a person with a screen reader. AX-OCPP-002: a real charger.

## Good to know

- PayMongo has never been called. Its answers in the tests are written from its documentation.
- Supabase did not answer on 2026-12-23 (two timeouts). Check that the project is running before AX-DB-001.
- Setup: `npm ci --no-audit --no-fund`, then the commands in [CLAUDE.md](CLAUDE.md). A preview server left running on port 4173 makes browser tests check an old build.

**Uncommitted work:** none.

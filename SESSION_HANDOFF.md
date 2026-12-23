# Session handoff

**Purpose:** where the last session stopped and what to do next. Rewrite it at the end of each session; Git keeps the old versions.

**Updated:** 2026-12-23

## Last session

- **Task:** AX-OPS-003, SDLC and governance cleanup. Documentation, plus one document check in CI. No application code changed.
- **Branch:** `claude/friendly-cori-6z3h5d`, from `migration/cloudflare` at `44012e6`. Its PR targets `migration/cloudflare`.
- **State:** `IN_REVIEW`. What changed and what was tested: [final report](docs/audits/2026-12-23-sdlc-final-report.md).
- **Live systems:** only read, nothing changed.

## Next action

1. If the AX-OPS-003 PR is merged, set AX-OPS-003 to `DONE`. If it has comments, resolve them first.
2. Start **AX-SEC-004** from the updated `migration/cloudflare`, on branch `security/dependency-advisories`:
   update `ws` in `apps/ocpp` and `react-router-dom` in `apps/web`, then follow the record in [TASK.md](TASK.md).

## Waiting for the maintainer

The exact decisions are in the blocked records of [TASK.md](TASK.md):

- AX-DEP-005: branch migration, default branch, `develop`, PR #2, branch protection
- AX-DEP-004: test Worker mode, and approval to redeploy
- AX-DB-001: approval to apply migration 0025
- AX-OPS-002: staff sign-up and approval to promote it

## Good to know

- Supabase did not answer on 2026-12-23 (two timeouts). Check that the project is running before AX-DB-001.
- Cloudflare writes: on 2026-12-19 the session token could only read Workers; the Cloudflare connector could write. Either way, a deploy needs approval.
- Setup: `npm ci --no-audit --no-fund`, then the commands in [CLAUDE.md](CLAUDE.md).

**Uncommitted work:** none.

# SDLC cleanup — final report, 2026-12-23

- **Task:** AX-OPS-003
- **Base:** `44012e6` on `migration/cloudflare`
- **Before:** [documentation audit](2026-12-23-documentation-audit.md). This is a dated record; do not update it.

## Result

| Definition of done | Result |
|---|---|
| One project status, one backlog, one lifecycle | Yes: `PROJECT_STATUS.md`, `TASK.md`, `SDLC.md` |
| Branch and PR rules consistent | Written and consistent. **GitHub does not enforce them yet** (AX-DEP-005) |
| Testing, release and deployment gates defined | Yes: `docs/testing`, `docs/releases`, `DEPLOY.md` |
| Security approvals explicit | Yes: `SDLC.md` sections 6 and 7 |
| Claude can resume without guessing | Yes: start and end routines in `CLAUDE.md`, exact next action in `SESSION_HANDOFF.md` |
| Documentation consistent | Links, paths, task IDs and statuses are checked by a script. Meaning still needs a person |
| Application functionality preserved | No file changed under `apps/`, `packages/`, `supabase/` or `deploy/` |

## How the findings were handled

| Findings | Outcome |
|---|---|
| D1–D3 duplicates | One owner per fact; six documents archived with a banner (one of them copied from PR #2) |
| C1–C4 conflicts | Integration and production branches stated once; PR #2's decision renumbered ADR-004; one status vocabulary; ADR-005 records the Cloudflare direction and awaits acceptance |
| O1–O6 outdated statuses | Corrected against source and live evidence |
| R1–R5 requirements and tasks | Requirements baseline, task template, new IDs for untracked work, legacy IDs mapped |
| R6 missing evidence | Still missing. Each item has a task |
| P1–P4 deployment | `DEPLOY.md` leads with Cloudflare. The Node 20/22 difference is documented, not changed |
| T1 dependency advisories | AX-SEC-004, the next task |
| T2 two migrations numbered 0024 | Explained in the live state record; no rename, because one is applied live |
| T3 `allow_demo_on_live` | In open risks and in the criteria of AX-PAY-001 |
| T4 commits only on `main` and `develop` | AX-DEP-005 |
| G1–G4 release gates | Release levels, record template, changelog and incident process created |

## Branches

| Branch | Action |
|---|---|
| `chore/engineering-foundation-and-deployment` | Merged earlier as PR #1. Safe to delete; last commit `af89f50753ec7820c19697c82c678553d7623dcd` |
| `feat/cloudflare-ocpp-durable-objects` | Combined into the cleanup branch by a merge that keeps the newer file. Safe to delete; last commit `b5f17d9` |
| `chore/controlled-deployment-architecture` | Documents combined. Kept: PR #2 is open, and its scanning files belong to AX-SEC-005 |
| `develop` | Kept: same commit as `main`; decision in AX-DEP-005 |
| `claude/nice-meitner-26a3s1` | Kept: default branch and GitHub Pages source |
| `main`, `migration/cloudflare` | Kept |

No branch was deleted: GitHub access in this session refused it (HTTP 403). The two safe deletions are listed in AX-DEP-005.

## Checks run

| Check | Result |
|---|---|
| `node scripts/check-docs.mjs` | Passes; deliberate errors are caught |
| Typecheck; `npm test`; Worker tests | OK; 96/96; 71 + 121 + 10, on the base commit. No source file changed after that |
| Full CI on the PR | See the PR. It is the evidence for the final commit |

Not run locally: browser E2E, SQL suites and Docker build. CI runs them.

## Limits of this work

- Live Supabase could not be reached, so its state is the one recorded on 2026-12-19.
- GitHub Environments, Actions variables and Dependabot settings were not accessible.
- No live service, branch protection or default branch was changed.
- The requirements baseline and ADR-005 were written from existing material and need the maintainer's review.

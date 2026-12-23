# Documentation audit — 2026-12-23

- **Purpose:** what was wrong before the SDLC cleanup (AX-OPS-003). This is a dated record; do not update it.
- **Audited commit:** `44012e6` on `migration/cloudflare`.
- **Method:** read the root documents, `docs/`, skills, templates and workflows; compared them with the source and configuration;
  read-only checks of GitHub, Cloudflare and Render. Nothing was changed on any service.
- **Outcome of the cleanup:** [final report](2026-12-23-sdlc-final-report.md).

## Facts checked against the real system

| Fact | Evidence |
|---|---|
| GitHub default branch is `claude/nice-meitner-26a3s1`; `migration/cloudflare` is 130 commits ahead of it and contains all of it | GitHub API, `git rev-list` |
| No branch is protected and there are no rulesets | `branches/*/protection` → 404 "Branch not protected"; `rulesets` → `[]` |
| No tags or GitHub releases exist; `package.json` version is `0.1.0` | GitHub API |
| Cloudflare Pages project `achargex`: production branch `main`, production deployments off, previews on for all branches | Cloudflare API |
| Pages preview has only the `NODE_VERSION` variable, so previews run without a backend | Cloudflare API |
| Worker `achargex-ocpp` last modified 2026-12-19 07:38 UTC (still v12); no production Worker exists | Cloudflare API |
| No AChargeX service exists in the connected Render workspace | Render API |
| GitHub Pages answers 200; last deployment from `claude/nice-meitner-26a3s1` at `a085685` (2026-12-17), so it does not show the migration work | HTTP check, deployments API |
| Live Supabase state was **not** re-checked: two connection timeouts on 2026-12-23. The last evidence is 2026-12-19 | Supabase connector |
| Baseline on `44012e6`: typecheck OK; `npm test` 96/96; Worker 71 + 121 + 10 | run locally 2026-12-23 |

Not accessible from this session: GitHub Environments, Actions variables, Dependabot alert settings.

## Findings

### 1. Duplicate documentation

| # | Finding |
|---|---|
| D1 | Project status lived in five places: `TASK.md`, `ROADMAP.md`, `docs/PROJECT_COMPLETION_STATE.md`, `docs/deployment/ACHARGEX_COMPLETION_STATUS.md`, `ARCHITECTURE.md` |
| D2 | Release checklists lived in `DEPLOY.md`, `FREE_SUBDOMAIN_SETUP.md`, `FREE_FIRST_DEPLOYMENT.md` and `SECURITY_PLAN.md`, with no statement of which one governs |
| D3 | Workflow rules were repeated in `CLAUDE.md`, `SDLC.md` and the skills |

### 2. Conflicting instructions

| # | Finding |
|---|---|
| C1 | Integration branch: `migration/cloudflare` in practice; `develop` in PR #2; the default branch is a third one |
| C2 | Production branch: `main` in Cloudflare and `CLOUDFLARE_WORKERS.md`, but `FREE_SUBDOMAIN_SETUP.md` told the reader to confirm `migration/cloudflare` |
| C3 | Two different ADRs numbered 003: live updates (integration branch) and controlled release (`main`, PR #2) |
| C4 | Three status vocabularies, in `TASK.md`, the completion state and the completion status |

### 3. Outdated statuses

| # | Finding |
|---|---|
| O1 | `ARCHITECTURE.md`, `ROADMAP.md`, `TASK.md`, `FREE_SUBDOMAIN_SETUP.md` and `cloudflare-owner-operator-api.md` said `OWNER_API`/`CONTROL_API` are off and 0008–0016 are not live. `wrangler.jsonc` has them on, and live verification on 2026-12-19 found 0001–0024 live |
| O2 | `PROJECT_COMPLETION_STATE.md` contradicted itself on 0017: "not applied live" and "live has 0001–0023" |
| O3 | `CLOUDFLARE_WORKERS.md` said the workers.dev address is disabled, and that owner and operator functions exist only on Node |
| O4 | `CLAUDE.md` did not mention `apps/ocpp-worker`, the main backend of the migration, or `npm run test:worker` |
| O5 | `AX-OCPP-001` said "Not started" although the SAP simulator and tzi-OCTT runs exist |
| O6 | `AX-ENG-001` was still "in review" although PR #1 merged on 2026-11-30 |

### 4–7. Requirements, acceptance criteria, task IDs, evidence

| # | Finding |
|---|---|
| R1 | There was no requirements document; requirements were implied by the master plan milestones |
| R2 | `AX-SEC-*`, `AX-PAY-001`, `AX-OCPP-001` and `AX-DEP-*` were table rows without acceptance criteria |
| R3 | `AX-CF-001` had grown to roughly 90 lines covering many finished and open items, so the next action was hard to find |
| R4 | Nine ID families were in use (CF, ENG, DEMO, HOST, UI, RESP, MAP, FLOW, REL) outside the agreed set |
| R5 | Open work had no ID: migration 0025, first admin/owner accounts, test Worker environment decision, leaked-password protection, notification activation |
| R6 | No evidence exists for: real Realtime, signed-in live calls, physical charger, screen reader, backup restore, load |

### 8. Incorrect deployment assumptions

| # | Finding |
|---|---|
| P1 | `DEPLOY.md` presented Render as option A although no AChargeX Render service exists, and it did not describe Cloudflare, the active target |
| P2 | `README.md` said GitHub Pages publishes "on every push"; it publishes only from two named branches |
| P3 | PR #2 deploys to self-hosted runners on an Oracle/Docker host. That conflicts with the Cloudflare direction. Its staging and production jobs on `main` and `develop` were cancelled, and never deployed |
| P4 | CI uses Node 22 but Cloudflare Pages was documented as Node 20 |

### 9. Untracked technical debt

| # | Finding |
|---|---|
| T1 | `npm audit`: 25 advisories (5 critical, 10 high), 3 of them in runtime dependencies (2 high: `ws`, `react-router`). No CI gate on the integration branch. The security workflow on `main` and PR #2 fails |
| T2 | Two migrations named 0024 exist: the repo's `0024_harden_legacy_functions` and the live-only data toggle `0024_live_test_free_demo` |
| T3 | `allow_demo_on_live = true` on the live test project overrides a safety invariant and had no task to revert it |
| T4 | `main` and `develop` carry two commits that are not on `migration/cloudflare` |

### 10. Missing release gates

| # | Finding |
|---|---|
| G1 | No release levels, versioning rule, changelog or release record |
| G2 | No incident process or record location |
| G3 | No link between the security gates S0–S6 and a release decision |
| G4 | "Merge only after branch protection" was required, but no protection exists |

## Branch audit

| Branch | Unique commits vs `migration/cloudflare` | Finding |
|---|---|---|
| `main` (`e476f83`) | 2 | Cloudflare Pages production branch and target of PR #2. Keep |
| `develop` (`e476f83`) | 2, the same commit as `main` | Intended staging lane in PR #2; otherwise unused |
| `claude/nice-meitner-26a3s1` (`a085685`) | 0 | Fully contained, but it is the default branch and publishes GitHub Pages |
| `chore/controlled-deployment-architecture` (`8b61c2b`) | 3 | Open draft PR #2 |
| `chore/engineering-foundation-and-deployment` (`af89f50`) | 0 by content | Merged as PR #1 |
| `feat/cloudflare-ocpp-durable-objects` (`b5f17d9`) | 1 | One plan document; a newer version of the same file is on `migration/cloudflare` |

# AChargeX Software Development Lifecycle

**Purpose:** the mandatory process for every change. It says *how* work is done.
*What* to work on is in [TASK.md](TASK.md); *where the product stands* is in [PROJECT_STATUS.md](PROJECT_STATUS.md).

## 1. Principles

1. **Inspect before changing.** Trace the real route, runtime, data path, permissions and tests.
2. **Preserve working behaviour.** No rewrite, parallel implementation or new dependency without a written reason.
3. **Evidence over claims.** Report only commands actually run and results actually seen.
4. **Safety before convenience.** Demo/live separation, charger-confirmed state, server-side authorization and payment verification block a release.
5. **Small, reviewable changes** through a branch and a pull request.
6. **No production action by default.** See the approval gates in section 7.

## 2. Document ownership

Each fact has one home. Other documents link to it and do not repeat it.

| Information | Source of truth |
|---|---|
| Current readiness, live environment state | [PROJECT_STATUS.md](PROJECT_STATUS.md) |
| Tasks, backlog, task evidence | [TASK.md](TASK.md) |
| Product direction and milestones | [ROADMAP.md](ROADMAP.md) |
| Process, gates, Git rules | this file |
| Technical architecture | [ARCHITECTURE.md](ARCHITECTURE.md); decisions in [docs/decisions](docs/decisions/README.md) |
| Environments and deployment steps | [DEPLOY.md](DEPLOY.md) |
| Where the last session stopped | [docs/SESSION_HANDOFF.md](docs/SESSION_HANDOFF.md) |
| Release history | [CHANGELOG.md](CHANGELOG.md) |
| AI instructions and repository map | [CLAUDE.md](CLAUDE.md) |
| Requirements and the task template | [docs/requirements](docs/requirements/README.md) |
| Design references and contracts | [docs/design](docs/design/README.md) |
| Test strategy and evidence rules | [docs/testing](docs/testing/README.md) |
| Release levels and release record template | [docs/releases](docs/releases/README.md) |
| Incident process and records | [docs/incidents](docs/incidents/README.md) |
| Replaced documents kept as evidence | [docs/archive](docs/archive/README.md) |

`node scripts/check-docs.mjs` checks links, required files, task IDs and statuses. CI runs it.

## 3. Roles

| Role | Who | Can approve |
|---|---|---|
| Maintainer | the repository owner | merges, releases, and everything in section 7 |
| Engineer | a contributor or a Claude Code session | nothing; proposes and provides evidence |
| Reviewer | someone other than the author; today that is the maintainer | code review |
| Specialist | lawyer, accountant, electrical or security professional | their own subject only |

A Claude session never approves its own work and never counts as the independent reviewer of it.

## 4. Lifecycle

Every task goes through every phase in order. For a small or documentation-only change a phase may be brief,
but it is recorded as "not applicable: reason", never silently skipped.

| # | Phase | Inputs | Activities | Artifacts | Exit criteria | Responsible | Approval |
|---|---|---|---|---|---|---|---|
| 1 | Requirements | User need, roadmap milestone | Describe outcome, user, constraints | Task row in `TASK.md` | Requirement and user story are clear | Engineer | Maintainer for new scope |
| 2 | Analysis and feasibility | Task row | Trace existing code; list dependencies, risk class, unknowns | Task record with risk and dependencies | No unknown that blocks design; otherwise `BLOCKED` | Engineer | None |
| 3 | Architecture and design | Task record | Smallest viable change; migration, RLS and rollback plan; tests to write | Technical design in the task; ADR if it is a lasting decision | Acceptance criteria are testable → `READY` | Engineer | Maintainer for an ADR |
| 4 | Implementation | `READY` task | Branch, code, tests, docs in the same change | Commits on a task branch | Scope complete, tests written → PR opened | Engineer | None |
| 5 | Code review | PR with evidence | Check correctness, scope, security, migration, rollback | Review on the PR | Comments resolved | Reviewer | Reviewer |
| 6 | Automated testing | Reviewed commit | All CI jobs on the final commit | CI run link | All required checks green | Engineer | None |
| 7 | Security and QA | Green CI | Risk-class checks (section 6); visual, accessibility or manual checks | Evidence in the task | Every acceptance criterion has evidence | Engineer; Specialist if needed | Maintainer for section 7 subjects |
| 8 | Release approval | Tested tasks | Fill in the release record | `docs/releases/<version>.md` | Record complete for its level | Engineer | **Maintainer, explicit** |
| 9 | Deployment | Approved release | Follow `DEPLOY.md`; apply migrations first | Version ID, time, operator | Deployed version matches the approved commit | Person authorised by the maintainer | **Maintainer, explicit** |
| 10 | Post-deployment verification | Deployed version | Health, key workflows, logs, schema fingerprint | Results in the release record | Pass, or rolled back | Engineer | Maintainer accepts |
| 11 | Monitoring and maintenance | Live version | Watch errors, usage and alerts; handle incidents; patch dependencies | Incident records, follow-up tasks | Continuous | Maintainer | None |

Tasks that deploy nothing finish after phase 7; phases 8–11 then belong to the release that includes them.

## 5. Task status and evidence

### Status transitions

`BACKLOG → READY → IN_PROGRESS → IN_REVIEW → TESTING → APPROVED → DONE`

| To | Objective rule |
|---|---|
| `BACKLOG` | Row exists with ID, title, priority and risk |
| `READY` | Full record from the [template](docs/requirements/TASK_TEMPLATE.md); acceptance criteria testable; no open dependency |
| `IN_PROGRESS` | A branch exists and one owner is named |
| `IN_REVIEW` | PR open; scope complete; local checks recorded |
| `TESTING` | Review comments resolved; CI and risk-class checks running on the final commit |
| `APPROVED` | Every acceptance criterion has evidence, all required checks green, maintainer approved the PR |
| `DONE` | Merged to the integration branch and documents updated. If the task's scope includes a deployment, phase 10 passed too |
| `BLOCKED` | Names the exact blocker and who can remove it. Returns to its earlier status |
| `DEFERRED` | Postponed by a decision, with the reason |
| `CANCELLED` | Will not be done, with the reason or the replacing task |

A failure at any step moves the task back to `IN_PROGRESS`.

### Evidence levels

Status says where a task is in the process. Evidence says what has been proven. They are not interchangeable.

| Level | Meaning | Does **not** mean |
|---|---|---|
| IMPLEMENTED | Code exists | tested |
| TESTED | Automated tests cover it and passed on a named commit | verified on a real service |
| VERIFIED | Checked on the real service or hardware, with date | accepted for operation |
| ACCEPTED | Maintainer accepted it in operation | — |

### Merged and deployed

These are facts about a commit, not levels of proof. Record them separately, and never infer one from another.

| Fact | Recorded as | Where |
|---|---|---|
| Merged | PR number and merge commit on the integration branch | The task's evidence |
| Migration applied | Migration number, project and date | Environments table in [PROJECT_STATUS.md](PROJECT_STATUS.md) |
| Deployed | Version ID, environment, commit and date | The same table, and the release record |

A task can be `DONE` and merged while nothing is deployed. Its capability then stays TESTED: VERIFIED needs the deployed system.

CI passing does not mean production ready. Deployed does not mean operationally accepted.
A result from an older commit does not prove the current one.

## 6. Risk classes and mandatory checks

| Class | Additional checks |
|---|---|
| UI | Real route traced; screenshots looked at (390, 768, 1440 at least); 0 overflow at 320–1440; keyboard check; browser E2E |
| DATA (API, database) | Input validation; ownership checks; SQL tests as real roles; migration and rollback review; schema fingerprint |
| SECURITY (auth, roles, secrets) | Server-side enforcement; a negative test for each affected role; no secrets in bundles or logs |
| PAYMENT | Webhook signature, idempotency, capture ≤ hold, refunds, reconciliation; no card data stored |
| OCPP | Real WebSocket lifecycle; both protocol versions where applicable; charger-confirmed state; simulator isolation |
| DEPLOY | Image or bundle build; health check; environment and secret review; rollback tested or written |
| DOCS | `node scripts/check-docs.mjs` |

A task can have more than one class; all their checks apply.

### Subjects that always need a security review

Authentication, authorization, Supabase RLS, secrets, API security, OCPP security, remote charger commands,
payment processing, wallet accounting, personal information, file uploads, logging, backups and incident response.

The review is recorded in the task or PR: what was checked, the negative tests, findings and who reviewed.
Controls and gates S0–S6 are in the [security plan](docs/security/SECURITY_PLAN.md). Philippine legal, tax and
payment duties are listed in the [checklist](docs/legal/PH_COMPLIANCE_CHECKLIST.md). Never claim compliance
without evidence and a professional's review.

## 7. Explicit approval gates

These need the maintainer's explicit approval **each time**, naming the action and target. A merged PR, green CI
or an earlier approval is not enough.

| Gate | Examples |
|---|---|
| Real money | enabling a gateway, `PAYMENT_JOBS`, real refunds, any stored balance |
| Real chargers | connecting hardware, remote commands to it, `allow_demo_on_live` |
| Production data | live migrations, data changes, role promotion, restores, exports of personal data |
| Production deployment | Worker, Pages production, routes, DNS, custom domains |
| Security configuration | secrets, tokens, Supabase Auth settings, branch protection, default branch |

The live Supabase test project and the test Worker count as live systems: changing them needs approval too.

## 8. Git and pull requests

### Branches

| Branch | Role |
|---|---|
| `migration/cloudflare` | **Integration branch.** All task branches start here and PRs target it, until AX-DEP-005 is approved |
| `main` | Future production branch. No direct pushes |
| `develop` | Reserved by ADR-004 as a staging lane. Not in use |
| `claude/nice-meitner-26a3s1` | Current default branch and GitHub Pages source. Retire under AX-DEP-005 |

- Task branches: `feat/`, `fix/`, `security/`, `docs/`, `refactor/`, `test/`, `qa/`, `ops/`, `release/` + short name.
  Hosted Claude sessions may be required to use a `claude/…` branch; the same rules apply to it.
- Delete a task branch after its PR merges. Before deleting any other branch, check for unique commits, open PRs,
  workflows and hosting services that use it.
- Do not force-push shared branches, rewrite history or overwrite someone else's work.

### Commits

Small and focused, written as `type(scope): summary`. Never commit secrets, `.env` files, build output, or real customer or charger data.

### Pull requests

Every change reaches the integration branch through a PR using the [template](.github/pull_request_template.md). It needs:

- a linked task ID and its acceptance criteria;
- all required checks below green on the final commit; never merge with a failed check;
- review evidence, plus migration review and rollback plan when the database or a deployment is affected;
- a line under *Unreleased* in `CHANGELOG.md` when users or operators would notice the change;
- explicit maintainer approval to merge.

**Required checks** (names as GitHub shows them):

| Workflow | Check |
|---|---|
| CI | Typecheck, test and build |
| CI | Responsive UI screenshots (demo, 7 viewports) |
| CI | SQL migrations, owner and control APIs (local Postgres 16, rolled back) |
| CI | End to end on real services (Postgres 16 + PostgREST + Worker + scripted OCPP 1.6J charger) |
| CI | Docker image and Vercel frontend config |
| CI | SAP simulator → Worker (wrangler dev, 1 station, OCPP 1.6J) |
| Security checks | Dependency advisories |
| Security checks | Code scanning (CodeQL) |
| Cloudflare | Cloudflare Pages (branch preview build) |

**Stacked PRs:** when a PR needs another one that is not merged, base it on that branch and say so in its description. Merge from
the bottom with merge commits, not squash; after each merge, set the next PR's base to the integration branch.

**Current gap:** on 2026-12-23 no branch had protection or rulesets, so GitHub does not enforce these rules yet.
The proposed settings are in AX-DEP-005 and need the maintainer's approval.

## 9. Definition of done

- Acceptance criteria met, each with evidence.
- Tests relevant to the change pass on the final commit; no test was deleted, skipped or weakened to get there.
- Risk-class checks done; demo and live behaviour stay separate.
- Documentation, environment variable references and task status updated in the same change.
- Limitations and follow-up work have task IDs.

## 10. AI working rules

State which existing implementation will be reused before editing. Do not:

- create unused components, disconnected prototypes or duplicate domain logic or endpoints;
- replace a real integration with a fake success state, or show simulated data as live;
- change architecture for style, or add packages the current stack does not need;
- claim visual, hardware, payment, security or deployment verification that was not performed;
- re-audit finished tasks without new evidence that something changed.

When blocked: record the exact blocker in the task, then continue with an independent `READY` task.
The session start and end routines are in [CLAUDE.md](CLAUDE.md).

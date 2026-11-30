# AChargeX Software Development Lifecycle

This document is the operating contract for changes to the existing AChargeX monorepo. It supplements (does not replace) `CLAUDE.md` and the focused project skills under `.claude/skills/`.

## 1. Delivery principles

1. **Inspect before changing.** Trace the real route, runtime, data path, permissions and tests before editing.
2. **Preserve working product behavior.** No rewrite, replacement app, parallel implementation or dependency addition without a written reason.
3. **One milestone at a time.** Finish the active milestone's acceptance criteria before starting dependent work.
4. **Evidence over claims.** Report commands actually run, outputs, screenshots actually inspected and external services not configured.
5. **Safety before convenience.** Demo/live separation, OCPP state authority, server-side authorization and payment verification are release blockers.
6. **Reviewable changes.** Use a focused branch and pull request; do not push directly to the base branch.
7. **No production actions by default.** CI, preview and staging verification are allowed; production deployment, schema mutation, secret rotation and live charger/payment operations require explicit authorization.

## 2. Lifecycle

### Phase A — Intake and triage
- Capture the user outcome, affected product (Go, Network, Control, OCPP/platform), user roles and constraints.
- Link the roadmap milestone and create/update a task in `TASK.md` or a GitHub issue.
- Classify risk: UI-only, API/data, authorization/security, payments, OCPP/hardware, deployment/operations.
- Identify dependencies, credentials, migration impact and rollback strategy.

### Phase B — Discovery
- Read `CLAUDE.md`, relevant skill files and architecture docs.
- Trace the actual route/component and service implementation. Check current git state, branch, recent commits and existing tests.
- Inspect relevant design references and current screenshots before UI work.
- Record unknowns; do not invent provider behavior, live data or credentials.

### Phase C — Design
- State the smallest viable change and files likely to change.
- Document material architecture decisions in `docs/decisions/ADR-NNN-*.md`.
- Define acceptance criteria and tests before implementation.
- For data changes, specify migration, RLS, backfill and rollback.
- For deployment changes, document platform boundaries, environment variables, health checks and rollback.

### Phase D — Implementation
- Work on a task-specific branch from the current integration branch.
- Reuse existing components, domain rules, API contracts, tokens and dependencies.
- Keep changes scoped; avoid unrelated formatting and drive-by refactors.
- Add tests for changed behavior and regression cases.
- Update docs and task status in the same change.

### Phase E — Verification
Run the applicable gates and record exact results:
- `npm ci --no-audit --no-fund`
- `npm run typecheck`
- `npm test`
- `npm run build`
- Browser E2E and viewport screenshots for UI/route changes.
- RLS/security tests for schema, permissions or sensitive API changes.
- Docker build and container health smoke test for image/deployment changes.
- Vercel frontend build/config validation and Render blueprint review for hosting changes.

A check is **not run** unless it was actually executed. A test passing in a prior commit is not proof that it passes on the current branch.

### Phase F — Review and release
- Open a PR against the documented integration branch; use draft status while work is incomplete.
- Include scope, screenshots, test evidence, risks, configuration requirements and rollback.
- Resolve review comments and ensure required CI checks pass.
- Merge only after explicit maintainer approval and branch protection requirements.
- Deploy preview/staging first. Production deploy requires explicit approval, successful smoke checks and rollback readiness.
- After release, verify health, key workflows, logs and monitoring; update changelog and task/roadmap status.

## 3. Definition of done

A task may be marked complete only when:
- Its acceptance criteria are met with evidence.
- Tests and build relevant to the change pass.
- UI changes are rendered and visually inspected at required viewports.
- Authorization, ownership, audit and data-integrity rules are checked where applicable.
- Demo and live behavior remain clearly separated.
- Documentation and environment-variable references are current.
- Known limitations, unverified dependencies and follow-up work are recorded.
- PR is reviewed; merge/deploy status is stated accurately.

## 4. Risk gates

| Risk class | Mandatory additional checks |
|---|---|
| UI / responsive | Real route trace, keyboard/accessibility, screenshots at 390/768/1440 and relevant narrow width, E2E |
| API / database | Contract tests, validation, ownership checks, migrations and RLS tests |
| Auth / roles | Server-side enforcement, token verification, negative tests for each affected role |
| Payment / wallet | Provider webhook signature, idempotency, reconciliation, capture <= hold, no card data storage |
| OCPP / hardware | Both supported protocol versions where applicable, real WebSocket lifecycle, simulator isolation, charger-confirmed state |
| Deployment | Build image, health endpoint, environment/secret review, persistent storage and WebSocket behavior, rollback |

## 5. Branch and commit conventions

- Branches: `feat/<short-name>`, `fix/<short-name>`, `chore/<short-name>`, `docs/<short-name>`.
- Commits: imperative, scoped, e.g. `docs: define AChargeX delivery lifecycle`.
- Never force-push shared branches or rewrite existing history.
- Do not commit secrets, local env files, generated artifacts or real customer/charger data.

## 6. AI anti-slop contract

Before editing, state what existing implementation will be reused. Do not:
- create unused components or disconnected prototype screens;
- replace real integrations with fake success states;
- duplicate domain logic or API endpoints;
- add packages when the existing stack already solves the problem;
- change architecture solely for stylistic preference;
- mark TODOs, placeholders or simulated data as production-ready;
- claim visual, hardware, payment or deployment verification without evidence.

When blocked, stop at the boundary, explain the missing dependency and leave a reproducible task rather than fabricating a workaround.

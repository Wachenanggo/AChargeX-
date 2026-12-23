> **ARCHIVED 2026-12-23. Historical evidence, not current status or instructions.** Copied from PR #2 (`8b61c2b`). The self-hosted-runner lanes were never provisioned. The branch-promotion idea is carried by [ADR-004](../decisions/ADR-004-controlled-release.md); current procedures are in [DEPLOY.md](../../DEPLOY.md).

# AChargeX controlled deployment and operations runbook

**Status:** architecture implemented on `chore/controlled-deployment-architecture`; review required. Branches `main` and `develop` have been created from the architecture commit. The repository default branch has not been changed. No infrastructure, DNS, secrets, environment protection, or branch rules have been configured by this change.

## 1. Architecture and trust boundaries

AChargeX has three deployment surfaces:
- **Web frontend:** static React/Vite output. GitHub Pages is configured as a production-only static publisher.
- **Application/OCPP backend:** existing Node.js HTTP + WebSocket service. It needs a persistent Docker-capable host and WSS/TLS; it is not a static-host or Cloudflare Workers deployment.
- **Data/auth:** Supabase PostgreSQL/Auth/RLS. Staging and production must use separate Supabase projects and credentials.

Recommended release flow:

`feature/* | fix/* | chore/*` → PR → `develop` → staging validation → PR → `main` → production approval/deploy.

Render is a demo/preview lane only. Free services can sleep/restart and disconnect charger WebSockets. Payment functionality remains demo-only until a real payment provider integration and its security controls are completed.

## 2. What this repository now contains

| Path | Purpose |
|---|---|
| `.github/workflows/ci.yml` | Existing PR/branch quality checks: typecheck, tests, build, Docker build |
| `.github/workflows/pages.yml` | GitHub Pages publication from `main` only; manual dispatch is also guarded to `main` |
| `.github/workflows/deploy-staging.yml` | CI validation and deployment from `develop` to staging runner |
| `.github/workflows/deploy-production.yml` | CI validation and deployment from `main` to production runner |
| `.github/workflows/security.yml` | npm dependency audit and CodeQL analysis |
| `.github/dependabot.yml` | Weekly npm and GitHub Actions dependency update PRs |
| `.github/CODEOWNERS` | Review ownership baseline; replace/add responsible maintainers as team grows |
| `docs/deployment/CONTROLLED_DEPLOYMENT.md` | This architecture and operations runbook |
| `docs/decisions/ADR-003-controlled-release.md` | Decision record |
| `TASK.md` | Release readiness checklist |

The deployment workflows have explicit branch guards so a manual `workflow_dispatch` from another ref cannot deploy staging/production or publish Pages. CI is not a deployment approval.

## 3. Current GitHub branch state

- Original default branch: `claude/nice-meitner-26a3s1`.
- Architecture branch: `chore/controlled-deployment-architecture`.
- New `main` and `develop` branches were created from the architecture commit `e476f8302cbabcc4c970ad095e149fd847d40d02`.
- Draft PR #2 still targets the original default branch. Do not merge until branch migration and Pages ownership are reviewed.
- The GitHub repository default branch still needs to be changed manually to `main` after confirming the owner intends `main` to be the production branch. This action was not performed.

### Branch migration sequence

1. Review PR #2 and its workflows.
2. Confirm `main` and `develop` both contain the intended architecture baseline.
3. In GitHub repository Settings → General → Default branch, switch the default branch to `main`. Check repository integrations and open PRs after changing it.
4. Ensure PR #2 is still useful; because its head commit is already the ancestor of the newly created `main` and `develop` refs, it may be closed as superseded after the migration is confirmed rather than merged into the old default branch.
5. Set branch rules/rulesets on `main` and `develop` before inviting normal contributor work.
6. Use PRs from feature branches into `develop`; use a release PR from `develop` into `main`.

Do not delete the original branch until its history, open PRs, workflow runs, and external integrations have been checked.

## 4. Workflow behavior

### CI

The existing CI workflow runs on branch pushes and pull requests. It performs:
- `npm ci --no-audit --no-fund`
- `npm run typecheck`
- `npm test`
- `npm run build`
- Vercel static frontend configuration validation
- frontend workspace build and Docker image build

### Staging

On push to `develop` (or manual dispatch selected on `develop`):
1. A GitHub-hosted runner installs dependencies and runs typecheck, tests, build, and Docker build.
2. A dedicated self-hosted runner with labels `self-hosted, linux, staging` checks for the host-managed `apps/ocpp/.env`.
3. Compose builds and starts the service.
4. The workflow polls `/healthz` inside the `ocpp` container; failure prints recent Compose logs and fails the deployment.

### Production

On push to `main` (or manual dispatch selected on `main`):
1. The hosted validation job repeats typecheck, tests, build, and Docker build.
2. GitHub Environment `production` is entered.
3. GitHub waits for configured required reviewers before the protected deployment job proceeds.
4. A dedicated self-hosted runner labelled `self-hosted, linux, production` deploys the Compose stack and checks the in-container health endpoint.

The repository YAML references an Environment but cannot create its protection rules. Configure required reviewers and allowed deployment branches in GitHub Settings → Environments.

### GitHub Pages

Pages publishes from `main` only. The workflow also checks `github.ref` on both jobs, so selecting another branch in the manual dispatch UI does not publish it. Build-time `VITE_*` values are public and become part of browser assets; never place server secrets in them.

## 5. Required GitHub configuration (manual)

### Branch rules

For `main`:
- Require PR before merge; no direct pushes.
- Require CI checks and Security checks to pass.
- Require conversation resolution and dismiss stale approvals.
- Block force pushes and deletion.
- Prefer at least one independent approval; where the project has one maintainer, use the protected production Environment as an additional approval gate and arrange a second reviewer when possible.

For `develop`:
- Require PR before merge and successful CI.
- Block force pushes and deletion.
- Keep production secrets and production deployment runners inaccessible to develop.

Confirm the exact status-check names from a completed Actions run before selecting them in branch rules.

### Environments

Create `staging` and `production` in Settings → Environments:
- `staging`: restrict deployments to `develop`.
- `production`: restrict deployments to `main`; add required reviewers; prevent self-review where available.
- Do not copy production secrets into repository-wide variables or the staging environment.

### Self-hosted runners

Provision two different always-on Linux Docker hosts. Register one dedicated runner per host with only its environment label in addition to standard labels:
- staging host: `self-hosted, linux, staging`
- production host: `self-hosted, linux, production`

Do not share a runner between environments. Self-hosted runners execute repository workflow code; protect host access, use a dedicated low-privilege OS account where feasible, keep runners patched, and do not run untrusted fork PR jobs on them. The current workflows only use self-hosted runners for branch-gated deployment jobs.

Install Docker Engine and Compose plugin. Confirm the runner can invoke Docker. The runner's workspace must contain the repository checkout; provision `apps/ocpp/.env` in that checkout path before deployment, permissions 0600. The workflow checks presence and chmods the file but does not create or populate it.

## 6. Environment variables and secrets

Use separate values per environment. Refer to the current `apps/ocpp/.env.example` and `deploy/oracle/.env.example` as the source of required keys; do not copy actual secret values into this document or Git.

Rules:
- `SUPABASE_SERVICE_ROLE_KEY`, JWT signing secrets, charger credentials, payment API secrets, webhook secrets, and private keys are server-only.
- `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, and other `VITE_*` variables are public browser configuration, not secrets.
- Restrict CORS to exact frontend origins. Never use `*` for production.
- Keep `DEMO_MODE`, simulator, and unregistered charger allowances disabled in production.
- Use separate staging and production Supabase projects. Validate migrations and RLS policies in staging first.
- Rotate secrets if they have ever been committed, logged, or pasted into an untrusted location.

## 7. Infrastructure and networking

Before registering the deployment runners:
- Provision persistent staging and production Docker hosts; keep their data and credentials isolated.
- Point separate DNS names to each host.
- Ensure inbound HTTPS and WSS reach Caddy; restrict SSH/admin access.
- Verify Caddy certificates renew and survive host restart.
- Provide stable power, internet, monitoring, and backups. A single VM is a single point of failure.
- Verify the OCPP endpoint path and charger credential/identity mapping with a simulator before a physical charger is connected.
- Record monthly hosting, domain, database, backup, and connectivity costs. “Free-first” is not equivalent to an uptime guarantee.

The existing `deploy/oracle/docker-compose.yml` uses a local Compose build and Caddy reverse proxy. Its folder name is historical; it can be used on another Docker-capable Linux host after reviewing host-specific config.

## 8. Database, OCPP, and payment release gates

### Database
- Apply reviewed, versioned migrations in staging first.
- Verify tenant isolation, role permissions, RLS policies, and negative access tests.
- Back up production before migrations and test restore procedures.
- Prefer forward fixes or compensating migrations. Never automatically roll back a live database schema.

### OCPP / chargers
- Use TLS/WSS and unique credentials per charger.
- Confirm charger registration, authorization, heartbeat, status notifications, start/stop transaction flow, and reconnect recovery.
- Test network interruption and backend restart; reconcile open sessions after recovery.
- Do not enable unregistered chargers in production.
- A successful HTTP health check does not prove OCPP readiness or charger-session correctness.

### Payments
- Payment adapter currently remains demo-only.
- Before real money: implement a supported payment provider adapter; verify webhook signatures server-side; enforce idempotency; reconcile provider events with an append-only ledger; test refunds, failed payments, duplicate events, timeouts, and authorization/capture boundaries.
- Never store raw card numbers or CVVs.
- Do not represent wallet/demo balance as withdrawable or settled funds.

## 9. Deployment verification checklist

After each staging deployment:
- [ ] Workflow completed with expected commit SHA.
- [ ] HTTPS frontend loads and deep links refresh.
- [ ] `/healthz`, API configuration, and required API routes respond.
- [ ] CORS allows only staging frontend origin.
- [ ] Authentication, roles, tenant isolation, and RLS negative tests pass.
- [ ] OCPP simulator connects over WSS and completes start/stop flow.
- [ ] Restart/network-loss recovery reconciles charger state.
- [ ] Logs contain no secrets or personal/payment data beyond approved retention.

Before production approval, repeat the relevant checks using production systems and additionally:
- [ ] Reviewer approved the production Environment deployment.
- [ ] Production database backup and restore evidence is current.
- [ ] No demo flags or simulator allowances are enabled.
- [ ] Monitoring/alerts and incident contacts are ready.
- [ ] Physical charger reconnect and session reconciliation tested in a controlled window.
- [ ] Payment release gates are complete before accepting real payments.
- [ ] Rollback commit/image and recovery operator are identified.

## 10. Rollback and incident handling

1. Stop further deployments; retain workflow logs and the failing commit SHA.
2. Determine whether the fault is frontend, backend, database, network, charger, or payment-related.
3. For application code, redeploy the previous approved commit/image through the same controlled lane; do not bypass review.
4. For database changes, use a reviewed forward-fix or compensating migration. Restore a database backup only under a deliberate recovery plan that accounts for lost writes and charger/payment reconciliation.
5. After backend recovery, reconcile charger sessions, meter values, transactions, and provider events before reopening charging.
6. Record incident timeline, impact, corrective action, and follow-up tasks.

## 11. Known limitations and explicit non-claims

This repository change does not:
- change the repository default branch;
- configure GitHub branch rules or Environment reviewers;
- provision hosts, runners, DNS, TLS, monitoring, backups, or Supabase projects;
- create/rotate secrets or upload environment files;
- run a deployment or prove a charger has connected;
- make payments production-ready or guarantee uptime/high availability.

Deployment workflows will remain pending until the matching runner and environment prerequisites are configured. Render remains for demos only. A green CI run is not authorization to operate physical chargers or accept real payments.

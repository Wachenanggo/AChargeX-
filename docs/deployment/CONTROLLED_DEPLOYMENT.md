# AChargeX controlled deployment

## Release lanes

`feature/*`, `fix/*`, and `chore/*` branches → pull request → `develop` → staging → pull request → `main` → production.

- CI runs typecheck, tests, build, and Docker image validation for pull requests and branch pushes.
- `develop` is the staging release lane. The staging workflow deploys only to a runner labelled `self-hosted, linux, staging`.
- `main` is the production release lane. The production workflow deploys only to a runner labelled `self-hosted, linux, production` and uses the GitHub `production` Environment.
- Configure required reviewers on the GitHub `production` Environment. The approval gate is enforced by GitHub, not by this repository file.
- GitHub Pages now publishes only from `main`. Its workflow_dispatch trigger is a deliberate manual override; restrict who can run workflows in repository settings.

## Runner and host prerequisites

This repository does not provision servers or create GitHub Environments. Before enabling either deployment lane:

1. Provision separate, persistent staging and production Linux Docker hosts.
2. Register a dedicated self-hosted GitHub Actions runner on each host. Apply exactly one environment label: `staging` or `production`, plus the standard `self-hosted` and `linux` labels. Do not use the same runner for both environments.
3. Install Docker Engine and the Compose plugin. Restrict runner service accounts and host access.
4. Provision the host-local `apps/ocpp/.env` file in the runner's checked-out workspace path, mode 0600. Keep secrets out of GitHub workflow logs and repository files. Use separate Supabase projects/credentials for staging and production.
5. Confirm the compose stack's public hostname, Caddy DNS/TLS, firewall, backup, monitoring, and restore plan. The current Compose file builds the app on the target host and exposes HTTPS/OCPP through Caddy.
6. Create GitHub Environments named `staging` and `production`. Add required reviewers to `production`; limit deployment branches to `main`. Do not put production secrets in repository-wide variables.

The workflows intentionally fail if the host-local environment file is missing. They do not create, rotate, or upload secrets.

## Branch protection settings (manual GitHub configuration)

For `main`:
- Require a pull request before merging.
- Require the CI checks (typecheck/test/build and deployment-build) and Security checks.
- Require conversation resolution; dismiss stale approvals.
- Block force pushes and branch deletion.
- Restrict direct pushes; allow only reviewed release PRs.

For `develop`:
- Require a pull request and successful CI.
- Block force pushes and branch deletion.

If only one maintainer is available, use production Environment required reviewers as the independent deployment approval. GitHub may not allow self-approval depending on environment configuration; arrange a second reviewer where possible.

## Database and charger safety

- Treat schema changes as forward migrations. Back up before applying; never automatically roll back a production database.
- Use separate staging and production Supabase projects. Verify RLS and negative authorization tests before live use.
- Keep demo/simulator mode isolated from physical chargers. Do not allow unregistered chargers in production.
- OCPP requires a continuously reachable Node service and WSS/TLS. Do not move this Node `http`/`ws` server to static hosting or Workers as part of this release design.
- Payment integration is not considered production-ready until a real provider adapter, signed webhook verification, idempotency, reconciliation, refunds, and ledger tests are implemented.

## Health checks and rollback

Each deployment waits for the local `/healthz` endpoint and prints recent Compose logs on failure. A successful health response is necessary but not sufficient: perform external HTTPS, API, authentication/RLS, OCPP simulator, and real charger reconnection checks before declaring a release healthy.

Keep the previous known-good source commit and host image/build available. For application rollback, check out the approved previous commit and redeploy through the same controlled lane. For database changes, use a reviewed forward-fix or compensating migration; do not blindly restore an old schema. After backend recovery, reconcile charger sessions and payment events before resuming public charging.

## Current limitations

- This architecture PR does not create GitHub Environments, branch rules, runner registrations, cloud infrastructure, DNS, backups, or secrets.
- Deployment workflows are inert until matching self-hosted runners and host-local configuration exist.
- Render remains a demo/preview service; its free tier can sleep and interrupt OCPP connections.
- Do not interpret a green CI run as authorization to accept real payments or operate public chargers.

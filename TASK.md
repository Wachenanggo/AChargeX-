# AChargeX release readiness

## Repository architecture
- [x] Add controlled staging and production workflow definitions.
- [x] Restrict Pages publishing to main and guard manual dispatch to main.
- [x] Guard staging manual dispatch to develop and production dispatch to main.
- [x] Add dependency audit, CodeQL, Dependabot, and CODEOWNERS baseline.
- [x] Document branch promotion, current branch state, runner/host setup, secrets, DB/OCPP/payment gates, verification, and rollback.
- [x] Create `main` from architecture commit `e476f8302cbabcc4c970ad095e149fd847d40d02`.
- [x] Create `develop` from architecture commit `e476f8302cbabcc4c970ad095e149fd847d40d02`.
- [ ] Change repository default branch to `main` after confirming branch migration.
- [ ] Retire or archive the original `claude/nice-meitner-26a3s1` branch only after checking PRs and integrations.
- [ ] Close or retarget draft PR #2 after branch migration; its commit is already the base of new `main` and `develop`.

## GitHub settings (manual)
- [ ] Configure PR-required branch rules for `main` and `develop`.
- [ ] Require successful CI and Security checks; confirm exact check names after an Actions run.
- [ ] Configure GitHub Environments `staging` and `production`.
- [ ] Restrict staging deployment branch to `develop`; production to `main`.
- [ ] Add independent required reviewer(s) to production Environment.
- [ ] Review CODEOWNERS owner and workflow permissions.

## Infrastructure (manual)
- [ ] Provision separate persistent staging and production Linux Docker hosts.
- [ ] Register isolated self-hosted runners with labels `staging` and `production`.
- [ ] Provision host-local `apps/ocpp/.env` files with mode 0600; separate Supabase credentials.
- [ ] Configure DNS, Caddy TLS/WSS, firewall, monitoring, alerts, backups, and restore drills.
- [ ] Validate staging deployment, HTTPS/API health, auth/RLS negative tests, OCPP simulator, and charger reconnect.
- [ ] Complete production smoke test and rollback rehearsal before live rollout.

## Product safety gates
- [ ] Verify no demo/simulator/unregistered charger flags in production.
- [ ] Implement and independently test real payment provider integration, signed webhooks, idempotency, reconciliation, refunds, and ledger before real-money charging.

## Release rule

A green CI workflow is not production approval. Do not enable physical chargers or real payments until every applicable operational, security, data, and payment gate is evidenced.

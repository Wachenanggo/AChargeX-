# AChargeX release readiness

## Controlled deployment architecture
- [x] Add staging and production deployment workflow definitions.
- [x] Restrict GitHub Pages publishing to main.
- [x] Add dependency audit, CodeQL, Dependabot, and CODEOWNERS configuration.
- [x] Document branch promotion, environment approvals, runner prerequisites, and rollback.
- [ ] Create `develop` branch from the approved default branch.
- [ ] Configure branch protection/rulesets for `develop` and `main`.
- [ ] Create GitHub Environments `staging` and `production`; require production reviewer approval.
- [ ] Provision separate persistent Docker hosts and register isolated staging/production runners.
- [ ] Provision separate staging/production Supabase projects and host-local environment files.
- [ ] Validate staging deploy, HTTPS/API health, auth/RLS negative tests, OCPP simulator, and charger reconnect.
- [ ] Complete backup/restore drill and documented rollback rehearsal.
- [ ] Implement and independently test real payment provider integration before enabling real-money charging.

## Release rule

A green CI workflow is not production approval. Do not enable physical chargers or real payments until every applicable operational, security, data, and payment gate is evidenced.

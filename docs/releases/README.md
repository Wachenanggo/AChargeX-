# Release management

**Purpose:** what must be true before each release level, and the record every release needs.
History is in [CHANGELOG.md](../../CHANGELOG.md); steps are in [DEPLOY.md](../../DEPLOY.md).

These gates govern. Checklists in other documents add detail for one host or one visit.

## Levels

Each level includes everything required by the levels above it.

| Level | Who uses it | Entry gate | Approval |
|---|---|---|---|
| 1. Internal development | Developers, simulators | CI green on the commit | None |
| 2. Preview | Anyone with the link, demo data only | Security gates S0 and S1; DEMO labels; no real chargers or money | Standing approval for branch previews |
| 3. Staging | Team, test accounts, separate database | Migrations rehearsed; schema fingerprint equal; rollback written | Maintainer |
| 4. Private beta | Invited drivers and owners; no real money | S2; signed-in live run (AX-QA-001); incident contact; privacy notice reviewed | Maintainer, explicit |
| 5. Physical charger pilot | Invited users on supervised hardware | S3; preflight has no FAIL; [pilot checklist](../deployment/PILOT_ACCEPTANCE.md) ready; someone on site | Maintainer, explicit, per charger |
| 6. Public production | Public | S4 if money is taken, S5, S6; pilot accepted; restore and rollback rehearsed; monitoring on; legal and tax review | Maintainer, explicit, per release |

Gates S0–S6 are defined in the [security plan](../security/SECURITY_PLAN.md). Which level the project is at is in
[PROJECT_STATUS.md](../../PROJECT_STATUS.md).

## Versions

Semantic versions: `0.y.z` until public production. Increase `y` for features or migrations and `z` for fixes;
pre-releases use `-beta.N`. The Git tag is `v<version>`, created only for an approved release.
A `v*` tag starts the Android APK workflow.

## Release record

Copy this to `docs/releases/v<version>.md`. A release without a complete record is not approved.

```markdown
# Release v0.0.0 — <level>

- **Commit / date:**
- **Scope:**
- **Approved tasks:** (all APPROVED or DONE)
- **CI evidence:** (run link on this exact commit)
- **Known issues:** (with task IDs)
- **Database migration plan:** (files, order, backup point, fingerprint before and after)
- **Security review:** (gates met, reviewer, findings)
- **Deployment checklist:**
  - [ ] Environment, commit and variables match the plan
  - [ ] Backup or restore point noted
  - [ ] Migrations applied and fingerprint equal
  - [ ] Demo, simulator and test-console flags right for this level
  - [ ] CORS allows only the exact origins
- **Rollback plan:** (previous version, steps, who decides)
- **Approval:** (maintainer, date, exact action and target)
- **Post-deployment verification:** (health, key workflows, logs, time, result)
```

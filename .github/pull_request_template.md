## Summary
<!-- What changed and why? -->

**Task:** AX-
**Risk class:** <!-- UI, DATA, SECURITY, PAYMENT, OCPP, DEPLOY, DOCS (SDLC.md section 6) -->

## Scope
- [ ] Go
- [ ] Network
- [ ] Control
- [ ] OCPP / backend
- [ ] Database / RLS
- [ ] CI / deployment
- [ ] Documentation / tooling

## Existing implementation preserved
<!-- State which existing routes/services/components/contracts were reused. -->

## Acceptance criteria
- [ ] Linked task in TASK.md / GitHub issue updated
- [ ] Acceptance criteria are testable and satisfied
- [ ] No disconnected prototype, duplicate service or unnecessary dependency

## Verification evidence
| Check | Result | Evidence / command |
|---|---|---|
| Typecheck | Not run | |
| Unit / integration tests | Not run | |
| Worker tests | Not run | |
| Documents (`node scripts/check-docs.mjs`) | Not run | |
| Build | Not run | |
| Browser E2E / screenshots | N/A | |
| RLS / security checks | N/A | |
| Docker / deployment smoke test | N/A | |

## UI evidence (if applicable)
<!-- Attach screenshots at 390px, 768px and 1440px as relevant. -->

## Security and operations
- [ ] Server-side authorization and ownership checked
- [ ] Demo/live boundaries preserved
- [ ] No secrets or customer data added
- [ ] Payment/OCPP safety invariants preserved
- [ ] Security review recorded for the subjects listed in SDLC.md section 6, or not applicable

**Migration review:** <!-- files, order, compatibility; or None -->
**Rollback plan:** <!-- exact steps -->
**Release note:** <!-- line added to CHANGELOG.md; or None: reason -->

## Deployment
- [ ] No deployment required
- [ ] Preview/staging only
- [ ] Production deployment explicitly approved separately

## Risks, limitations and follow-ups
<!-- Be explicit about unverified integrations, credentials and hardware. -->

# Incidents

**Purpose:** how to handle and record an incident. Diagnosis steps are in
[TROUBLESHOOTING.md](../operations/TROUBLESHOOTING.md). No incidents are recorded yet.

An incident is any unexpected event that affects safety, money, personal data, access control or live service.

| Severity | Examples | Start work |
|---|---|---|
| SEV1 | Danger to people, wrong or lost money, personal data exposed, unauthorised charger control | At once |
| SEV2 | Charging unavailable, stuck sessions, chargers offline | Same day |
| SEV3 | Limited or cosmetic, with a workaround | As a normal task |

These start times are targets; no on-call person is named yet (AX-OPS-004).

## Steps

1. **Protect people and equipment first**, using the charger's own emergency stop or isolation.
2. **Contain:** stop new payments, remote commands or access when their integrity is in doubt. Rollback and emergency-stop
   steps are in [PILOT_ACCEPTANCE.md](../deployment/PILOT_ACCEPTANCE.md).
3. **Preserve evidence:** logs, session and meter records, provider event IDs, audit rows.
4. **Rotate** affected credentials.
5. **Recover** and check: open sessions settled, payments reconciled, chargers reconnected.
6. **Notify** affected users. For personal data the notification duty may be 72 hours; confirm it with counsel
   ([checklist](../legal/PH_COMPLIANCE_CHECKLIST.md)).
7. **Record** it here within two working days and create tasks for the fixes.

## Record

Name the file `YYYY-MM-DD-short-name.md`. This repository is public: leave out personal data, secrets and unpatched
vulnerability details.

```markdown
# <Date> — <title>
- **Severity / status:**
- **Detected, contained, resolved:** (times, Manila)
- **Impact:** (users, sessions, money, data)
- **Timeline:**
- **Cause:**
- **What worked, what did not:**
- **Follow-up tasks:** (AX- IDs)
```

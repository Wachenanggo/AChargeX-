# Task template

A `BACKLOG` item needs only its row in the [TASK.md](../../TASK.md) index. Before it becomes `READY`, add the full
record below to TASK.md. Write "None: reason" instead of leaving a field empty.

**IDs:** `AX-<AREA>-<NNN>`, next free number in the area. An ID is never reused or given a new meaning.

| Area | Use for |
|---|---|
| GO, NET, CTL | the three products |
| OCPP | protocol, charger lifecycle, both servers |
| DB | schema, migrations, RLS |
| PAY | payments, settlement, wallet |
| SEC | security |
| DEP | hosting, CI, branches, releases |
| QA | tests, accessibility, verification |
| OPS | operations, monitoring, legal, process |

```markdown
### AX-AREA-NNN — Title

- **Status:** READY
- **Module:**
- **Priority:** P0 | P1 | P2 | P3
- **Risk:** UI | DATA | SECURITY | PAYMENT | OCPP | DEPLOY | DOCS
- **Owner:**
- **Business requirement:** (requirement ID and why it matters)
- **User story:** As a …, I want …, so that …
- **Dependencies:**
- **Technical design:** (existing code to reuse, files likely to change, ADR link)
- **Acceptance criteria:**
  - [ ] …
- **Test cases:**
- **Security impact:**
- **Database migration impact:**
- **Deployment impact:**
- **Rollback:**
- **Evidence:** (commit, CI run, command and result, date)
```

**Priority:** P0 blocks a pilot or is a safety, money or security risk; P1 is needed for the next release level;
P2 is planned improvement; P3 is optional.

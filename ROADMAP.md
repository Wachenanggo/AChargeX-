# AChargeX Roadmap

**Purpose:** product direction and milestones. Readiness is in [PROJECT_STATUS.md](PROJECT_STATUS.md), tasks are in
[TASK.md](TASK.md), and release gates are in [docs/releases](docs/releases/README.md).

## Products

- **Go:** drivers find a station, scan, charge, and get a receipt.
- **Network:** owners onboard stations, set tariffs, print QR labels and see their records.
- **Control:** operators approve, monitor, send commands and audit.

The strategy is incremental: improve the existing app and prove each step with simulators, then one supervised charger, then the public.

## Milestones ahead

| Milestone | Outcome | Tasks |
|---|---|---|
| A. Clean base | Governed process, patched dependencies, one branch model | Done: AX-OPS-003, AX-SEC-004, AX-SEC-005, AX-OPS-008. Open: AX-DEP-005 |
| B. Live test system proven | Signed-in Go, Network and Control work on the live test backend | AX-DB-001, AX-DEP-004, AX-DEP-007, AX-OPS-002, AX-QA-001, AX-SEC-002, AX-SEC-003 |
| C. Usable by everyone | Accessibility and map provider settled | Done: AX-QA-002, AX-GO-001. Open: AX-QA-003, AX-GO-002 |
| D. Physical pilot | One supervised OCPP 1.6J charger accepted | AX-OCPP-002, AX-QA-004 |
| E. Operations ready | Production database, restore, monitoring, legal review | AX-DB-002, AX-OPS-004, AX-OPS-006, AX-SEC-001 |
| F. Paid public launch | Real gateway and approved production release | AX-PAY-001, AX-OPS-005, AX-DEP-006 |
| G. Expansion | OCPP 2.0.1 on the Worker, more operator tools, external stations | AX-OCPP-003, AX-OCPP-004, AX-GO-003 |

Real money and real chargers stay off until their own gates are approved, whatever the milestone.

## Master plan milestones (2026)

The eight original milestones, for tracing older records. Their evidence is in the [archive](docs/archive/README.md).

| Milestone | Remaining work |
|---|---|
| 1. Repository inspection | None |
| 2. Design system | AX-QA-003 (screen reader) |
| 3. Driver mobile UI | None |
| 4. Tablet and desktop | None |
| 5. Map and discovery | AX-GO-002 |
| 6. Driver workflow | AX-OCPP-002 (hardware proof) |
| 7. Network and Control | AX-QA-001 (live proof) |
| 8. QA and release | AX-DEP-006 |

In older records, M0–M10 are the steps of the Cloudflare completion plan, not these eight milestones. M9 is
AX-OCPP-003 and M10 is AX-DEP-006.

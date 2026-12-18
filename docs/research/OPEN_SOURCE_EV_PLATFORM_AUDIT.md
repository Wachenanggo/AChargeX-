# Open-source EV platform audit

Checked 2026-12-18. Licence, commit and date come from a shallow clone of each repository's default branch
(`git ls-remote`, then the `LICENSE` file read at that commit). GitHub's own API was not reachable from the build
session for repositories outside AChargeX, so stars, issue activity and the "archived" flag are **not verified
here** unless stated.

**Summary:** AChargeX reuses **no code** from any of these projects. Two are used as **external, pinned test tools**
(SAP simulator, tzi-OCTT). They run from git-ignored `tools/` and are never bundled, imported or deployed. The rest are
references only.

| Project | Licence (file at the commit) | Commit checked | Commit date | How AChargeX uses it |
|---|---|---|---|---|
| `SAP/e-mobility-charging-stations-simulator` | Apache-2.0 (`LICENSE`, plus REUSE `LICENSES/`) | `92ab426e1442d683455a5320c7a7fcb7fd5c13a4` | 2026-12-17 | External test harness (`scripts/sim-sap.sh`), pinned to this SHA, built into `tools/sap-simulator/` |
| `tzi-app/tzi-OCTT` | MIT (`LICENSE`, "Copyright (c) 2024 Aviran Abady (tzi.app)") | `944c4780593f62839be7fd900c9b139658351e46` | 2026-12-16 | External OCPP pre-check suite (`scripts/octt/run-octt.sh`), pinned, in `tools/tzi-octt/` |
| `citrineos/citrineos-core` | Apache-2.0 (`LICENSE`, `LICENSES/`) | `4fd7599b91c2fb6e6065e7c9b94be69880cced27` | 2026-10-21 | Reference only, for 2.0.1 message handling (M9) |
| `opencpo/opencpo` | Apache-2.0 (`LICENSE`, `NOTICE`) | `2d5f8f35fe7f5f592572f86606786d6c8a021719` | 2026-06-15 | Reference only |
| `opencpo/opencpo-core` | Apache-2.0 (`LICENSE`, `NOTICE`) | `b2d5ee8ce9d50a1e309660d5b67bbd6c084433b0` | 2026-07-04 | Reference only |
| `steve-community/steve` | **GPL-3.0** (`LICENSE.txt`) | `56cf22cb760bfca9836f8d4ae46a5763c9e2c588` | 2026-12-18 | Behaviour benchmark only. **No code copied** (copying would put AChargeX under the GPL) |
| `EVtivity/evtivity-csms` | **Business Source License 1.1** (`LICENSE.md`), source-available and not open source | `7179ace0bad54ed7e4c8e3332eaa9133c03a941b` | 2026-12-17 | Not used. **No code, layouts, names or branding copied** |
| `EVerest/EVerest` | Apache-2.0 (`LICENSE`) | `f9d8632698f3105ca37d273dfc589ff0704ed2ab` | 2026-12-18 | Not used yet. Candidate software charger (Docker demo) for later tests |
| `EVerest/libocpp` | Apache-2.0 (`LICENSE`) | `0a1880a0b12efd82e745707d4bffe50568f055fb` | 2026-04-27 | Not used. Archived according to the project brief; not verified here (no API access) |

## Per-project notes

Each entry below records only what was read in the repository at the commit above. For EVtivity, nothing beyond the
licence and README header was read, by design.

### SAP e-mobility charging stations simulator (test harness)
- **Language and stack:** TypeScript on Node ≥ 22, built with pnpm and esbuild. Optional MikroORM storage (SQLite/MariaDB),
  which we disable (`performanceStorage.enabled: false`).
- **OCPP:** 1.6, 2.0, 2.0.1 (README parameter `ocppVersion`). Station templates, an automatic transaction generator,
  Basic auth (`supervisionUser`/`supervisionPassword`), and custom WebSocket headers (`wsOptions`).
- **Licence obligations:** Apache-2.0 (keep the licence and notices when redistributing). We do not redistribute it: the
  script clones the pinned commit into a git-ignored folder. Our own station template
  (`scripts/sap/achargex.station-template.json`) is original AChargeX configuration.
- **Security impact:** runs locally or in CI only, against `wrangler dev` or the Node CSMS, with test identities
  (`CF-TEST-*`, `SIM-*`) that the script enforces. Credentials come from the environment and are never written to git.
  Each run directory is `chmod go-rwx`.

### tzi-OCTT (test harness)
- **Language and stack:** Python 3 with pytest, `ocpp==2.1.0` and websockets 13 (`requirements.txt`). It plays the charging-station
  side of OCA OCTT-style test cases: 75 OCPP 1.6J test files and 252 OCPP 2.0.1 test files.
- **Needs from the CSMS:** six registered stations, ID tokens, a tariff, TLS for security profiles 2 and 3, and an HTTP
  **trigger API** for "Manual Actions" (`docs/trigger_api.openapi.yaml`). AChargeX implements the 1.6 part of the
  trigger API as a **test-only** feature (Worker `test-triggers.ts`, Node `octt.ts`). It is off by default, refused in
  production, token-protected, and limited to `CF-TEST-OCTT-*` / `SIM-OCTT-*`.
- **Adapters:** `adapters/citrineos` and `adapters/evtivity` show how other CSMSs bridged the trigger API. We read the
  CitrineOS adapter's approach (a bridge process translating trigger calls to the CSMS's own API) and implemented ours
  directly in the CSMS instead. No adapter code was copied.
- **Licence obligations:** MIT. Not redistributed: it is cloned at the pinned commit into git-ignored `tools/tzi-octt/`.
- **Not certification.** A tzi-OCTT pass is a self-test. AChargeX documents never say "OCPP compliant" or "certified".
  Results: `docs/ocpp-conformance.md`.

### CitrineOS core (reference)
- **Language and stack:** TypeScript pnpm monorepo with its own database and services, plus an operator web UI. Its README shows an OCA
  OCPP 2.0.1 certification logo for Core and Advanced Security; we did not verify the certification itself.
- **Use:** reference for 2.0.1 message types and handling when porting `apps/ocpp/src/ocpp/v201.ts` to the Worker
  (M9). It is a full server with its own data store, so it must not become a second backend. If a small isolated piece
  (a type or schema) is ever reused, record it in the table below with its Apache-2.0 attribution and NOTICE.

### OpenCPO (reference)
- **Language and stack:** Python (`opencpo-core`: FastAPI-style `api/`, Alembic migrations, PostgreSQL state, Redis event bus).
  The README claims OCPP 1.6J and 2.0.1, OCPI 2.2.1, a built-in PKI and ISO 15118 Plug & Charge; we did not verify these
  claims. The umbrella repository bundles an admin dashboard, a driver PWA and a charger simulator.
- **Use:** reference only. A different language and a second database make code reuse impractical, and it would
  conflict with the single-source-of-truth rule.

### SteVe (benchmark only, GPL-3.0)
- **Language and stack:** Java/Maven with a JSP web UI and a MySQL-family database. It covers OCPP 1.2/1.5/1.6 basics, charge points, users and RFID
  cards.
- **Use:** behaviour benchmark for "what a normal 1.6J central system does". **No code, SQL or text is copied**: GPL-3.0
  would require AChargeX to be GPL.

### EVtivity CSMS (not used, BSL 1.1)
- **Licence:** Business Source License 1.1, source-available with use restrictions. It is not open source.
- **Use:** none. We read only the licence and the README header to classify it. **No code, layout, naming or branding is
  copied.** AChargeX names and UI are original.

### EVerest (not used yet)
- **Language and stack:** C++ with Bazel/CMake and MQTT. It is firmware for the charger side, not a CSMS.
- **Possible later use:** its Docker demo as a software charger for M10 failure tests. It would run as a separate
  container, never in AChargeX code.

## Reused code register

| Source repo and file | Licence | Destination | Changes | Dependencies | Security impact | Tests |
|---|---|---|---|---|---|---|
| _none_ | | | | | | |

No third-party code has been copied into AChargeX. Every row added here needs the source commit, a NOTICE entry where the
licence asks for one, and the tests that cover the reused piece.

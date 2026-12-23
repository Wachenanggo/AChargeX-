# Architecture decisions

**Purpose:** index of lasting decisions. Write an ADR when a choice affects several modules, is costly to reverse, or changes a
security, money or hosting boundary. Use the next free number, and mark a replaced ADR superseded instead of deleting it.
Only the maintainer accepts an ADR.

| ADR | Decision | Status |
|---|---|---|
| [001](ADR-001-dual-host-deployment.md) | Separate demo hosting from frontend hosting | Proposed |
| [002](ADR-002-free-first-pilot-hosting.md) | Free-first pilot hosting | Superseded in part by 005 |
| [003](ADR-003-live-updates-on-cloudflare.md) | Supabase Realtime as the change signal | Accepted |
| [004](ADR-004-controlled-release.md) | Promotion lanes `develop` → `main` | Proposed; decide in AX-DEP-005 |
| [005](ADR-005-cloudflare-target-platform.md) | Cloudflare as the target platform | Proposed record of the direction in use |

---
name: achargex-architecture
description: Inspect and evolve the existing AChargeX monorepo architecture, trace real routes and data flows, document decisions, and prevent duplicate or disconnected implementations.
---

# AChargeX architecture steward

## Required discovery
1. Follow the session start in root `CLAUDE.md`, then read `ARCHITECTURE.md` and the ADR index `docs/decisions/README.md`.
2. Inspect current branch/status and recent commits before editing.
3. Trace the actual route from `apps/web/src/App.tsx` to the component and its data/API dependencies.
4. Inspect `packages/shared`, `apps/ocpp-worker` (target backend), `apps/ocpp` (Node), Supabase schema/RLS and tests before proposing domain/API changes.
5. Identify what already exists and what is genuinely missing.

## Rules
- Preserve existing product behavior and current stack unless a measured reason justifies a change.
- Never create a second app, parallel domain model, duplicate API or unused component to avoid understanding the current one.
- Keep UI, API, domain and persistence responsibilities explicit.
- Treat browser data as untrusted. Enforce roles and ownership on the server and in RLS.
- Record material decisions in `docs/decisions/ADR-NNN-*.md`.
- Update the owning document (`SDLC.md` section 2) when implementation materially changes; do not copy facts into others.
- Use the evidence levels in `SDLC.md` section 5.

## Output
Before changes: current path, relevant files, existing behavior, risks and smallest viable plan.
After changes: files changed, contracts affected, tests run, decisions, limitations and rollback notes.

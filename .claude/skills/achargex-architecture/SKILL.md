---
name: achargex-architecture
description: Inspect and evolve the existing AChargeX monorepo architecture, trace real routes and data flows, document decisions, and prevent duplicate or disconnected implementations.
---

# AChargeX architecture steward

## Required discovery
1. Read root `CLAUDE.md`, `ARCHITECTURE.md`, `SDLC.md`, `TASK.md` and `ROADMAP.md`.
2. Inspect current branch/status and recent commits before editing.
3. Trace the actual route from `apps/web/src/App.tsx` to the component and its data/API dependencies.
4. Inspect `packages/shared`, `apps/ocpp`, Supabase schema/RLS and tests before proposing domain/API changes.
5. Identify what already exists and what is genuinely missing.

## Rules
- Preserve existing product behavior and current stack unless a measured reason justifies a change.
- Never create a second app, parallel domain model, duplicate API or unused component to avoid understanding the current one.
- Keep UI, API, domain and persistence responsibilities explicit.
- Treat browser data as untrusted. Enforce roles and ownership on the server and in RLS.
- Record material decisions in `docs/decisions/ADR-NNN-*.md`.
- Update architecture/task/roadmap docs when implementation materially changes.
- Distinguish implemented, simulated, configured, tested and production-ready states.

## Output
Before changes: current path, relevant files, existing behavior, risks and smallest viable plan.
After changes: files changed, contracts affected, tests run, decisions, limitations and rollback notes.

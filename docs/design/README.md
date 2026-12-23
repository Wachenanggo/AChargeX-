# Design

**Purpose:** index of design references. Actual architecture is in [ARCHITECTURE.md](../../ARCHITECTURE.md) and
decisions are in [docs/decisions](../decisions/README.md).

| Document | Use |
|---|---|
| [Design system audit](DESIGN_SYSTEM_AUDIT.md) | Tokens, shared components, known gaps |
| [Route and integration audit](ROUTE_AND_INTEGRATION_AUDIT.md) | Which component serves each route; dated 2026-12-19 |
| [Visual references](../../design-references/achargex-go/README.md) | Go screens and tokens |
| [Cloudflare OCPP migration](../cloudflare-ocpp-migration.md) | Durable Object rules and phases |
| [Owner and operator API contract](../cloudflare-owner-operator-api.md) | Routes, trust rules, authorization matrix |
| [Payment gateway adapters](../payments/GATEWAY_ADAPTERS.md) | What a gateway integration must implement |
| [Wallet scope](../payments/WALLET_SCOPE_AND_LEDGER_GATE.md) | Why there is no stored balance |

A task's own design goes in its record in TASK.md. Add a file here only when a design outlives one task.

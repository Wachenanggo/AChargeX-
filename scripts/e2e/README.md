# End-to-end scripts

## `control-integration.sh`: M4 on real local services (CI job `control-integration`)

Postgres 16 with every migration, PostgREST 12.2.3 (pinned, SHA-256 checked), the
Worker under `wrangler dev`, and a scripted OCPP 1.6J charger (`control-integration.mjs`).
Owner onboarding → admin approval → station in Find → commissioning → reset confirmed
only by the charger's CALLRESULT, plus role refusals, Rejected/offline paths and the
audit trail. Stand-ins: a stub `auth.users`/`auth.uid()` instead of GoTrue, JWTs signed
with a per-run secret, and Worker dev mode (charger Basic auth is covered by the Worker
tests). Needs root and the Postgres 16 binaries: `sudo env "PATH=$PATH" bash scripts/e2e/control-integration.sh`.

# Browser E2E scripts (Playwright, run by hand)

These use mocks only: no real Supabase, Worker or charger is contacted.

## `web-cloudflare-mode.ts` — customer app on the Cloudflare API

Builds the web app with `VITE_CHARGING_API_URL` set, mocks the Worker API
(checks the Bearer token and that no price or total is sent), makes the Node
API unreachable, and walks: station → charge setup → start → live (starting,
charging) → stop → DEMO receipt → history → wallet; then checks an offline real
charger is shown offline with start disabled, and that pages have no horizontal
overflow at 320, 390, 768, 1024 and 1440 px (screenshots in `e2e-shots/`).

```sh
cd apps/web
VITE_SUPABASE_URL=https://abcdefghijklmnopqrst.supabase.co VITE_SUPABASE_ANON_KEY=sb_publishable_fake_for_e2e \
VITE_API_URL=https://node.test VITE_CHARGING_API_URL=https://cf.test npx vite build --outDir /tmp/web-cf
npx vite preview --outDir /tmp/web-cf --port 4173 &
cd ../.. && npx tsx scripts/e2e/web-cloudflare-mode.ts
```

## `sim-page.ts` — browser charger simulator (`/sim`)

Serves the Worker's `/sim` page against a mock CSMS and drives the simulated
charger (boot, heartbeats, status, authorize, start, meter, stop, remote
commands, DEMO test charge button). See the file header for how to run it.

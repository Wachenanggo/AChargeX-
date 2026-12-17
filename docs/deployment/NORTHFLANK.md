# Northflank deployment (pilot, from an iPad)

Northflank builds the root `Dockerfile` straight from GitHub, gives the service HTTPS and a public
domain, and keeps it running. The service must stay always-on for chargers. Render and Vercel free
tiers sleep when idle, so they are not suitable for chargers.

**Unconfirmed before you start:** whether the free Developer Sandbox can run in the Singapore
region, and its CPU/RAM limits. Check both on signup. If Singapore is not available on the free
plan, use Oracle (see `deploy/oracle/README.md`) or a small paid Singapore server.

## 1. Sign up and connect GitHub
1. Open northflank.com and sign up. Use Google or GitHub sign-in.
2. Connect your GitHub account and allow access to `wachenanggo/AChargeX-` only.
3. Create a **project** (for example `achargex-pilot`).

## 2. Create the service
1. In the project, choose **Create new → Service → Combined service**. Name it `achargex-ocpp`.
2. Source: **GitHub**, repository `wachenanggo/AChargeX-`, branch `main` (or the branch you deploy).
3. Build: **Dockerfile**, path `./Dockerfile`, context `/` (repository root).
4. Region: choose **Singapore** if it is offered on your plan.
5. Ports: add an **HTTP** port `8080`, public. Northflank gives it an HTTPS domain. WebSockets on
   this port serve `/ocpp/<charger-id>`.
6. Health check: HTTP path `/healthz`, port `8080`.

## 3. Environment variables
Add these under the service's **Environment** tab. Mark secrets as **secret**.

| Name | Value | Secret? |
|---|---|---|
| `DEMO_MODE` | `false` | no |
| `PUBLIC_APP_URL` | your Northflank HTTPS domain, for example `https://achargex-ocpp-xxxx.code.run` (copy the real one) | no |
| `PUBLIC_OCPP_URL` | `wss://` + the same host + `/ocpp` | no |
| `CORS_ORIGIN` | `https://wachenanggo.github.io,capacitor://localhost,https://localhost` | no |
| `SIMULATOR` | `false` | no |
| `ALLOW_UNREGISTERED_CHARGERS` | `false` | no |
| `ALLOW_DEMO_PAYMENT_ON_REAL` | `false` | no |
| `SUPABASE_URL` | `https://kxdoqropsbecmzjygwef.supabase.co` | no |
| `SUPABASE_SERVICE_ROLE_KEY` | **paste it yourself in the secret field. Never paste it in chat.** | **yes** |

The server refuses to start if `CORS_ORIGIN` is `*`, `PUBLIC_APP_URL` is missing, or the simulator
is on without `SIM_SECRET`. If the deploy log shows "Refusing to start in production mode", the
message names the setting to fix.

## 4. Deploy and check
1. Click **Deploy**. The first build takes a few minutes.
2. Open `https://<your-domain>/healthz`. It should show `AChargeX`.
3. Send the domain to the project chat. Claude can run the remote checks: health, SSE, and CORS
   from the Pages origin. The WebSocket charger test needs a charger identity registered through
   the owner flow first, so it is a separate step.

## 5. Connect the GitHub Pages site
1. In GitHub → repository **Settings → Secrets and variables → Actions → Variables**, set
   `VITE_API_URL` to your Northflank HTTPS domain, with no trailing slash.
2. Re-run the **Pages** workflow.
3. Open `https://wachenanggo.github.io/AChargeX-/`. "Preview mode" should be gone and the live
   station list should load.

## Limits to remember
- Free-plan limits (sleep, CPU/RAM, region) are set by Northflank and can change. Re-check them on the pricing page before a pilot session.
- Backups: Supabase is the data store. Export it with Supabase's backup tools. Do not rely on the
  Northflank container for data.
- Real payments stay off until a merchant account (for example PayMongo) is approved.

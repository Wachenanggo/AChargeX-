# Portable AChargeX pilot deployment

This Compose stack runs the existing AChargeX all-in-one image behind Caddy. It is portable across a local Linux VM, mini PC, Oracle Cloud VM, or another Docker-capable VPS. Moving hosts should be an infrastructure operation, not an application rewrite.

## What runs
- AChargeX web app, REST/SSE API, and OCPP 1.6J / 2.0.1 CSMS in the existing root Docker image.
- Caddy terminates HTTPS and proxies HTTP, SSE, and OCPP WebSockets.
- Supabase remains the configured auth/data service when enabled. This stack does not create a second database or replace the existing schema/RLS model.
- Docker named volumes retain Caddy certificate/configuration state. Application data persistence depends on the configured Supabase project.

## Prerequisites
- 64-bit Linux host with Docker Engine and Docker Compose plugin.
- DNS A/AAAA record pointing to the host. For a local VM, router port forwarding for TCP 80/443 is required, along with a reachable public IP. CGNAT generally prevents direct inbound connections unless a suitable tunnel/relay is configured and verified.
- Stable power and internet, host auto-restart, firewall rules, and a backup destination.
- For real chargers: registered charger identities, approved OCPP version/path, secure credentials, and an explicitly configured non-demo backend environment.

## Configure
Run from the repository root:
1. Copy `apps/ocpp/.env.example` to `apps/ocpp/.env`.
2. Copy `deploy/oracle/.env.example` to the repository-root `.env`.
3. Set `OCPP_DOMAIN` to this host's DNS name.
4. Edit `apps/ocpp/.env`: set real public app/OCPP URLs, exact CORS origins, and backend-only Supabase credentials if using real accounts. Never put the service-role key in a Vite variable or commit either env file.
5. Before real hardware is allowed, verify `DEMO_MODE=false`, `SIMULATOR=false`, `ALLOW_UNREGISTERED_CHARGERS=false`, and review Supabase schema/RLS, charger registration, and server-side authorization. Do not enable live settings merely to make a charger connect.

Validate and start:
```sh
docker compose --env-file .env -f deploy/oracle/docker-compose.yml config
docker compose --env-file .env -f deploy/oracle/docker-compose.yml up -d --build
docker compose --env-file .env -f deploy/oracle/docker-compose.yml ps
```

## Verify before connecting a charger
- `https://<OCPP_DOMAIN>/healthz` reports healthy.
- App routes load directly and after refresh.
- API and SSE work from the actual app origin.
- Public OCPP URL matches the charger's required path and protocol version.
- Test a simulator first, then an approved non-production charger. Verify BootNotification, Heartbeat, StatusNotification, authorization, transaction events, meter values, remote command responses, and reconnect after a controlled restart.
- Confirm charger IDs are registered and unknown devices are rejected.
- Confirm durable session/meter records remain after restarting the host and containers.

A healthy HTTP endpoint does not prove OCPP interoperability. Do not use this pilot as a public charging service until security, persistence, backup/restore, monitoring, incident response, and recovery have been exercised.

## Operations
```sh
docker compose --env-file .env -f deploy/oracle/docker-compose.yml logs -f ocpp
docker compose --env-file .env -f deploy/oracle/docker-compose.yml restart
docker compose --env-file .env -f deploy/oracle/docker-compose.yml down
```

Back up the Supabase project using its supported backup/export process and securely back up deployment env files and host configuration. Store backups off-host and test restoration. Docker volumes are not a backup of charger/session data.

## Cost and scaling
- Existing local hardware avoids a VM rental, but electricity, internet, domain/DNS, UPS, and maintenance still have costs.
- Oracle Always Free may be a $0 cloud option if the account is eligible and capacity is available; neither capacity nor an uptime SLA is guaranteed.
- Capacity for 1–10 chargers depends on message frequency, meter-value sampling, API/UI load, and database latency—not charger count alone. Measure representative load before setting limits.
- When uptime or operational risk justifies it, move this same container to a paid always-on VM and restore/point it at the same secured data service.
- This is a single-host design, not high availability. A single VM, power circuit, router, or ISP outage can disconnect every charger.

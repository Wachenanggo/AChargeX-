# Backup, restore and monitoring

**Purpose:** how to keep a copy of AChargeX data, bring it back, and notice trouble.

**Status (2026-12-23):** the backup and restore commands are TESTED on local databases, in CI. They have never run against
Supabase. No live backup exists, nothing watches the live system, and no on-call person is named (AX-OPS-004).

## What a backup covers

| Data | In the backup? | If it is lost |
|---|---|---|
| Accounts, stations, chargers, sessions, payments, refunds, owner ledger, audit log | Yes: schemas `public` and `ocpp_private`, tables `auth.users` and `auth.identities` | Restore |
| Table definitions, permissions and functions | No: `supabase/migrations` in Git | Apply the migrations |
| Payments made **after** the backup | No | Compare with the gateway's own list before charging starts again |
| Charger connection state in Durable Objects | No | Each charger reports again when it reconnects; open remote commands are lost |
| Worker secrets, Supabase Auth settings, email templates | No | Enter them again. Keep the secrets in a password manager |

People stay registered, because password hashes are in `auth.users`. A new Supabase project signs sessions with new keys, so everyone signs in again.

## Back up

Needs approval on live data: the file holds personal data. Use the project's **direct** connection string, and a `pg_dump` that is not
older than the server. Keep the passphrase in a password manager, never next to the file.

```bash
DATABASE_URL='postgresql://…' BACKUP_PASSPHRASE_FILE=~/achargex.pass \
  bash scripts/ops/db-backup.sh ~/achargex-2026-12-23.tar.gpg
```

Suggested until real money starts: once a day and before every migration, kept 30 days, stored outside Supabase and GitHub.
A daily backup can lose up to a day of payments. For real money, use Supabase point-in-time recovery as well; check its price first.

## Restore

Always restore into a **new** project, check it, then switch over. The script refuses a database that already has users or payments.

1. Declare an incident ([steps](../incidents/README.md)). Stop new charging: set `CUSTOMER_API=false` on the Worker.
2. Create a new Supabase project. Apply the migrations that `info.txt` in the backup names, in order.
3. Run:
   ```bash
   DATABASE_URL='postgresql://…new…' BACKUP_PASSPHRASE_FILE=~/achargex.pass \
     bash scripts/ops/db-restore.sh ~/achargex-2026-12-23.tar.gpg
   ```
4. Compare the schema fingerprint (`supabase/tests/schema_drift.sh`) and run `supabase/tests/pilot_preflight.sql`.
5. Set the Worker's Supabase URL, publishable key and lookup token, and the web build variables, for the new project. Deploying needs approval.
6. **Money:** list the gateway's payments and refunds since the backup. Record or return each one that is missing here.
7. Turn charging on again. Write the incident record, with the time it took.

## Rehearse

```bash
sudo bash supabase/tests/restore_rehearsal.sh
```

It fills a throwaway database with accounts, payments, refunds, ledger lines and payouts. It backs up and restores with the scripts above, then
compares every row and the schema. It also checks that a wrong passphrase or a database in use is refused.

## Undo a release

| Part | How | Rehearsed? |
|---|---|---|
| Worker | Cloudflare → Workers → `achargex-ocpp` → Deployments → earlier version | No |
| Website | Cloudflare Pages → Deployments → earlier one | No |
| Database | Migrations are not undone automatically. Each file says in its header how to go back | Only through the restore above |

## What to watch

| Signal | Where | Act when |
|---|---|---|
| Worker is up | `GET /health` | No answer for 5 minutes |
| Worker errors | Cloudflare → `achargex-ocpp` → Logs | Any repeated 5xx |
| Alerts, chargers offline | Control → Overview and Alerts | Any critical alert |
| Money differences | Control → Payments → Reconciliation | Any red entry |
| Emails not sent | Control → Access control, notification health | Oldest waiting over 1 hour |
| Free-plan limits | Cloudflare and Supabase usage pages ([estimate](../deployment/PILOT_ACCEPTANCE.md)) | Over 70% |
| Backup age | Date of the newest file | Over 26 hours |

Nothing sends these to a phone yet. Before a pilot: name a person, and connect an uptime service to `/health`.

/**
 * Notification delivery (migration 0017). The database queues one row per event; the scheduled()
 * handler, when NOTIFICATION_JOBS = "true", claims due rows with the Worker token, renders them here
 * and reports each provider answer back (ocpp_worker_notification_result), which retries with backoff.
 *
 * Providers:
 *   - "log" (default): writes a structured log line, sends nothing. Used in tests and until a
 *     sender domain and key exist. Rows are marked sent with provider "log", so the inbox works.
 *   - "resend": HTTPS to api.resend.com with RESEND_API_KEY and EMAIL_FROM (Worker secrets).
 * SMS and push use the same queue (channel column); no provider is wired for them yet, so such rows
 * fail permanently with "no provider" rather than pretending to be delivered.
 */
import type { Env } from './env';
import { registryRpc, registryRpcList, registryWritable } from './registry';

export interface Message {
  to: string;
  subject: string;
  text: string;
}

export interface SendResult {
  ok: boolean;
  ref?: string;
  error?: string;
  /** true when retrying cannot help (bad address, refused by provider). */
  permanent?: boolean;
}

export interface EmailProvider {
  name: string;
  send(m: Message, idempotencyKey: string): Promise<SendResult>;
}

type Data = Record<string, unknown>;

const php = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? `₱${n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—';
};
const kwh = (wh: unknown) => {
  const n = Number(wh);
  return Number.isFinite(n) ? `${(n / 1000).toFixed(2)} kWh` : '—';
};
/** Values come from the database, but strip control characters and cap length anyway (plain text only). */
const clean = (v: unknown, max = 120) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

export function render(event: string, data: Data, name: string | null): { subject: string; text: string } | null {
  const hi = `Hi${name ? ' ' + clean(name, 60) : ''},`;
  const demo = data.demo === true ? '\n\nDEMO: this was a test session; no real money moved.' : '';
  const station = clean(data.station) || 'your station';
  const sign = '\n\n— AChargeX\nFind. Charge. Manage.';
  switch (event) {
    case 'welcome':
      return { subject: 'Welcome to AChargeX', text: `${hi}\n\nYour AChargeX account is ready. Find a charger near you, pay before you charge, and see every receipt in the app.${sign}` };
    case 'charging_started':
      return { subject: `Charging started at ${station}`, text: `${hi}\n\nYour charging session at ${station} has started. Spending limit: ${php(data.limitPhp)}.${demo}${sign}` };
    case 'charging_completed':
      return {
        subject: `Charging complete: ${php(data.costPhp)}`,
        text: `${hi}\n\nYour session at ${station} is complete.\nEnergy: ${kwh(data.energyWh)}\nCost: ${php(data.costPhp)}\n\nYour receipt is in the app under Sessions.${demo}${sign}`,
      };
    case 'charging_failed':
      return { subject: `Charging could not continue at ${station}`, text: `${hi}\n\nYour session at ${station} did not complete${data.error ? ` (${clean(data.error)})` : ''}. Any unused amount is released or refunded; details are in the app under Sessions.${demo}${sign}` };
    case 'station_approved':
      return { subject: `${station} is approved`, text: `${hi}\n\n${station} was approved by AChargeX and can now appear in Find once its chargers are commissioned.${sign}` };
    case 'station_rejected':
      return { subject: `${station} needs changes`, text: `${hi}\n\n${station} was not approved. Open AChargeX Network to see the review note and resubmit.${sign}` };
    case 'refund_completed':
      return { subject: `Refund of ${php(data.amountPhp)} completed`, text: `${hi}\n\nA refund of ${php(data.amountPhp)} was completed. It may take a few days to appear, depending on your payment method.${demo}${sign}` };
    case 'refund_claim': {
      const until = new Date(String(data.expiresAt));
      const by = Number.isNaN(until.getTime()) ? 'within 3 days' : `before ${until.toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' })}`;
      return { subject: `Claim your ${php(data.amountPhp)} refund`, text: `${hi}\n\nYour ${php(data.amountPhp)} refund is ready. Open AChargeX, go to Wallet and choose where to receive it ${by}. We never ask for your PIN or OTP.${demo}${sign}` };
    }
    case 'maintenance_alert': {
      const where = clean(data.station) || 'AChargeX';
      return { subject: `${data.severity === 'critical' ? 'Critical' : 'Warning'}: ${where}`, text: `${hi}\n\n${where}${data.charger ? ` (charger ${clean(data.charger, 48)})` : ''}: ${clean(data.message, 200)}\n\n${data.staff === true ? 'Open AChargeX Control, page Alerts. You can choose which alerts you get there.' : 'Open AChargeX Network for details.'}${sign}` };
    }
    default:
      return null;
  }
}

export const logProvider: EmailProvider = {
  name: 'log',
  async send(m, key) {
    // Domain only: never log full addresses or bodies.
    console.log(JSON.stringify({ event: 'notification.log', key, toDomain: m.to.split('@')[1] ?? '', subject: m.subject }));
    return { ok: true, ref: `log:${key}` };
  },
};

export function resendProvider(apiKey: string, from: string): EmailProvider {
  return {
    name: 'resend',
    async send(m, key) {
      let res: Response;
      try {
        res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': key },
          body: JSON.stringify({ from, to: [m.to], subject: m.subject, text: m.text }),
          signal: AbortSignal.timeout(8000),
        });
      } catch (e) {
        return { ok: false, error: `network: ${(e as Error).name}` };
      }
      if (res.ok) {
        const j = (await res.json().catch(() => ({}))) as { id?: string };
        return { ok: true, ref: j.id };
      }
      // 4xx other than 429 will not succeed on retry (bad address, unverified sender, bad key).
      return { ok: false, error: `resend HTTP ${res.status}`, permanent: res.status >= 400 && res.status < 500 && res.status !== 429 };
    },
  };
}

export function emailProvider(env: Env): EmailProvider | null {
  const kind = env.EMAIL_PROVIDER ?? 'log';
  if (kind === 'log') return logProvider;
  if (kind === 'resend' && env.RESEND_API_KEY && env.EMAIL_FROM) return resendProvider(env.RESEND_API_KEY, env.EMAIL_FROM);
  return null;
}

export function notificationJobsEnabled(env: Env): boolean {
  return env.NOTIFICATION_JOBS === 'true' && registryWritable(env);
}

export interface NotificationReport {
  ran: boolean;
  sent: number;
  failed: number;
  errors: string[];
}

const EMAIL_RE = /^[^\s@<>]{1,64}@[^\s@<>]{1,190}\.[^\s@<>]{2,}$/;

export async function runNotificationJobs(env: Env, provider: EmailProvider | null = emailProvider(env)): Promise<NotificationReport> {
  const report: NotificationReport = { ran: false, sent: 0, failed: 0, errors: [] };
  if (!notificationJobsEnabled(env)) return report;
  report.ran = true;
  // First, so that a charger that just went silent is in this run's emails.
  const sweep = await registryRpc(env, 'ocpp_worker_offline_sweep', {});
  if (!sweep.ok) report.errors.push(`offline_sweep: ${sweep.detail}`);
  const due = await registryRpcList(env, 'ocpp_worker_notifications_due', { p_limit: 20 });
  if (!due.ok) {
    report.errors.push(`notifications_due: ${due.detail}`);
    return report;
  }
  for (const row of due.rows) {
    const id = String(row.id);
    let r: SendResult;
    const rendered = render(String(row.event), (row.data ?? {}) as Data, (row.full_name as string | null) ?? null);
    const to = String(row.email ?? '');
    if (row.channel !== 'email') r = { ok: false, error: 'no provider for this channel', permanent: true };
    else if (!provider) r = { ok: false, error: 'email provider not configured' };
    else if (!rendered) r = { ok: false, error: 'unknown event', permanent: true };
    else if (!EMAIL_RE.test(to)) r = { ok: false, error: 'no valid email address', permanent: true };
    else {
      try {
        r = await provider.send({ to, ...rendered }, `ntf-${id}`);
      } catch (e) {
        r = { ok: false, error: `provider error: ${(e as Error).name}` };
      }
    }
    const w = await registryRpc(env, 'ocpp_worker_notification_result', {
      p_id: id, p_ok: r.ok, p_provider: provider?.name ?? 'none', p_ref: r.ref ?? null, p_error: r.error ?? null, p_permanent: r.permanent ?? false,
    });
    if (!w.ok) report.errors.push(`result ${id}: ${w.detail}`);
    if (r.ok) report.sent++;
    else report.failed++;
  }
  return report;
}

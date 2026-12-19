/**
 * Payment jobs, run by the Worker's scheduled() handler (cron every 5 minutes) when
 * PAYMENT_JOBS = "true":
 *   1. ocpp_worker_payment_sweep       expire unpaid checkouts (+ card and reservation sweeps)
 *   2. ocpp_worker_settlements_due     → adapter.settle → ocpp_worker_payment_settled
 *   3. ocpp_worker_refunds_due         → adapter.refund → ocpp_worker_refund_result
 * The database claims rows (attempt count + backoff), so overlapping runs do not double-send,
 * and adapters get stable idempotency keys. A gateway with no adapter on this Worker is
 * reported as a failure: it retries with backoff and raises a critical alert at 10 attempts.
 */
import type { Env } from '../env';
import { registryRpc, registryRpcList, registryWritable } from '../registry';
import { type GatewayResult, toCentavos } from './gateway';
import { gatewayAdapter } from './index';

export function paymentJobsEnabled(env: Env): boolean {
  return env.PAYMENT_JOBS === 'true' && registryWritable(env);
}

export interface JobReport {
  ran: boolean;
  cardSweep?: unknown;
  reservationSweep?: unknown;
  sweep?: Record<string, unknown>;
  settled: number;
  settleFailed: number;
  refunded: number;
  refundFailed: number;
  errors: string[];
}

async function attempt(fn: () => Promise<GatewayResult>): Promise<GatewayResult> {
  try {
    return await fn();
  } catch (e) {
    return { ok: false, detail: `adapter error: ${(e as Error).name}` };
  }
}

export async function runPaymentJobs(env: Env): Promise<JobReport> {
  const report: JobReport = { ran: false, settled: 0, settleFailed: 0, refunded: 0, refundFailed: 0, errors: [] };
  if (!paymentJobsEnabled(env)) return report;
  report.ran = true;

  const sweep = await registryRpc(env, 'ocpp_worker_payment_sweep', {});
  if (sweep.ok) report.sweep = sweep.result;
  else report.errors.push(`sweep: ${sweep.detail}`);
  // Armed "tap my card" sessions (0013) not tapped within 5 minutes: failed, DEMO hold voided.
  const cards = await registryRpc(env, 'ocpp_worker_card_sweep', {});
  if (cards.ok) report.cardSweep = cards.result;
  else report.errors.push(`card_sweep: ${cards.detail}`);
  // Reservations (0015) the DO alarm did not end, and unpaid reservation checkouts; runs before
  // the settlements so a fee released or kept here is settled in the same run.
  const resv = await registryRpc(env, 'ocpp_worker_reservation_sweep', {});
  if (resv.ok) report.reservationSweep = resv.result;
  else report.errors.push(`reservation_sweep: ${resv.detail}`);

  const due = await registryRpcList(env, 'ocpp_worker_settlements_due', { p_limit: 20 });
  if (!due.ok) report.errors.push(`settlements_due: ${due.detail}`);
  for (const s of due.ok ? due.rows : []) {
    const gateway = String(s.gateway);
    const adapter = gatewayAdapter(env, gateway);
    const hold = toCentavos(s.hold);
    const amount = toCentavos(s.amount);
    const res: GatewayResult =
      !adapter ? { ok: false, detail: `no adapter for gateway ${gateway}` }
      : hold === null || amount === null || amount > hold ? { ok: false, detail: 'invalid settlement amounts' }
      : await attempt(() => adapter.settle({ providerRef: String(s.providerRef), holdCentavos: hold, amountCentavos: amount, supportsHold: s.supportsHold === true, idempotencyKey: `settle:${String(s.paymentId)}` }));
    const w = await registryRpc(env, 'ocpp_worker_payment_settled', { p_payment_id: s.paymentId, p_ok: res.ok, p_detail: res.ok ? null : res.detail.slice(0, 200) });
    if (!w.ok) report.errors.push(`payment_settled: ${w.detail}`);
    if (res.ok) report.settled++;
    else report.settleFailed++;
  }

  const refunds = await registryRpcList(env, 'ocpp_worker_refunds_due', { p_limit: 20 });
  if (!refunds.ok) report.errors.push(`refunds_due: ${refunds.detail}`);
  for (const r of refunds.ok ? refunds.rows : []) {
    const gateway = String(r.gateway);
    const adapter = gatewayAdapter(env, gateway);
    const amount = toCentavos(r.amount);
    const res: GatewayResult =
      !adapter ? { ok: false, detail: `no adapter for gateway ${gateway}` }
      : amount === null || amount <= 0 ? { ok: false, detail: 'invalid refund amount' }
      : await attempt(() => adapter.refund({ providerRef: String(r.providerRef), amountCentavos: amount, idempotencyKey: String(r.idempotencyKey), reason: r.kind === 'unused_prepayment' ? 'unused_prepayment' : 'refund' }));
    const w = await registryRpc(env, 'ocpp_worker_refund_result', {
      p_refund_id: r.refundId,
      p_ok: res.ok,
      p_provider_ref: res.ok ? (res.providerRef ?? null) : null,
      p_error: res.ok ? null : res.detail.slice(0, 200),
    });
    if (!w.ok) report.errors.push(`refund_result: ${w.detail}`);
    if (res.ok) report.refunded++;
    else report.refundFailed++;
  }
  for (const e of report.errors) console.error(`[payments] job: ${e}`);
  return report;
}

/**
 * Payment jobs, run by the Worker's scheduled() handler (cron every 5 minutes) when
 * PAYMENT_JOBS = "true":
 *   0. ocpp_worker_gateway_checks      ask the gateway about open checkouts (a webhook may be lost) and close
 *                                      overdue ones; record the gateway's fee → ocpp_worker_gateway_report
 *   1. ocpp_worker_payment_sweep       expire unpaid checkouts (+ card and reservation sweeps)
 *   2. ocpp_worker_settlements_due     → adapter.settle → ocpp_worker_payment_settled
 *   3. ocpp_worker_refunds_due         → adapter.refund → ocpp_worker_refund_result
 *   4. ocpp_worker_refunds_pending     accepted refunds → adapter.refundStatus → ocpp_worker_refund_final
 *   5. ocpp_worker_ledger_post         write finished sales, fees and refunds to the station owners' ledger (0027)
 * The database claims rows (attempt count + backoff), so overlapping runs do not double-send,
 * and adapters get stable idempotency keys. A gateway with no adapter on this Worker is
 * reported as a failure: it retries with backoff and raises a critical alert at 10 attempts.
 */
import type { Env } from '../env';
import { registryRpc, registryRpcList, registryWritable } from '../registry';
import { type GatewayResult, fromCentavos, toCentavos } from './gateway';
import { gatewayAdapter } from './index';
import { applyPaymentEvent } from './webhook';

/** Rows per run. The Workers Free plan allows 50 subrequests per invocation; the worst case here stays below it. */
const LIMITS = { checks: 4, settlements: 8, refunds: 4, pending: 3 };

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
  /** Accepted by the gateway, not finished yet. */
  refundPending: number;
  /** Paid checkouts found by asking, not by a webhook. */
  recovered: number;
  closed: number;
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
  const report: JobReport = { ran: false, settled: 0, settleFailed: 0, refunded: 0, refundFailed: 0, refundPending: 0, recovered: 0, closed: 0, errors: [] };
  if (!paymentJobsEnabled(env)) return report;
  report.ran = true;

  await checkGateway(env, report); // before the sweep, so a paid checkout is found before its session is cancelled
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

  const due = await registryRpcList(env, 'ocpp_worker_settlements_due', { p_limit: LIMITS.settlements });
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

  const refunds = await registryRpcList(env, 'ocpp_worker_refunds_due', { p_limit: LIMITS.refunds });
  if (!refunds.ok) report.errors.push(`refunds_due: ${refunds.detail}`);
  for (const r of refunds.ok ? refunds.rows : []) {
    const gateway = String(r.gateway);
    const adapter = gatewayAdapter(env, gateway);
    const amount = toCentavos(r.amount);
    const res: GatewayResult =
      !adapter ? { ok: false, detail: `no adapter for gateway ${gateway}` }
      : amount === null || amount <= 0 ? { ok: false, detail: 'invalid refund amount' }
      : await attempt(() => adapter.refund({ providerRef: String(r.providerRef), amountCentavos: amount, idempotencyKey: String(r.idempotencyKey), reason: r.kind === 'unused_prepayment' ? 'unused_prepayment' : 'refund' }));
    const w =
      res.ok && res.pending ?
        await registryRpc(env, 'ocpp_worker_refund_accepted', {
          p_refund_id: r.refundId, p_provider_ref: res.providerRef ?? null, p_claim_url: res.claimUrl ?? null, p_claim_expires_at: res.claimExpiresAt?.toISOString() ?? null,
        })
      : !res.ok && res.final ? await registryRpc(env, 'ocpp_worker_refund_final', { p_refund_id: r.refundId, p_ok: false, p_error: res.detail.slice(0, 200) })
      : await registryRpc(env, 'ocpp_worker_refund_result', {
          p_refund_id: r.refundId,
          p_ok: res.ok,
          p_provider_ref: res.ok ? (res.providerRef ?? null) : null,
          p_error: res.ok ? null : res.detail.slice(0, 200),
        });
    if (!w.ok) report.errors.push(`refund_result: ${w.detail}`);
    if (res.ok && res.pending) report.refundPending++;
    else if (res.ok) report.refunded++;
    else report.refundFailed++;
  }
  await checkPendingRefunds(env, report);
  const ledger = await registryRpc(env, 'ocpp_worker_ledger_post', {});
  if (!ledger.ok) report.errors.push(`ledger_post: ${ledger.detail}`);
  for (const e of report.errors) console.error(`[payments] job: ${e}`);
  return report;
}

async function checkGateway(env: Env, report: JobReport): Promise<void> {
  const due = await registryRpcList(env, 'ocpp_worker_gateway_checks', { p_limit: LIMITS.checks });
  if (!due.ok) report.errors.push(`gateway_checks: ${due.detail}`);
  for (const c of due.ok ? due.rows : []) {
    const gateway = String(c.gateway);
    const ref = String(c.providerRef);
    const adapter = gatewayAdapter(env, gateway);
    if (!adapter?.lookup) continue;
    try {
      const found = await adapter.lookup(ref);
      if (found.state === 'paid') {
        if (c.open === true) {
          // Same path as a webhook. If the real webhook arrives later the database answers already_paid.
          const r = await applyPaymentEvent(env, gateway, { eventId: `lookup:${found.paymentRef}`, type: 'paid', providerRef: ref, amountCentavos: found.amountCentavos, currency: found.currency });
          if (r === 'not_recorded') report.errors.push('lookup event not recorded');
          else report.recovered++;
        } else {
          const w = await registryRpc(env, 'ocpp_worker_gateway_report', {
            p_payment_id: c.paymentId, p_paid: fromCentavos(found.amountCentavos), p_fee: found.feeCentavos === null ? null : fromCentavos(found.feeCentavos),
          });
          if (!w.ok) report.errors.push(`gateway_report: ${w.detail}`);
        }
      } else if (c.overdue === true && (found.state === 'expired' || (await adapter.expireCheckout?.(ref)))) {
        const r = await applyPaymentEvent(env, gateway, { eventId: `expired:${ref}`, type: 'expired', providerRef: ref, amountCentavos: null, currency: 'PHP' });
        if (r === 'not_recorded') report.errors.push('expiry not recorded');
        else report.closed++;
      }
    } catch (e) {
      report.errors.push(`lookup ${gateway}: ${(e as Error).name}`);
    }
  }
}

async function checkPendingRefunds(env: Env, report: JobReport): Promise<void> {
  const due = await registryRpcList(env, 'ocpp_worker_refunds_pending', { p_limit: LIMITS.pending });
  if (!due.ok) report.errors.push(`refunds_pending: ${due.detail}`);
  for (const r of due.ok ? due.rows : []) {
    const adapter = gatewayAdapter(env, String(r.gateway));
    if (!adapter?.refundStatus) continue;
    try {
      const state = await adapter.refundStatus(String(r.refundRef));
      if (state === 'pending') continue;
      const ok = state === 'succeeded';
      const w = await registryRpc(env, 'ocpp_worker_refund_final', { p_refund_id: r.refundId, p_ok: ok, p_error: ok ? null : 'refused, or not claimed by the customer in time' });
      if (!w.ok) report.errors.push(`refund_final: ${w.detail}`);
      else if (ok) report.refunded++;
      else report.refundFailed++;
    } catch (e) {
      report.errors.push(`refund status ${String(r.gateway)}: ${(e as Error).name}`);
    }
  }
}

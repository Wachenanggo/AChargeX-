/**
 * OCPP 1.6J transaction messages (charger → CSMS) backed by the Supabase registry.
 *
 * Validation happens here; every decision that touches money or sessions is made
 * in the database (public.ocpp_worker_call), atomically, from the session's own
 * meter start and tariff — never from values the charger could inflate.
 *
 * If the registry cannot be reached, the charger gets a CALLERROR InternalError.
 * OCPP 1.6 chargers queue and retry transaction messages, so nothing is lost and
 * nothing is ever acknowledged without being stored.
 */
import { OcppError, parseMeterValues16 } from '@achargex/shared';
import { requiredString } from './ocpp16';
import type { RegistryKind } from './registry';

export type RegistryFn = (kind: RegistryKind, data: Record<string, unknown>) => Promise<Record<string, unknown>>;

export interface TxOutcome {
  result: Record<string, unknown>;
  /** Set when the session hit its spending limit: the DO must send RemoteStopTransaction. */
  remoteStopTransactionId?: number;
}

export const TX_ACTIONS: ReadonlySet<string> = new Set([
  'Authorize',
  'StartTransaction',
  'MeterValues',
  'StopTransaction',
  'DataTransfer',
  'DiagnosticsStatusNotification',
  'FirmwareStatusNotification',
]);

const AUTH_STATUSES = new Set(['Accepted', 'Blocked', 'Expired', 'Invalid', 'ConcurrentTx']);

function int(p: Record<string, unknown>, field: string, min: number, required = true): number | undefined {
  const v = p[field];
  if (v === undefined || v === null) {
    if (required) throw new OcppError('OccurenceConstraintViolation', `${field} is required`);
    return undefined;
  }
  if (typeof v !== 'number' || !Number.isInteger(v)) throw new OcppError('TypeConstraintViolation', `${field} must be an integer`);
  if (v < min) throw new OcppError('PropertyConstraintViolation', `${field} must be >= ${min}`);
  return v;
}

function timestamp(p: Record<string, unknown>, field: string): string {
  const v = requiredString(p, field, 40);
  const t = Date.parse(v);
  if (Number.isNaN(t)) throw new OcppError('TypeConstraintViolation', `${field} must be an ISO 8601 date-time`);
  return new Date(t).toISOString();
}

function authStatus(r: Record<string, unknown>): string {
  return typeof r.status === 'string' && AUTH_STATUSES.has(r.status) ? r.status : 'Invalid';
}

export async function handleTx16(action: string, p: Record<string, unknown>, registry: RegistryFn): Promise<TxOutcome> {
  switch (action) {
    case 'Authorize': {
      const idTag = requiredString(p, 'idTag', 20);
      const r = await registry('authorize', { idTag });
      return { result: { idTagInfo: { status: authStatus(r) } } };
    }

    case 'StartTransaction': {
      const data = {
        connectorId: int(p, 'connectorId', 1),
        idTag: requiredString(p, 'idTag', 20),
        meterStart: int(p, 'meterStart', 0),
        timestamp: timestamp(p, 'timestamp'),
      };
      const r = await registry('start', data);
      const transactionId = r.transactionId;
      if (typeof transactionId !== 'number' || !Number.isInteger(transactionId)) {
        throw new OcppError('InternalError', 'Registry returned no transaction id');
      }
      return { result: { transactionId, idTagInfo: { status: authStatus(r) } } };
    }

    case 'MeterValues': {
      const connectorId = int(p, 'connectorId', 0)!;
      const transactionId = int(p, 'transactionId', 0, false);
      if (!Array.isArray(p.meterValue) || p.meterValue.length === 0) {
        throw new OcppError('OccurenceConstraintViolation', 'meterValue is required');
      }
      const m = parseMeterValues16(p.meterValue);
      // Nothing to attribute: whole-charger readings outside a transaction, or no energy/power sample.
      if ((transactionId === undefined && connectorId === 0) || (m.energyWh === undefined && m.powerW === undefined)) {
        return { result: {} };
      }
      const ts = m.timestamp && !Number.isNaN(Date.parse(m.timestamp)) ? new Date(m.timestamp).toISOString() : undefined;
      const r = await registry('meter', {
        transactionId: transactionId !== undefined ? String(transactionId) : undefined,
        connectorId,
        energyWh: m.energyWh,
        powerW: m.powerW,
        soc: m.socPercent,
        timestamp: ts,
      });
      const out: TxOutcome = { result: {} };
      if (r.limitReached === true && typeof r.transactionId === 'number') out.remoteStopTransactionId = r.transactionId;
      return out;
    }

    case 'StopTransaction': {
      const transactionId = int(p, 'transactionId', 0)!;
      const data: Record<string, unknown> = {
        transactionId: String(transactionId),
        meterStop: int(p, 'meterStop', 0),
        timestamp: timestamp(p, 'timestamp'),
      };
      if (p.reason !== undefined) data.reason = requiredString(p, 'reason', 40);
      await registry('stop', data);
      // As in the Node service: the stop is always acknowledged once stored, matched or not.
      return { result: { idTagInfo: { status: 'Accepted' } } };
    }

    case 'DataTransfer':
      requiredString(p, 'vendorId', 255);
      return { result: { status: 'UnknownVendorId' } };

    case 'DiagnosticsStatusNotification':
    case 'FirmwareStatusNotification':
      requiredString(p, 'status', 40);
      return { result: {} };

    default:
      throw new OcppError('NotImplemented', `Action ${action} is not implemented on the Cloudflare OCPP endpoint yet`);
  }
}

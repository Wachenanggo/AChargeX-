/**
 * OCPP 1.6J inbound CALL handling for the Durable Object, as pure functions:
 * each handler returns the CALLRESULT payload and the state change to persist.
 * The Durable Object persists the change BEFORE sending the reply, so state
 * survives hibernation/eviction (no in-memory Maps, no timers).
 *
 * Scope of this slice: BootNotification, Heartbeat, StatusNotification.
 * Every other action is answered NotImplemented — never a fake success.
 * The Node adapter (apps/ocpp/src/ocpp/v16.ts) remains the reference for the rest.
 */
import { OcppError, type ConnectorStatus } from '@achargex/shared';

export interface ConnectorState {
  status: ConnectorStatus;
  errorCode: string;
  updatedAt: string;
}

export interface ChargerState {
  identity: string;
  protocol: 'ocpp1.6';
  /** Incremented on every new WebSocket; a socket with an older epoch is stale. */
  epoch: number;
  connected: boolean;
  connectedAt?: string;
  disconnectedAt?: string;
  boot?: { vendor: string; model: string; firmware?: string; serial?: string; at: string };
  lastHeartbeatAt?: string;
  lastMessageAt?: string;
  connectors: Record<string, ConnectorState>;
}

export interface HandlerResult {
  result: Record<string, unknown>;
  next: ChargerState;
}

export const V16_STATUSES: readonly ConnectorStatus[] = [
  'Available', 'Preparing', 'Charging', 'SuspendedEV', 'SuspendedEVSE', 'Finishing', 'Reserved', 'Unavailable', 'Faulted',
];

/** Actions this Worker implements today. Kept explicit so tests and docs can assert on it. */
export const IMPLEMENTED_V16_ACTIONS = ['BootNotification', 'Heartbeat', 'StatusNotification'] as const;

export function requiredString(p: Record<string, unknown>, field: string, maxLen: number): string {
  const v = p[field];
  if (v === undefined || v === null || v === '') throw new OcppError('OccurenceConstraintViolation', `${field} is required`);
  if (typeof v !== 'string') throw new OcppError('TypeConstraintViolation', `${field} must be a string`);
  if (v.length > maxLen) throw new OcppError('PropertyConstraintViolation', `${field} exceeds ${maxLen} characters`);
  return v;
}

export function optionalString(p: Record<string, unknown>, field: string, maxLen: number): string | undefined {
  if (p[field] === undefined) return undefined;
  return requiredString(p, field, maxLen);
}

export function handleCall16(
  action: string,
  payload: Record<string, unknown>,
  state: ChargerState,
  opts: { now: Date; heartbeatIntervalS: number },
): HandlerResult {
  const at = opts.now.toISOString();
  const base: ChargerState = { ...state, lastMessageAt: at };

  switch (action) {
    case 'BootNotification': {
      // Field limits from the OCPP 1.6 BootNotification.req schema.
      const boot = {
        vendor: requiredString(payload, 'chargePointVendor', 20),
        model: requiredString(payload, 'chargePointModel', 20),
        firmware: optionalString(payload, 'firmwareVersion', 50),
        serial: optionalString(payload, 'chargePointSerialNumber', 25) ?? optionalString(payload, 'chargeBoxSerialNumber', 25),
        at,
      };
      return {
        result: { status: 'Accepted', currentTime: at, interval: opts.heartbeatIntervalS },
        next: { ...base, boot },
      };
    }

    case 'Heartbeat':
      return { result: { currentTime: at }, next: { ...base, lastHeartbeatAt: at } };

    case 'StatusNotification': {
      const connectorId = payload.connectorId;
      if (typeof connectorId !== 'number' || !Number.isInteger(connectorId) || connectorId < 0) {
        throw new OcppError('TypeConstraintViolation', 'connectorId must be a non-negative integer');
      }
      const raw = requiredString(payload, 'status', 20);
      const errorCode = requiredString(payload, 'errorCode', 30);
      if (!(V16_STATUSES as readonly string[]).includes(raw)) {
        throw new OcppError('PropertyConstraintViolation', `Unknown 1.6 status "${raw}"`);
      }
      const connectors = { ...base.connectors, [String(connectorId)]: { status: raw as ConnectorStatus, errorCode, updatedAt: at } };
      return { result: {}, next: { ...base, connectors } };
    }

    default:
      throw new OcppError('NotImplemented', `Action ${action} is not implemented on the Cloudflare OCPP endpoint yet`);
  }
}

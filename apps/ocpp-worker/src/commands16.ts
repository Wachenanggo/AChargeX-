/**
 * Operator commands for an OCPP 1.6J charger, as pure functions: validate the
 * request, build the CALL, and turn the charger's reply into a command status.
 * Same command names, parameters and status mapping as the Node reference
 * (apps/ocpp/src/csms.ts `command()` and apps/ocpp/src/ocpp/v16.ts).
 *
 * A command is "pending" until the charger answers. Its final status is one of
 * Accepted / Rejected / NotSupported (from the charger's CALLRESULT), error (a
 * CALLERROR or a dropped connection), timeout (no answer), or offline (never sent).
 */
import { OcppError, type CommandStatus } from '@achargex/shared';

export const OPERATOR_COMMANDS = ['reset', 'unlock', 'getConfig', 'setConfig', 'availability', 'diagnostics'] as const;
export type OperatorCommand = (typeof OPERATOR_COMMANDS)[number];

export interface CommandRecord {
  id: string;
  command: OperatorCommand;
  status: CommandStatus;
  issuedAt: string;
  completedAt?: string;
  /** What the charger answered (bounded), or why the command failed. */
  detail?: unknown;
}

const MAX_CONFIG_KEYS = 200;
const MAX_VALUE = 500;

export function isOperatorCommand(c: unknown): c is OperatorCommand {
  return typeof c === 'string' && (OPERATOR_COMMANDS as readonly string[]).includes(c);
}

/** The OCPP 1.6 CALL for a command, or an OcppError for invalid parameters. */
export function buildCall16(command: OperatorCommand, params: Record<string, unknown>): { action: string; payload: Record<string, unknown> } {
  switch (command) {
    case 'reset':
      return { action: 'Reset', payload: { type: params.kind === 'hard' ? 'Hard' : 'Soft' } };
    case 'unlock': {
      const connectorId = params.connectorId ?? 1;
      if (typeof connectorId !== 'number' || !Number.isInteger(connectorId) || connectorId < 1 || connectorId > 99) {
        throw new OcppError('PropertyConstraintViolation', 'connectorId must be an integer from 1 to 99');
      }
      return { action: 'UnlockConnector', payload: { connectorId } };
    }
    case 'getConfig': {
      const keys = params.keys;
      if (keys === undefined) return { action: 'GetConfiguration', payload: {} };
      if (!Array.isArray(keys) || keys.length > 50 || !keys.every((k) => typeof k === 'string' && k.length >= 1 && k.length <= 50)) {
        throw new OcppError('PropertyConstraintViolation', 'keys must be up to 50 strings of 1–50 characters');
      }
      return { action: 'GetConfiguration', payload: keys.length ? { key: keys } : {} };
    }
    case 'setConfig': {
      const { key, value } = params;
      if (typeof key !== 'string' || key.length < 1 || key.length > 50) throw new OcppError('PropertyConstraintViolation', 'key must be 1–50 characters');
      if (typeof value !== 'string' || value.length > MAX_VALUE) throw new OcppError('PropertyConstraintViolation', `value must be a string of at most ${MAX_VALUE} characters`);
      return { action: 'ChangeConfiguration', payload: { key, value } };
    }
    case 'availability': {
      const { connectorId, type } = params;
      if (typeof connectorId !== 'number' || !Number.isInteger(connectorId) || connectorId < 0 || connectorId > 99) {
        throw new OcppError('PropertyConstraintViolation', 'connectorId must be an integer from 0 (whole charger) to 99');
      }
      if (type !== 'Operative' && type !== 'Inoperative') throw new OcppError('PropertyConstraintViolation', 'type must be Operative or Inoperative');
      return { action: 'ChangeAvailability', payload: { connectorId, type } };
    }
    case 'diagnostics': {
      // `location` is made by the charger's Durable Object, never by the browser.
      const { location, days } = params;
      if (typeof location !== 'string' || !location) throw new OcppError('PropertyConstraintViolation', 'location is required');
      const now = Date.now();
      return { action: 'GetDiagnostics', payload: { location, retries: 1, startTime: new Date(now - (typeof days === 'number' ? days : 1) * 86_400_000).toISOString(), stopTime: new Date(now).toISOString() } };
    }
  }
}

/** Map the charger's CALLRESULT payload to a command status, as the Node CSMS does. */
export function resultStatus16(command: OperatorCommand, payload: Record<string, unknown>): { status: CommandStatus; detail: unknown } {
  if (command === 'getConfig') {
    const list = Array.isArray(payload.configurationKey) ? payload.configurationKey : [];
    const keys = list.slice(0, MAX_CONFIG_KEYS).flatMap((k) => {
      if (!k || typeof k !== 'object') return [];
      const e = k as Record<string, unknown>;
      if (typeof e.key !== 'string') return [];
      return [{ key: e.key.slice(0, 50), value: typeof e.value === 'string' ? e.value.slice(0, MAX_VALUE) : undefined, readonly: e.readonly === true }];
    });
    const unknownKey = Array.isArray(payload.unknownKey) ? payload.unknownKey.filter((k) => typeof k === 'string').slice(0, 50) : [];
    return { status: 'Accepted', detail: { configurationKey: keys, unknownKey, truncated: list.length > MAX_CONFIG_KEYS } };
  }
  if (command === 'diagnostics') {
    // OCPP 1.6 §5.7: no fileName means that the charger has nothing to send.
    const fileName = typeof payload.fileName === 'string' && payload.fileName ? payload.fileName.slice(0, 255) : null;
    return fileName ? { status: 'Accepted', detail: { fileName } } : { status: 'Rejected', detail: { message: 'The charger has no diagnostic file' } };
  }
  const s = typeof payload.status === 'string' ? payload.status : '';
  // ChangeAvailability "Scheduled": the charger accepted and applies it after the running transaction.
  const ok = s === 'Accepted' || (command === 'unlock' && s === 'Unlocked') || (command === 'setConfig' && s === 'RebootRequired') || (command === 'availability' && s === 'Scheduled');
  const status: CommandStatus = ok ? 'Accepted' : s === 'NotSupported' ? 'NotSupported' : 'Rejected';
  return { status, detail: { charger: s || 'no status' } };
}

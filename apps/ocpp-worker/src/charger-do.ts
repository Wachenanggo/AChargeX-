/**
 * One Durable Object per charger identity. Owns that charger's WebSocket and
 * processes its frames one at a time (the DO input gate serialises them).
 *
 * Uses the WebSocket Hibernation API: the object may be evicted from memory
 * while the socket stays open, so everything needed later lives in DO storage
 * or the socket attachment — never in instance fields, module globals or timers.
 */
import { DurableObject } from 'cloudflare:workers';
import { CALL, CALLRESULT, OcppError, encodeError, encodeResult, parseFrame } from '@achargex/shared';
import { FRAME_LOG_SIZE, type LoggedFrame, maskFrame } from './frame-log';
import { CHUNK_BYTES, type DiagnosticsInfo, type DiagnosticsRecord, FILE_RETENTION_MS, UPLOAD_WINDOW_MS, safeFileName, tokenHash } from './diagnostics';
import { type Env, heartbeatInterval } from './env';
import { type ChargerState, handleCall16 } from './ocpp16';
import { type RegistryKind, type ReservationEventKind, registryCall, registryCommandResult, registryReservationEvent, registryStartFailed, registryWritable } from './registry';
import { TX_ACTIONS, handleTx16 } from './transactions16';
import { OCTT_IDENTITY_RE } from './test-triggers';
import { type CommandRecord, type OperatorCommand, buildCall16, isOperatorCommand, resultStatus16 } from './commands16';

/** Headers the Worker sets after validation. Client-supplied copies are stripped. */
export const H_IDENTITY = 'x-achargex-identity';
export const H_PROTOCOL = 'x-achargex-protocol';
export const H_OFFERED = 'x-achargex-offered-protocol';
/** "basic" when the Worker verified the charger's password; "dev" in dev mode. */
export const H_AUTHENTICATED = 'x-achargex-authenticated';

export const CLOSE_REPLACED = 4001;
/** "No supported OCPP subprotocol offered" (RFC 6455 1002 = protocol error); sent by the entry Worker. */
export const CLOSE_UNSUPPORTED_SUBPROTOCOL = 1002;
export const CLOSE_STALE = 4002;
/** No frame from the charger for 3 heartbeat intervals. */
export const CLOSE_NO_HEARTBEAT = 4003;
/** The charger's password was rotated: it must reconnect with the new one. */
export const CLOSE_CREDENTIALS_ROTATED = 4004;

export interface ConnectionInfo {
  connected: boolean;
  connectedAt?: string;
  disconnectedAt?: string;
  bootedThisConnection: boolean;
  boot?: { vendor: string; model: string; firmware?: string; at: string };
  lastHeartbeatAt?: string;
  lastMessageAt?: string;
  connectors: Record<string, { status: string; errorCode: string; updatedAt: string }>;
}

/** Outbound CALLs wait this long for the charger's CALLRESULT/CALLERROR. */
export const CALL_TIMEOUT_MS = 30_000;
const CALL_PREFIX = 'call:';
/** After an accepted RemoteStart, the charger has this long to send StartTransaction. */
export const START_WAIT_MS = 90_000;
const AWAIT_PREFIX = 'await:';
/** RemoteStops asked for while the charger was offline; sent on its next frame. */
const STOPQ_PREFIX = 'stopq:';
/** A queued stop older than this is dropped (the charger reports the transaction itself on reconnect). */
export const STOP_QUEUE_MAX_AGE_MS = 24 * 60 * 60_000;

/** A RemoteStop waiting for the charger to come back online. */
export interface QueuedStop {
  transactionId: number;
  queuedAt: number;
}

/** An outbound CALL awaiting its reply. Stored before sending, so it survives hibernation. */
export type PendingCall =
  | { action: 'RemoteStopTransaction'; transactionId: number; sentAt: number; expiresAt: number }
  | { action: 'RemoteStartTransaction'; sessionId: string; sentAt: number; expiresAt: number }
  /** Operator command (commands16.ts); its record lives under CMD_PREFIX + commandId. */
  | { action: 'Command'; commandId: string; command: OperatorCommand; sentAt: number; expiresAt: number }
  /** Reservation CALLs (migration 0015). Only the charger's answer changes the reservation. */
  | { action: 'ReserveNow'; reservationId: string; sentAt: number; expiresAt: number }
  | { action: 'CancelReservation'; reservationId: string; sentAt: number; expiresAt: number }
  /** Test-only CALL from the tzi-OCTT trigger API (test-triggers.ts). No business effect. */
  | { action: 'TestCall'; ocppAction: string; sentAt: number; expiresAt: number };

/** Outcome of a test-only CALL, stored for the waiting trigger request. */
export type TestCallOutcome =
  | { outcome: 'result'; payload: Record<string, unknown> }
  | { outcome: 'error'; code: string; description: string }
  | { outcome: 'offline' }
  | { outcome: 'timeout' };

const TESTRES_PREFIX = 'testres:';
/** Reservations this charger accepted or was asked for, keyed by reservation id, for the expiry alarm. */
const RESV_PREFIX = 'resv:';

/** A reservation's expiry, reported to the registry by the alarm (the payment job is the backstop). */
export interface ReservationExpiry {
  reservationId: string;
  ocppReservationId: number;
  expiresAt: number;
}

export interface ReserveRequest {
  reservationId: string;
  ocppReservationId: number;
  connectorId: number;
  idTag: string;
  expiresAt: string;
}
const CMD_PREFIX = 'cmd:';
/** Command records older than this are pruned when a new command is issued. */
export const COMMAND_RETENTION_MS = 7 * 24 * 60 * 60_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A session whose RemoteStart was accepted, waiting for the charger's StartTransaction. */
export interface AwaitStart {
  sessionId: string;
  expiresAt: number;
}

interface Attachment {
  identity: string;
  epoch: number;
}

const STATE_KEY = 'state';
const LOG_KEY = 'log';
const AUTH_KEY = 'auth';
const DIAG_KEY = 'diag';
const DIAG_CHUNK = 'diagf:';

/**
 * Failed-login throttle, per charger identity. After AUTH_MAX_FAILURES failed
 * logins inside AUTH_WINDOW_MS, new handshakes for this identity are refused
 * (before any hashing) for AUTH_LOCK_MS. Sockets already open are not touched.
 * The lock is short on purpose: a lockout an attacker triggers also blocks the
 * real charger, which then reconnects with backoff.
 */
export const AUTH_MAX_FAILURES = 10;
export const AUTH_WINDOW_MS = 5 * 60_000;
export const AUTH_LOCK_MS = 5 * 60_000;

interface AuthThrottle {
  failures: number;
  windowStart: number;
  lockedUntil?: number;
}

export class ChargerDO extends DurableObject<Env> {
  /**
   * Frames from one charger are processed strictly in order. The DO input gate
   * does not cover outgoing fetches (registry calls), so ordering is enforced
   * here. In-memory is fine: an object only hibernates when this chain is idle.
   */
  private chain: Promise<void> = Promise.resolve();
  private unlogged: LoggedFrame[] = [];
  private logChain: Promise<void> = Promise.resolve();

  /** Returns the lock expiry (ms epoch) if new logins are refused right now, else null. */
  async authLockedUntil(now = Date.now()): Promise<number | null> {
    const t = await this.ctx.storage.get<AuthThrottle>(AUTH_KEY);
    return t?.lockedUntil && t.lockedUntil > now ? t.lockedUntil : null;
  }

  /** Records one failed login. Returns the lock expiry if this failure triggered a lock. */
  async recordAuthFailure(now = Date.now()): Promise<number | null> {
    const prev = await this.ctx.storage.get<AuthThrottle>(AUTH_KEY);
    const fresh = !prev || now - prev.windowStart > AUTH_WINDOW_MS || (prev.lockedUntil !== undefined && prev.lockedUntil <= now);
    const t: AuthThrottle = fresh ? { failures: 1, windowStart: now } : { ...prev!, failures: prev!.failures + 1 };
    if (t.failures >= AUTH_MAX_FAILURES) t.lockedUntil = now + AUTH_LOCK_MS;
    await this.ctx.storage.put(AUTH_KEY, t);
    return t.lockedUntil ?? null;
  }


  private async load(identity: string): Promise<ChargerState> {
    const s = await this.ctx.storage.get<ChargerState>(STATE_KEY);
    return s ?? { identity, protocol: 'ocpp1.6', epoch: 0, connected: false, connectors: {} };
  }

  /** Read-only snapshot, used by tests via RPC. Not exposed over HTTP. */
  async getState(): Promise<ChargerState | undefined> {
    return this.ctx.storage.get<ChargerState>(STATE_KEY);
  }

  /**
   * Live connection facts for the owner/operator API. `bootedThisConnection` is true
   * only when a BootNotification was accepted on the socket that is open now, which is
   * what commissioning requires (a boot from an earlier connection does not count).
   */
  async connectionInfo(): Promise<ConnectionInfo> {
    const s = await this.ctx.storage.get<ChargerState>(STATE_KEY);
    const open = this.ctx.getWebSockets().length > 0;
    const connected = Boolean(s?.connected && open);
    return {
      connected,
      connectedAt: connected ? s?.connectedAt : undefined,
      disconnectedAt: s?.disconnectedAt,
      bootedThisConnection: Boolean(connected && s?.boot && s.connectedAt && s.boot.at >= s.connectedAt),
      boot: s?.boot ? { vendor: s.boot.vendor, model: s.boot.model, firmware: s.boot.firmware, at: s.boot.at } : undefined,
      lastHeartbeatAt: s?.lastHeartbeatAt,
      lastMessageAt: s?.lastMessageAt,
      connectors: Object.fromEntries(Object.entries(s?.connectors ?? {}).map(([k, c]) => [k, { status: c.status, errorCode: c.errorCode, updatedAt: c.updatedAt }])),
    };
  }

  /** Closes the charger's socket(s), e.g. after its password was rotated. Returns how many were open. */
  async dropConnection(reason: string): Promise<number> {
    const sockets = this.ctx.getWebSockets();
    for (const ws of sockets) {
      try {
        ws.close(CLOSE_CREDENTIALS_ROTATED, reason.slice(0, 100));
      } catch {
        /* already closing */
      }
    }
    return sockets.length;
  }

  /** Outbound CALLs awaiting a reply, used by tests via RPC. */
  async pendingCalls(): Promise<Record<string, PendingCall | AwaitStart | QueuedStop | ReservationExpiry>> {
    return Object.fromEntries([
      ...(await this.ctx.storage.list<PendingCall>({ prefix: CALL_PREFIX })),
      ...(await this.ctx.storage.list<AwaitStart>({ prefix: AWAIT_PREFIX })),
      ...(await this.ctx.storage.list<QueuedStop>({ prefix: STOPQ_PREFIX })),
      ...(await this.ctx.storage.list<ReservationExpiry>({ prefix: RESV_PREFIX })),
    ]);
  }

  /** The socket of the current connection epoch, if the charger is connected. */
  private currentSocket(state: ChargerState | undefined): WebSocket | undefined {
    if (!state?.connected) return undefined;
    return this.ctx.getWebSockets().find((w) => (w.deserializeAttachment() as Attachment | null)?.epoch === state.epoch);
  }

  private staleAfterMs(): number {
    return heartbeatInterval(this.env) * 3 * 1000;
  }

  /** Every message to the charger goes through here, so that the operator's log is complete. */
  private transmit(ws: WebSocket, text: string): void {
    ws.send(text);
    this.note('out', maskFrame(text));
  }

  private note(direction: LoggedFrame['direction'], frame: string): void {
    if (this.unlogged.length === 0) this.ctx.waitUntil(Promise.resolve().then(() => this.saveLog()));
    this.unlogged.push({ id: crypto.randomUUID(), at: new Date().toISOString(), direction, frame });
  }

  /** The log is a help for operators: failing to write it never affects the charger. */
  private saveLog(): Promise<void> {
    this.logChain = this.logChain.then(async () => {
      const add = this.unlogged.splice(0);
      if (!add.length) return;
      const log = (await this.ctx.storage.get<LoggedFrame[]>(LOG_KEY)) ?? [];
      await this.ctx.storage.put(LOG_KEY, [...log, ...add].slice(-FRAME_LOG_SIZE));
    }).catch((e) => console.warn(`[log] not saved: ${(e as Error).message}`));
    return this.logChain;
  }

  /** The last messages, oldest first. Heartbeats are left out: they say nothing new and would fill the log. */
  async frameLog(): Promise<LoggedFrame[]> {
    await this.saveLog();
    return (await this.ctx.storage.get<LoggedFrame[]>(LOG_KEY)) ?? [];
  }

  /** Make sure the single DO alarm fires no later than `at`. */
  private async ensureAlarm(at: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > at) await this.ctx.storage.setAlarm(at);
  }

  /** Best-effort status mirror to Supabase: never delays or fails an OCPP reply. */
  private mirror(identity: string, kind: RegistryKind, data: Record<string, unknown> = {}): void {
    if (!registryWritable(this.env)) return;
    this.ctx.waitUntil(
      registryCall(this.env, identity, kind, data).then((r) => {
        if (!r.ok) console.warn(`[mirror] ${kind} for ${identity} failed: ${r.detail}`);
      }),
    );
  }

  /** Registry call whose failure must reach the charger as a CALLERROR (so it retries). */
  private async registryOrThrow(identity: string, kind: RegistryKind, data: Record<string, unknown>) {
    const r = await registryCall(this.env, identity, kind, data);
    if (!r.ok) {
      console.error(`[registry] ${kind} for ${identity} failed: ${r.detail}`);
      throw new OcppError('InternalError', 'Charger registry unavailable; retry later');
    }
    return r.result;
  }

  /** Send a CALL to the charger after persisting its correlation record. */
  private async sendRemoteStop(ws: WebSocket, transactionId: number): Promise<void> {
    const id = crypto.randomUUID();
    const now = Date.now();
    const pending: PendingCall = { action: 'RemoteStopTransaction', transactionId, sentAt: now, expiresAt: now + CALL_TIMEOUT_MS };
    await this.ctx.storage.put(CALL_PREFIX + id, pending);
    await this.ensureAlarm(pending.expiresAt);
    try {
      this.transmit(ws, JSON.stringify([CALL, id, 'RemoteStopTransaction', { transactionId }]));
    } catch (e) {
      await this.ctx.storage.delete(CALL_PREFIX + id); // never sent: no reply to wait for
      throw e;
    }
  }

  /**
   * A CALL that was rejected, errored or timed out. A failed RemoteStop puts the
   * session back to charging; a failed RemoteStart fails the session and voids its hold.
   */
  private async callFailed(identity: string, p: PendingCall, error: string): Promise<void> {
    if (p.action === 'TestCall') return; // the waiting trigger request reports the timeout itself
    if (p.action === 'Command') {
      await this.finishCommand(p.commandId, 'timeout', { message: error });
      return;
    }
    if (p.action === 'ReserveNow' || p.action === 'CancelReservation') {
      await this.reservationEvent(identity, p.reservationId, p.action === 'ReserveNow' ? 'rejected' : 'cancel_failed', error);
      return;
    }
    if (p.action === 'RemoteStopTransaction') {
      const r = await registryCall(this.env, identity, 'stop_failed', { transactionId: String(p.transactionId), error });
      if (!r.ok) console.error(`[registry] stop_failed for ${identity} failed: ${r.detail}`);
    } else {
      await this.startFailed(identity, p.sessionId, error);
    }
  }

  private async startFailed(identity: string, sessionId: string, error: string): Promise<void> {
    const r = await registryStartFailed(this.env, identity, sessionId, error);
    if (!r.ok) console.error(`[registry] start_failed for ${identity} failed: ${r.detail}`);
  }

  /**
   * Ask the connected charger to start a session the registry created ('starting').
   * Returns once the CALL is sent; the reply, a timeout, or a missing
   * StartTransaction fails the session through the registry. Never reports a
   * start it did not send.
   */
  async remoteStart(sessionId: string, idTag: string, connectorId: number): Promise<{ ok: boolean; detail?: string }> {
    const state = await this.ctx.storage.get<ChargerState>(STATE_KEY);
    const ws = this.currentSocket(state);
    if (!state || !ws) return { ok: false, detail: 'Charger is offline' };

    const id = crypto.randomUUID();
    const now = Date.now();
    const pending: PendingCall = { action: 'RemoteStartTransaction', sessionId, sentAt: now, expiresAt: now + CALL_TIMEOUT_MS };
    await this.ctx.storage.put(CALL_PREFIX + id, pending);
    await this.ensureAlarm(pending.expiresAt);
    try {
      this.transmit(ws, JSON.stringify([CALL, id, 'RemoteStartTransaction', { connectorId, idTag }]));
    } catch {
      await this.ctx.storage.delete(CALL_PREFIX + id);
      return { ok: false, detail: 'Charger connection lost' };
    }
    return { ok: true };
  }

  private async reservationEvent(identity: string, reservationId: string, kind: ReservationEventKind, detail?: string): Promise<void> {
    if (kind !== 'accepted' && kind !== 'cancel_failed') await this.ctx.storage.delete(RESV_PREFIX + reservationId);
    const r = await registryReservationEvent(this.env, identity, reservationId, kind, detail);
    if (!r.ok) console.error(`[reservation] ${kind} for ${identity} not recorded: ${r.detail}`);
  }

  /**
   * ReserveNow for a reservation the registry created ('requested'). The correlation and the
   * expiry record are stored before sending; the reply (or none) is reported to the registry.
   * Returns ok only if the CALL was sent; an offline charger is refused, never queued.
   */
  async reserveNow(req: ReserveRequest): Promise<{ ok: boolean; detail?: string }> {
    const expires = Date.parse(req.expiresAt);
    if (!UUID_RE.test(req.reservationId) || !Number.isInteger(req.ocppReservationId) || req.ocppReservationId < 1
        || !Number.isInteger(req.connectorId) || req.connectorId < 1 || req.connectorId > 99
        || !/^AR[0-9A-F]{12}$/.test(req.idTag) || !(expires > Date.now())) {
      return { ok: false, detail: 'Invalid reservation request' };
    }
    const state = await this.ctx.storage.get<ChargerState>(STATE_KEY);
    const ws = this.currentSocket(state);
    if (!state || !ws) return { ok: false, detail: 'Charger is offline' };

    const id = crypto.randomUUID();
    const now = Date.now();
    const pending: PendingCall = { action: 'ReserveNow', reservationId: req.reservationId, sentAt: now, expiresAt: now + CALL_TIMEOUT_MS };
    const expiry: ReservationExpiry = { reservationId: req.reservationId, ocppReservationId: req.ocppReservationId, expiresAt: expires };
    await this.ctx.storage.put({ [CALL_PREFIX + id]: pending, [RESV_PREFIX + req.reservationId]: expiry });
    await this.ensureAlarm(pending.expiresAt);
    try {
      this.transmit(ws, JSON.stringify([CALL, id, 'ReserveNow', {
        connectorId: req.connectorId,
        expiryDate: new Date(expires).toISOString(),
        idTag: req.idTag,
        reservationId: req.ocppReservationId,
      }]));
    } catch {
      await this.ctx.storage.delete([CALL_PREFIX + id, RESV_PREFIX + req.reservationId]);
      return { ok: false, detail: 'Charger connection lost' };
    }
    return { ok: true };
  }

  /** CancelReservation; the reservation ends only when the charger answers. */
  async cancelReservation(reservationId: string, ocppReservationId: number): Promise<{ ok: boolean; detail?: string }> {
    if (!UUID_RE.test(reservationId) || !Number.isInteger(ocppReservationId) || ocppReservationId < 1) return { ok: false, detail: 'Invalid reservation' };
    const ws = this.currentSocket(await this.ctx.storage.get<ChargerState>(STATE_KEY));
    if (!ws) return { ok: false, detail: 'Charger is offline' };
    const id = crypto.randomUUID();
    const now = Date.now();
    const pending: PendingCall = { action: 'CancelReservation', reservationId, sentAt: now, expiresAt: now + CALL_TIMEOUT_MS };
    await this.ctx.storage.put(CALL_PREFIX + id, pending);
    await this.ensureAlarm(pending.expiresAt);
    try {
      this.transmit(ws, JSON.stringify([CALL, id, 'CancelReservation', { reservationId: ocppReservationId }]));
    } catch {
      await this.ctx.storage.delete(CALL_PREFIX + id);
      return { ok: false, detail: 'Charger connection lost' };
    }
    return { ok: true };
  }

  /**
   * Operator command (Reset, UnlockConnector, GetConfiguration, ChangeConfiguration).
   * Idempotent per commandId: a repeated id returns the existing record and sends
   * nothing. The record is stored as 'pending' and the correlation persisted BEFORE
   * the CALL is sent. Offline chargers are refused ('offline'), never queued: a
   * delayed Reset or Unlock could surprise whoever is at the charger later.
   */
  async command(commandId: string, command: string, params: Record<string, unknown> = {}): Promise<CommandRecord | { error: string }> {
    if (!UUID_RE.test(commandId)) return { error: 'commandId must be a UUID' };
    if (!isOperatorCommand(command)) return { error: `Unknown command ${command}` };
    const existing = await this.ctx.storage.get<CommandRecord>(CMD_PREFIX + commandId);
    if (existing) return existing;

    let call: { action: string; payload: Record<string, unknown> };
    let upload: DiagnosticsRecord | null = null;
    try {
      if (command === 'diagnostics') {
        const token = crypto.randomUUID().replace(/-/g, '');
        const identity = (await this.ctx.storage.get<ChargerState>(STATE_KEY))?.identity ?? '';
        upload = { state: 'asked', requestedAt: new Date().toISOString(), expiresAt: Date.now() + UPLOAD_WINDOW_MS, tokenHash: await tokenHash(token) };
        params = { ...params, location: `${String(params.origin)}/ocpp-files/${encodeURIComponent(identity)}/${token}/` };
      }
      call = buildCall16(command, params ?? {});
    } catch (e) {
      return { error: (e as Error).message };
    }
    await this.pruneCommands();

    const now = Date.now();
    const record: CommandRecord = { id: commandId, command, status: 'pending', issuedAt: new Date(now).toISOString() };
    const ws = this.currentSocket(await this.ctx.storage.get<ChargerState>(STATE_KEY));
    if (!ws) {
      const offline: CommandRecord = { ...record, status: 'offline', completedAt: record.issuedAt, detail: { message: 'Charger is offline; command not sent' } };
      await this.ctx.storage.put(CMD_PREFIX + commandId, offline);
      return offline;
    }

    const pending: PendingCall = { action: 'Command', commandId, command, sentAt: now, expiresAt: now + CALL_TIMEOUT_MS };
    if (upload) await this.dropDiagnostics(); // one file per charger: a new request replaces the old one
    await this.ctx.storage.put({ [CMD_PREFIX + commandId]: record, [CALL_PREFIX + commandId]: pending, ...(upload ? { [DIAG_KEY]: upload } : {}) });
    await this.ensureAlarm(pending.expiresAt);
    try {
      this.transmit(ws, JSON.stringify([CALL, commandId, call.action, call.payload]));
    } catch {
      await this.ctx.storage.delete(CALL_PREFIX + commandId);
      return this.finishCommand(commandId, 'offline', { message: 'Charger connection lost before sending' });
    }
    return record;
  }

  private async dropDiagnostics(): Promise<void> {
    const keys = [...(await this.ctx.storage.list({ prefix: DIAG_CHUNK })).keys()];
    if (keys.length) await this.ctx.storage.delete(keys);
    await this.ctx.storage.delete(DIAG_KEY);
  }

  private async uploadRecord(token: string): Promise<DiagnosticsRecord | null> {
    const d = await this.ctx.storage.get<DiagnosticsRecord>(DIAG_KEY);
    return d?.tokenHash && d.expiresAt > Date.now() && d.tokenHash === (await tokenHash(token)) ? d : null;
  }

  /** Whether this one-time address still waits for its file. */
  async uploadOpen(token: string): Promise<boolean> {
    return (await this.uploadRecord(token)) !== null;
  }

  /** Keeps the file and closes the address. False when the address was used meanwhile. */
  async saveDiagnostics(token: string, bytes: Uint8Array, fileName?: string): Promise<boolean> {
    const d = await this.uploadRecord(token);
    if (!d) return false;
    const now = Date.now();
    const chunks = Math.ceil(bytes.byteLength / CHUNK_BYTES);
    for (let i = 0; i < chunks; i++) {
      void this.ctx.storage.put(`${DIAG_CHUNK}${String(i).padStart(4, '0')}`, bytes.slice(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES));
    }
    await this.ctx.storage.put<DiagnosticsRecord>(DIAG_KEY, {
      state: 'received', requestedAt: d.requestedAt, expiresAt: now + FILE_RETENTION_MS, fileName: d.fileName ?? fileName, size: bytes.byteLength, receivedAt: new Date(now).toISOString(), chunks,
    });
    await this.ensureAlarm(now + FILE_RETENTION_MS);
    return true;
  }

  async diagnosticsInfo(): Promise<DiagnosticsInfo | null> {
    const d = await this.ctx.storage.get<DiagnosticsRecord>(DIAG_KEY);
    return d ? { state: d.state, requestedAt: d.requestedAt, fileName: d.fileName, size: d.size, receivedAt: d.receivedAt } : null;
  }

  async readDiagnostics(): Promise<{ fileName: string; bytes: Uint8Array } | null> {
    const d = await this.ctx.storage.get<DiagnosticsRecord>(DIAG_KEY);
    if (d?.state !== 'received') return null;
    const bytes = new Uint8Array(d.size ?? 0);
    let at = 0;
    for (const part of (await this.ctx.storage.list<Uint8Array>({ prefix: DIAG_CHUNK })).values()) {
      bytes.set(part, at);
      at += part.byteLength;
    }
    return at === bytes.byteLength ? { fileName: d.fileName ?? 'diagnostics.bin', bytes } : null;
  }

  /** What the charger says about the file. Our own copy, once it is here, has the last word. */
  private async diagnosticsUpdate(change: Partial<DiagnosticsRecord>): Promise<void> {
    const d = await this.ctx.storage.get<DiagnosticsRecord>(DIAG_KEY);
    if (!d) return;
    await this.ctx.storage.put<DiagnosticsRecord>(DIAG_KEY, { ...d, ...(d.state === 'received' ? { fileName: change.fileName ?? d.fileName } : change) });
  }

  /** The durable record of an operator command, if this charger has it. */
  async getCommand(commandId: string): Promise<CommandRecord | null> {
    return (await this.ctx.storage.get<CommandRecord>(CMD_PREFIX + commandId)) ?? null;
  }

  private async finishCommand(commandId: string, status: CommandRecord['status'], detail: unknown): Promise<CommandRecord> {
    const prev = await this.ctx.storage.get<CommandRecord>(CMD_PREFIX + commandId);
    // Only a pending command can finish; a late or duplicate reply never rewrites a final status.
    if (!prev || prev.status !== 'pending') return prev!;
    const done: CommandRecord = { ...prev, status, detail, completedAt: new Date().toISOString() };
    await this.ctx.storage.put(CMD_PREFIX + commandId, done);
    // Best effort: the Control API also copies a final DO record into Supabase when it reads one.
    if (registryWritable(this.env)) {
      this.ctx.waitUntil(
        registryCommandResult(this.env, commandId, status, detail).then((r) => {
          if (!r.ok) console.warn(`[command] result for ${commandId} not recorded: ${r.detail}`);
        }),
      );
    }
    return done;
  }

  private async pruneCommands(): Promise<void> {
    const cutoff = Date.now() - COMMAND_RETENTION_MS;
    const old = [...(await this.ctx.storage.list<CommandRecord>({ prefix: CMD_PREFIX }))]
      .filter(([, r]) => r.status !== 'pending' && Date.parse(r.issuedAt) < cutoff)
      .map(([k]) => k);
    if (old.length) await this.ctx.storage.delete(old.slice(0, 128));
  }

  /**
   * Test-only (tzi-OCTT trigger API): send one CALL to a CF-TEST-OCTT-* charger and
   * wait for its reply. The correlation record is persisted before sending, like any
   * other CALL; the reply is stored under its message id and read back here. The
   * reply has no business effect: no session, payment or registry change.
   */
  async testCall(action: string, payload: Record<string, unknown>, timeoutMs: number): Promise<TestCallOutcome> {
    const state = await this.ctx.storage.get<ChargerState>(STATE_KEY);
    if (!state || !OCTT_IDENTITY_RE.test(state.identity)) return { outcome: 'offline' };
    const ws = this.currentSocket(state);
    if (!ws) return { outcome: 'offline' };

    const id = crypto.randomUUID();
    const now = Date.now();
    const pending: PendingCall = { action: 'TestCall', ocppAction: action, sentAt: now, expiresAt: now + Math.min(timeoutMs, CALL_TIMEOUT_MS) };
    await this.ctx.storage.put(CALL_PREFIX + id, pending);
    await this.ensureAlarm(pending.expiresAt);
    try {
      this.transmit(ws, JSON.stringify([CALL, id, action, payload]));
    } catch {
      await this.ctx.storage.delete(CALL_PREFIX + id);
      return { outcome: 'offline' };
    }
    // The open request keeps this object in memory; poll storage, where the reply lands.
    while (Date.now() < pending.expiresAt) {
      await new Promise((r) => setTimeout(r, 50));
      const out = await this.ctx.storage.get<TestCallOutcome>(TESTRES_PREFIX + id);
      if (out) {
        await this.ctx.storage.delete(TESTRES_PREFIX + id);
        return out;
      }
    }
    await this.ctx.storage.delete(CALL_PREFIX + id);
    return { outcome: 'timeout' };
  }

  /**
   * Ask the charger to stop a transaction the registry put in 'stopping'.
   * If the charger is offline the stop is queued in DO storage and sent on the
   * charger's next frame; a reply that is not Accepted (or no reply) reverts
   * the session to charging through the registry (stop_failed).
   */
  async remoteStop(transactionId: number): Promise<{ ok: boolean; queued?: boolean; detail?: string }> {
    if (!Number.isInteger(transactionId) || transactionId < 0) return { ok: false, detail: 'Bad transaction id' };
    const ws = this.currentSocket(await this.ctx.storage.get<ChargerState>(STATE_KEY));
    if (ws) {
      try {
        await this.sendRemoteStop(ws, transactionId);
        return { ok: true };
      } catch {
        /* socket died between lookup and send: queue below */
      }
    }
    await this.ctx.storage.put<QueuedStop>(STOPQ_PREFIX + transactionId, { transactionId, queuedAt: Date.now() });
    return { ok: true, queued: true };
  }

  /** Send RemoteStops queued while the charger was offline, on its current socket. */
  private async flushQueuedStops(ws: WebSocket): Promise<void> {
    const queued = await this.ctx.storage.list<QueuedStop>({ prefix: STOPQ_PREFIX });
    if (queued.size === 0) return;
    const state = await this.ctx.storage.get<ChargerState>(STATE_KEY);
    const att = ws.deserializeAttachment() as Attachment | null;
    if (!state?.connected || att?.epoch !== state.epoch) return;
    for (const [key, q] of queued) {
      await this.ctx.storage.delete(key);
      if (Date.now() - q.queuedAt > STOP_QUEUE_MAX_AGE_MS) continue;
      try {
        await this.sendRemoteStop(ws, q.transactionId);
      } catch {
        await this.ctx.storage.put(key, q); // socket gone again; keep for the next connection
        return;
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    const identity = request.headers.get(H_IDENTITY);
    const offered = request.headers.get(H_OFFERED);
    const authn = request.headers.get(H_AUTHENTICATED);
    if (!identity || !offered || request.headers.get(H_PROTOCOL) !== 'ocpp1.6') {
      return new Response('Bad Request', { status: 400 });
    }
    if (authn !== 'basic' && !(authn === 'dev' && this.env.OCPP_DEV_MODE === 'true')) {
      return new Response('Unauthorized', { status: 401 });
    }

    // A successful login clears the failed-login throttle.
    if (request.headers.get(H_AUTHENTICATED) === 'basic') await this.ctx.storage.delete(AUTH_KEY);

    const prev = await this.load(identity);
    const epoch = prev.epoch + 1;
    const now = new Date().toISOString();

    // Persist the new epoch first, then retire older sockets: a replaced socket
    // can no longer change this charger's state, even if it sends more frames.
    await this.ctx.storage.put<ChargerState>(STATE_KEY, {
      ...prev,
      identity,
      epoch,
      connected: true,
      connectedAt: now,
      disconnectedAt: undefined,
    });
    for (const old of this.ctx.getWebSockets()) {
      try {
        old.close(CLOSE_REPLACED, 'Replaced by a newer connection');
      } catch {
        /* already closing */
      }
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, [identity]);
    server.serializeAttachment({ identity, epoch } satisfies Attachment);

    this.mirror(identity, 'connected');
    await this.ensureAlarm(Date.now() + this.staleAfterMs());

    // Echo exactly the token the charger offered (e.g. "ocpp1.6").
    return new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': offered } });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const run = this.chain.then(() => this.processMessage(ws, message)).then(() => this.flushQueuedStops(ws));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async processMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const att = ws.deserializeAttachment() as Attachment | null;
    if (!att) return ws.close(1011, 'Missing connection metadata');
    const state = await this.load(att.identity);
    if (att.epoch !== state.epoch) return ws.close(CLOSE_STALE, 'Stale connection');

    if (typeof message !== 'string') {
      this.note('in', `(binary message, ${message.byteLength} bytes)`);
      this.transmit(ws, encodeError('-1', 'ProtocolError', 'OCPP-J frames must be text'));
      return;
    }

    let frame;
    try {
      frame = parseFrame(message);
    } catch (e) {
      this.note('in', maskFrame(message));
      this.transmit(ws, encodeError(recoverId(message), (e as OcppError).code ?? 'ProtocolError', (e as Error).message));
      return;
    }

    const quiet = frame.type === CALL && frame.action === 'Heartbeat';
    if (!quiet) this.note('in', maskFrame(message));
    const at = new Date().toISOString();

    if (frame.type !== CALL) {
      // Reply to one of our CALLs. Unknown ids (late, duplicate, unsolicited) are ignored.
      await this.ctx.storage.put<ChargerState>(STATE_KEY, { ...state, lastMessageAt: at });
      const key = CALL_PREFIX + frame.id;
      const pending = await this.ctx.storage.get<PendingCall>(key);
      if (!pending) return;
      await this.ctx.storage.delete(key);
      if (pending.action === 'Command') {
        if (frame.type === CALLRESULT) {
          const r = resultStatus16(pending.command, frame.payload as Record<string, unknown>);
          if (pending.command === 'diagnostics') {
            await this.diagnosticsUpdate(r.status === 'Accepted' ? { fileName: safeFileName((r.detail as { fileName: string }).fileName) } : { state: 'failed' });
          }
          await this.finishCommand(pending.commandId, r.status, r.detail);
        } else {
          await this.finishCommand(pending.commandId, 'error', { code: frame.code, message: frame.description.slice(0, 200) });
        }
        return;
      }
      if (pending.action === 'TestCall') {
        const out: TestCallOutcome = frame.type === CALLRESULT
          ? { outcome: 'result', payload: frame.payload as Record<string, unknown> }
          : { outcome: 'error', code: frame.code, description: frame.description };
        await this.ctx.storage.put(TESTRES_PREFIX + frame.id, out);
        return;
      }
      const replied = frame.type === CALLRESULT ? String((frame.payload as { status?: unknown }).status ?? '') : '';
      if (pending.action === 'ReserveNow') {
        if (replied === 'Accepted') {
          const exp = await this.ctx.storage.get<ReservationExpiry>(RESV_PREFIX + pending.reservationId);
          if (exp) await this.ensureAlarm(exp.expiresAt);
          await this.reservationEvent(att.identity, pending.reservationId, 'accepted');
        } else {
          const why = frame.type === CALLRESULT ? `Charger replied ${replied || 'without a status'}` : `Charger error ${frame.code}`;
          await this.reservationEvent(att.identity, pending.reservationId, 'rejected', why);
        }
        return;
      }
      if (pending.action === 'CancelReservation') {
        // Rejected means the charger holds no such reservation (OCPP 1.6 §6.5): the connector is not held.
        if (frame.type === CALLRESULT && (replied === 'Accepted' || replied === 'Rejected')) {
          await this.reservationEvent(att.identity, pending.reservationId, 'cancelled', `Charger replied ${replied}`);
        } else {
          await this.reservationEvent(att.identity, pending.reservationId, 'cancel_failed', frame.type === CALLRESULT ? `Charger replied ${replied || 'without a status'}` : `Charger error ${frame.code}`);
        }
        return;
      }
      const accepted = frame.type === CALLRESULT && (frame.payload as { status?: unknown }).status === 'Accepted';
      if (!accepted) {
        const why = frame.type === CALLRESULT
          ? `Charger replied ${String((frame.payload as { status?: unknown }).status ?? 'without a status')}`
          : `Charger error ${frame.code}`;
        await this.callFailed(att.identity, pending, why);
      } else if (pending.action === 'RemoteStartTransaction') {
        const wait: AwaitStart = { sessionId: pending.sessionId, expiresAt: Date.now() + START_WAIT_MS };
        await this.ctx.storage.put(AWAIT_PREFIX + pending.sessionId, wait);
        await this.ensureAlarm(wait.expiresAt);
      }
      return;
    }

    try {
      if (TX_ACTIONS.has(frame.action)) {
        // Record activity first; never write a state copy loaded before the registry await.
        await this.ctx.storage.put<ChargerState>(STATE_KEY, { ...state, lastMessageAt: at });
        const out = await handleTx16(frame.action, frame.payload, (kind, data) => this.registryOrThrow(att.identity, kind, data));
        this.transmit(ws, encodeResult(frame.id, out.result));
        if (frame.action === 'DiagnosticsStatusNotification') {
          const state = ({ Uploading: 'uploading', Uploaded: 'uploaded', UploadFailed: 'failed' } as const)[String((frame.payload as { status?: unknown }).status) as 'Uploaded'];
          if (state) await this.diagnosticsUpdate({ state });
        }
        if (out.remoteStopTransactionId !== undefined) await this.sendRemoteStop(ws, out.remoteStopTransactionId);
        return;
      }

      const { result, next } = handleCall16(frame.action, frame.payload, state, {
        now: new Date(at),
        heartbeatIntervalS: heartbeatInterval(this.env),
      });
      await this.ctx.storage.put<ChargerState>(STATE_KEY, next); // persist, then reply
      if (quiet) ws.send(encodeResult(frame.id, result));
      else this.transmit(ws, encodeResult(frame.id, result));

      if (frame.action === 'BootNotification' && next.boot) {
        this.mirror(att.identity, 'boot', { vendor: next.boot.vendor, model: next.boot.model, firmware: next.boot.firmware });
      } else if (frame.action === 'Heartbeat') {
        this.mirror(att.identity, 'heartbeat');
      } else if (frame.action === 'StatusNotification') {
        const p = frame.payload as { connectorId: number; status: string; errorCode: string };
        this.mirror(att.identity, 'status', { connectorId: p.connectorId, status: p.status, errorCode: p.errorCode });
      }
    } catch (e) {
      try {
        if (e instanceof OcppError) this.transmit(ws, encodeError(frame.id, e.code, e.message, e.details));
        else this.transmit(ws, encodeError(frame.id, 'InternalError', 'Internal error'));
      } catch {
        /* socket already closed */
      }
    }
  }

  /**
   * Single alarm for this charger: expires unanswered CALLs and closes a
   * connection that has gone quiet for 3 heartbeat intervals.
   */
  async alarm(): Promise<void> {
    const now = Date.now();
    const state = await this.ctx.storage.get<ChargerState>(STATE_KEY);
    const identity = state?.identity;
    let next = Infinity;

    for (const [key, p] of await this.ctx.storage.list<PendingCall>({ prefix: CALL_PREFIX })) {
      if (p.expiresAt <= now) {
        await this.ctx.storage.delete(key);
        if (identity) await this.callFailed(identity, p, `Charger did not answer ${p.action}`);
      } else {
        next = Math.min(next, p.expiresAt);
      }
    }

    // Accepted starts with no StartTransaction yet. The registry ignores sessions already charging.
    for (const [key, w] of await this.ctx.storage.list<AwaitStart>({ prefix: AWAIT_PREFIX })) {
      if (w.expiresAt <= now) {
        await this.ctx.storage.delete(key);
        if (identity) await this.startFailed(identity, w.sessionId, 'Charger accepted the start but never started a transaction');
      } else {
        next = Math.min(next, w.expiresAt);
      }
    }

    // Reservation expiry: the registry ends it ('expired', or 'failed' if never confirmed).
    for (const [key, r] of await this.ctx.storage.list<ReservationExpiry>({ prefix: RESV_PREFIX })) {
      if (r.expiresAt <= now) {
        await this.ctx.storage.delete(key);
        if (identity) await this.reservationEvent(identity, r.reservationId, 'expired');
      } else {
        next = Math.min(next, r.expiresAt);
      }
    }

    const diag = await this.ctx.storage.get<DiagnosticsRecord>(DIAG_KEY);
    if (diag?.state === 'received') {
      if (diag.expiresAt <= now) await this.dropDiagnostics();
      else next = Math.min(next, diag.expiresAt);
    }

    if (state?.connected) {
      const last = Date.parse(state.lastMessageAt ?? state.connectedAt ?? new Date(now).toISOString());
      if (now - last >= this.staleAfterMs()) {
        for (const ws of this.ctx.getWebSockets()) {
          try {
            ws.close(CLOSE_NO_HEARTBEAT, 'No heartbeat');
          } catch {
            /* already closed */
          }
        }
        await this.ctx.storage.put<ChargerState>(STATE_KEY, { ...state, connected: false, disconnectedAt: new Date(now).toISOString() });
        this.mirror(state.identity, 'disconnected');
      } else {
        next = Math.min(next, last + this.staleAfterMs());
      }
    }

    if (next !== Infinity) await this.ctx.storage.setAlarm(next);
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    const att = ws.deserializeAttachment() as Attachment | null;
    if (att) {
      const state = await this.load(att.identity);
      // Only the current socket may mark the charger offline.
      if (att.epoch === state.epoch && state.connected) {
        await this.ctx.storage.put<ChargerState>(STATE_KEY, { ...state, connected: false, disconnectedAt: new Date().toISOString() });
        this.mirror(att.identity, 'disconnected');
        // Operator commands cannot be answered on a closed socket: fail them now, as the Node CSMS does.
        for (const [key, p] of await this.ctx.storage.list<PendingCall>({ prefix: CALL_PREFIX })) {
          if (p.action !== 'Command') continue;
          await this.ctx.storage.delete(key);
          await this.finishCommand(p.commandId, 'error', { message: 'Charger disconnected before answering' });
        }
      }
    }
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, reason);
    } catch {
      /* already closed */
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws, 1011, 'WebSocket error');
  }
}

function recoverId(text: string): string {
  try {
    const a = JSON.parse(text);
    if (Array.isArray(a) && typeof a[1] === 'string' && a[1].length > 0 && a[1].length <= 36) return a[1];
  } catch {
    /* not JSON */
  }
  return '-1';
}

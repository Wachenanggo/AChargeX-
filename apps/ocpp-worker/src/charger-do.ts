/**
 * One Durable Object per charger identity. Owns that charger's WebSocket and
 * processes its frames one at a time (the DO input gate serialises them).
 *
 * Uses the WebSocket Hibernation API: the object may be evicted from memory
 * while the socket stays open, so everything needed later lives in DO storage
 * or the socket attachment — never in instance fields, module globals or timers.
 */
import { DurableObject } from 'cloudflare:workers';
import { CALL, OcppError, encodeError, encodeResult, parseFrame } from '@achargex/shared';
import { type Env, heartbeatInterval } from './env';
import { type ChargerState, handleCall16 } from './ocpp16';

/** Headers the Worker sets after validation. Client-supplied copies are stripped. */
export const H_IDENTITY = 'x-achargex-identity';
export const H_PROTOCOL = 'x-achargex-protocol';
export const H_OFFERED = 'x-achargex-offered-protocol';

export const CLOSE_REPLACED = 4001;
export const CLOSE_STALE = 4002;

interface Attachment {
  identity: string;
  epoch: number;
}

const STATE_KEY = 'state';

export class ChargerDO extends DurableObject<Env> {
  private async load(identity: string): Promise<ChargerState> {
    const s = await this.ctx.storage.get<ChargerState>(STATE_KEY);
    return s ?? { identity, protocol: 'ocpp1.6', epoch: 0, connected: false, connectors: {} };
  }

  /** Read-only snapshot, used by tests via RPC. Not exposed over HTTP. */
  async getState(): Promise<ChargerState | undefined> {
    return this.ctx.storage.get<ChargerState>(STATE_KEY);
  }

  async fetch(request: Request): Promise<Response> {
    const identity = request.headers.get(H_IDENTITY);
    const offered = request.headers.get(H_OFFERED);
    if (!identity || !offered || request.headers.get(H_PROTOCOL) !== 'ocpp1.6') {
      return new Response('Bad Request', { status: 400 });
    }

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

    // Echo exactly the token the charger offered (e.g. "ocpp1.6").
    return new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': offered } });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const att = ws.deserializeAttachment() as Attachment | null;
    if (!att) return ws.close(1011, 'Missing connection metadata');
    const state = await this.load(att.identity);
    if (att.epoch !== state.epoch) return ws.close(CLOSE_STALE, 'Stale connection');

    if (typeof message !== 'string') {
      ws.send(encodeError('-1', 'ProtocolError', 'OCPP-J frames must be text'));
      return;
    }

    let frame;
    try {
      frame = parseFrame(message);
    } catch (e) {
      ws.send(encodeError(recoverId(message), (e as OcppError).code ?? 'ProtocolError', (e as Error).message));
      return;
    }

    if (frame.type !== CALL) {
      // This slice sends no CALLs to chargers yet, so any CALLRESULT/CALLERROR is
      // unsolicited. Durable outbound correlation is Phase 1b (see migration doc).
      return;
    }

    try {
      const { result, next } = handleCall16(frame.action, frame.payload, state, {
        now: new Date(),
        heartbeatIntervalS: heartbeatInterval(this.env),
      });
      await this.ctx.storage.put<ChargerState>(STATE_KEY, next); // persist, then reply
      ws.send(encodeResult(frame.id, result));
    } catch (e) {
      if (e instanceof OcppError) ws.send(encodeError(frame.id, e.code, e.message, e.details));
      else ws.send(encodeError(frame.id, 'InternalError', 'Internal error'));
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    const att = ws.deserializeAttachment() as Attachment | null;
    if (att) {
      const state = await this.load(att.identity);
      // Only the current socket may mark the charger offline.
      if (att.epoch === state.epoch) {
        await this.ctx.storage.put<ChargerState>(STATE_KEY, { ...state, connected: false, disconnectedAt: new Date().toISOString() });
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

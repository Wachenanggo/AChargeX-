/**
 * Monthly update of the stations that are not on AChargeX, from Open Charge Map (AX-GO-009, migration 0033).
 * Runs in scheduled() when STATION_JOBS = "true" and OPENCHARGEMAP_KEY is set. The database decides when it is due (a month
 * after the last good one, a day after a failed one) and refuses a list that looks incomplete, so the old one stays.
 * Never starts, stops or changes a charger.
 */
import { fetchEvcs, normalizeEvcsRows, OPEN_CHARGE_MAP_URL, type OpenChargeMapPoi, openChargeMapRows } from '@achargex/shared';
import type { Env } from './env';
import { registryRpc, registryWritable } from './registry';

export function stationJobsEnabled(env: Env): boolean {
  return env.STATION_JOBS === 'true' && !!env.OPENCHARGEMAP_KEY && registryWritable(env);
}

export async function runStationJobs(env: Env, at = Date.now()): Promise<{ ran: boolean; result?: Record<string, unknown>; error?: string }> {
  // The cron runs every 5 minutes; asking the database once an hour is enough.
  if (!stationJobsEnabled(env) || new Date(at).getUTCMinutes() >= 5) return { ran: false };
  const start = await registryRpc(env, 'ocpp_worker_evcs_update_begin', {});
  if (!start.ok) return { ran: false, error: start.detail };
  if (start.result.due !== true) return { ran: false };

  const end = async (args: { p_records?: unknown; p_rejected?: unknown; p_processed?: number; p_etag?: string; p_error?: string }) => {
    const r = await registryRpc(env, 'ocpp_worker_evcs_update_end', { p_records: null, p_rejected: null, p_processed: null, p_etag: null, p_error: null, ...args }, 20_000);
    return r.ok ? { ran: true, result: r.result } : { ran: true, error: r.detail };
  };
  try {
    const got = await fetchEvcs(OPEN_CHARGE_MAP_URL, {
      fetch: (url, init) => fetch(url, { ...init, headers: { ...(init?.headers as Record<string, string>), 'X-API-Key': env.OPENCHARGEMAP_KEY! }, signal: AbortSignal.timeout(20_000) }),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      maxPages: 1,
      retries: 1,
      etag: typeof start.result.etag === 'string' ? start.result.etag : undefined,
    });
    if (got.unchanged) return await end({});
    const parsed = normalizeEvcsRows(openChargeMapRows(got.rows as unknown as OpenChargeMapPoi[]).rows, 'openchargemap');
    if (!parsed.records.length) throw new Error('The answer has no station we can use.');
    return await end({ p_records: parsed.records, p_rejected: parsed.rejected, p_processed: got.rows.length, p_etag: got.etag });
  } catch (e) {
    return { ...(await end({ p_error: (e as Error).message })), error: (e as Error).message };
  }
}

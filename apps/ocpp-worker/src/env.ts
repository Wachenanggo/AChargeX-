import type { ChargerDO } from './charger-do';

export interface Env {
  CHARGER: DurableObjectNamespace<ChargerDO>;
  /** "production" | "preview" | "development". Anything else is treated as production. */
  ENVIRONMENT: string;
  /** "true" = accept unauthenticated chargers and plain ws://. Never in production. */
  OCPP_DEV_MODE: string;
  HEARTBEAT_INTERVAL_S: string;
  /** "true" enables the /test browser console (CF-TEST-* identities only). Turn off before production. */
  OCPP_TEST_CONSOLE?: string;
  /** Worker secrets — set with `wrangler secret put`, never in code or VITE_* vars. */
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
}

export type ConfigCheck = { ok: true; devMode: boolean; supabaseReady: boolean } | { ok: false; reason: string };

/**
 * Mirrors apps/ocpp/src/config.ts: refuse unsafe production settings instead of
 * silently running with them.
 */
export function checkConfig(env: Env): ConfigCheck {
  const isProduction = !['preview', 'development'].includes(env.ENVIRONMENT);
  const devMode = env.OCPP_DEV_MODE === 'true';
  if (devMode && isProduction) {
    return { ok: false, reason: 'OCPP_DEV_MODE=true is not allowed when ENVIRONMENT is production' };
  }
  const supabaseReady = Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY && /^https:\/\//.test(env.SUPABASE_URL));
  return { ok: true, devMode, supabaseReady };
}

export function heartbeatInterval(env: Env): number {
  const n = Number(env.HEARTBEAT_INTERVAL_S);
  return Number.isInteger(n) && n >= 10 && n <= 3600 ? n : 60;
}

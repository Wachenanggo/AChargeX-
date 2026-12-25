import type { ChargerDO } from './charger-do';

export interface Env {
  CHARGER: DurableObjectNamespace<ChargerDO>;
  /** "production" | "test" | "preview" | "development". Anything but preview/development is treated as production; "test" additionally allows the CF-TEST browser console. */
  ENVIRONMENT: string;
  /** "true" = accept unauthenticated chargers and plain ws://. Never in production. */
  OCPP_DEV_MODE: string;
  HEARTBEAT_INTERVAL_S: string;
  /** "true" enables the /test browser console (CF-TEST-* identities only). Turn off before production. */
  OCPP_TEST_CONSOLE?: string;
  /** Worker secrets — set with `wrangler secret put`, never in code or VITE_* vars. */
  SUPABASE_URL?: string;
  /** Option A: full service-role key (reads chargers via PostgREST directly). */
  SUPABASE_SERVICE_ROLE_KEY?: string;
  /**
   * Option B (no service key): the project's publishable key plus a Worker token
   * whose SHA-256 is in ocpp_private.worker_tokens (supabase/migrations/0002).
   * Lookups go through public.ocpp_worker_charger_lookup.
   */
  SUPABASE_PUBLISHABLE_KEY?: string;
  OCPP_LOOKUP_TOKEN?: string;
  /** "true" serves the customer charging API under /api (customer-api.ts). */
  CUSTOMER_API?: string;
  /** "true" also serves the owner (Network) API under /api (owner-api.ts); needs CUSTOMER_API too. */
  OWNER_API?: string;
  /** "true" also serves the operator console (Control) API under /api (operator-api.ts); needs CUSTOMER_API. */
  CONTROL_API?: string;
  /** Public web app origin (https) used to build QR label URLs, e.g. https://app.example.ph. */
  PUBLIC_APP_URL?: string;
  /** Comma-separated browser origins allowed to call /api (exact scheme://host[:port]). */
  ALLOWED_ORIGINS?: string;
  /** "true" serves the test-only tzi-OCTT trigger API (test-triggers.ts). Refused in production. */
  OCPP_TEST_TRIGGERS?: string;
  /** Worker secret (≥ 32 characters) that must appear in the trigger API path. */
  OCPP_TEST_TRIGGER_TOKEN?: string;
  /**
   * Worker secret (≥ 32 characters) for the sandbox payment gateway (src/payments/sandbox.ts).
   * Only used when ENVIRONMENT is "development"; refused in production.
   */
  PAYMENT_SANDBOX_SECRET?: string;
  /** Worker secrets for PayMongo. sk_live_ keys only when ENVIRONMENT is "production"; sk_test_ keys never there. */
  PAYMONGO_SECRET_KEY?: string;
  PAYMONGO_WEBHOOK_SECRET?: string;
  /** "true" lets the scheduled() handler run the payment jobs (sweep, settlements, refunds). */
  PAYMENT_JOBS?: string;
  /** "true" lets the scheduled() handler send queued notifications (src/notifications.ts). */
  NOTIFICATION_JOBS?: string;
  /** "true" lets the scheduled() handler update the outside stations once a month (src/station-jobs.ts). Needs migration 0033. */
  STATION_JOBS?: string;
  /** Worker secret: free key for api.openchargemap.io. */
  OPENCHARGEMAP_KEY?: string;
  /** "log" (default: records, sends nothing) or "resend" (needs RESEND_API_KEY and EMAIL_FROM). */
  EMAIL_PROVIDER?: string;
  /** Worker secret for the Resend email API. */
  RESEND_API_KEY?: string;
  /** Verified sender, e.g. "AChargeX <no-reply@mail.example.ph>". */
  EMAIL_FROM?: string;
}

export type RegistryMode = 'service_key' | 'lookup_token' | null;

/**
 * The registry URL must be https. The one exception: a loopback http URL
 * (a local test stub, see scripts/sap/registry-stub.mjs) when ENVIRONMENT is
 * development AND dev mode is on, which checkConfig refuses in production.
 */
export function registryUrlAllowed(env: Env): boolean {
  const u = env.SUPABASE_URL;
  if (!u) return false;
  if (/^https:\/\//.test(u)) return true;
  return env.ENVIRONMENT === 'development' && env.OCPP_DEV_MODE === 'true' && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(u);
}

/** Which way the Worker can read the charger registry, preferring the service key. */
export function registryMode(env: Env): RegistryMode {
  if (!registryUrlAllowed(env)) return null;
  if (env.SUPABASE_SERVICE_ROLE_KEY) return 'service_key';
  if (env.SUPABASE_PUBLISHABLE_KEY && env.OCPP_LOOKUP_TOKEN && env.OCPP_LOOKUP_TOKEN.length >= 32) return 'lookup_token';
  return null;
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
  if (env.OCPP_TEST_TRIGGERS === 'true' && isProduction) {
    return { ok: false, reason: 'OCPP_TEST_TRIGGERS=true is not allowed when ENVIRONMENT is production' };
  }
  if (env.PAYMENT_SANDBOX_SECRET && isProduction) {
    return { ok: false, reason: 'PAYMENT_SANDBOX_SECRET is not allowed when ENVIRONMENT is production' };
  }
  if (env.PAYMONGO_SECRET_KEY) {
    // "test" is strict like production elsewhere, but it is where test keys belong.
    const nonProd = ['test', 'preview', 'development'].includes(env.ENVIRONMENT);
    const live = env.PAYMONGO_SECRET_KEY.startsWith('sk_live_');
    if (!live && !env.PAYMONGO_SECRET_KEY.startsWith('sk_test_')) return { ok: false, reason: 'PAYMONGO_SECRET_KEY must be a secret key (sk_test_… or sk_live_…)' };
    if (live && env.ENVIRONMENT !== 'production') return { ok: false, reason: 'a live PayMongo key is only allowed when ENVIRONMENT is production' };
    if (!live && !nonProd) return { ok: false, reason: 'a test PayMongo key is not allowed when ENVIRONMENT is production' };
    if (!env.PAYMONGO_WEBHOOK_SECRET) return { ok: false, reason: 'PAYMONGO_WEBHOOK_SECRET is required with PAYMONGO_SECRET_KEY' };
  }
  const supabaseReady = registryMode(env) !== null;
  return { ok: true, devMode, supabaseReady };
}

export function heartbeatInterval(env: Env): number {
  const n = Number(env.HEARTBEAT_INTERVAL_S);
  return Number.isInteger(n) && n >= 10 && n <= 3600 ? n : 60;
}

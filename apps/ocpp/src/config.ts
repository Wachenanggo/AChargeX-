/**
 * Pure configuration loader for the OCPP service. Production (non-demo) mode refuses to start
 * with unsafe settings, so a pilot cannot accidentally run open CORS, an unauthenticated
 * simulator, or demo payments against real chargers.
 */
import type { OcppServerOptions } from './app';

export type ServiceConfig = OcppServerOptions;

export function loadConfig(env: Record<string, string | undefined>): ServiceConfig {
  const supabase =
    env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY
      ? { url: env.SUPABASE_URL, serviceKey: env.SUPABASE_SERVICE_ROLE_KEY, jwtSecret: env.SUPABASE_JWT_SECRET || undefined }
      : undefined;
  const demoMode = env.DEMO_MODE ? env.DEMO_MODE === 'true' : !supabase;

  // Hosts like Render expose the public URL (RENDER_EXTERNAL_URL); derive defaults from it.
  const externalUrl = (env.PUBLIC_APP_URL ?? env.RENDER_EXTERNAL_URL ?? '').replace(/\/$/, '');
  const derivedOcppUrl = externalUrl ? externalUrl.replace(/^http/, 'ws') + '/ocpp' : undefined;

  const simulator = env.SIMULATOR ? env.SIMULATOR === 'true' : demoMode;
  const allowDemoPaymentOnReal = env.ALLOW_DEMO_PAYMENT_ON_REAL === 'true';
  const corsOrigin = env.CORS_ORIGIN ?? '*';

  if (!demoMode) {
    const problems: string[] = [];
    if (!corsOrigin.trim() || corsOrigin.split(',').map((s) => s.trim()).includes('*')) {
      problems.push('CORS_ORIGIN must list exact origins (for example https://wachenanggo.github.io), not "*"');
    }
    if (!externalUrl) problems.push('PUBLIC_APP_URL must be set to the public https URL of this service');
    if (simulator && !env.SIM_SECRET) problems.push('SIMULATOR=true requires SIM_SECRET');
    if (env.OCTT_TRIGGERS === 'true') problems.push('OCTT_TRIGGERS=true (test-only tzi-OCTT API) is not allowed in production mode');
    if (allowDemoPaymentOnReal && env.PILOT_DEMO_WALLET !== 'true') {
      problems.push('ALLOW_DEMO_PAYMENT_ON_REAL=true requires PILOT_DEMO_WALLET=true (owner-only demo wallet)');
    }
    if (problems.length) {
      throw new Error(`Refusing to start in production mode:\n - ${problems.join('\n - ')}`);
    }
  }

  let octt: ServiceConfig['octt'];
  if (env.OCTT_TRIGGERS === 'true') {
    const token = env.OCTT_TRIGGER_TOKEN ?? '';
    const chargerPassword = env.OCTT_CHARGER_PASSWORD ?? '';
    if (token.length < 32) throw new Error('OCTT_TRIGGERS=true requires OCTT_TRIGGER_TOKEN of at least 32 characters');
    if (chargerPassword.length < 16) throw new Error('OCTT_TRIGGERS=true requires OCTT_CHARGER_PASSWORD of at least 16 characters');
    octt = { token, chargerPassword };
  }

  return {
    octt,
    port: Number(env.PORT ?? 8080),
    demoMode,
    simulator,
    simSpeed: Number(env.SIM_SPEED ?? 20),
    simSecret: env.SIM_SECRET,
    allowUnregistered: env.ALLOW_UNREGISTERED_CHARGERS ? env.ALLOW_UNREGISTERED_CHARGERS === 'true' : demoMode,
    publicOcppUrl: env.PUBLIC_OCPP_URL ?? derivedOcppUrl,
    publicAppUrl: externalUrl || 'http://localhost:5173',
    staticDir: env.STATIC_DIR || undefined,
    demoStaffPasscode: env.DEMO_STAFF_PASSCODE || undefined,
    heartbeatS: Number(env.HEARTBEAT_INTERVAL ?? 60),
    corsOrigin,
    allowDemoPaymentOnReal,
    supabase,
  };
}

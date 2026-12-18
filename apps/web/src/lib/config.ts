const env = import.meta.env;

export const API_URL: string = (env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ?? '';
/**
 * Optional: base URL of the Cloudflare Worker's customer API. When set, the
 * customer charging calls (config, station list/detail, sessions, payments) go
 * there; everything else stays on VITE_API_URL (the Node CSMS). Unset = Node only.
 */
export const CHARGING_API_URL: string = (env.VITE_CHARGING_API_URL as string | undefined)?.replace(/\/$/, '') ?? '';
/**
 * Optional, with VITE_CHARGING_API_URL: "true" also sends the owner (Network) calls to
 * the Worker (apps/ocpp-worker/src/owner-api.ts). Needs migration 0008 and OWNER_API on
 * the Worker. Unset = owner calls stay on the Node service.
 */
export const OWNER_API_ON_WORKER: boolean = !!CHARGING_API_URL && env.VITE_OWNER_API_ON_WORKER === 'true';
export const SUPABASE_URL = (env.VITE_SUPABASE_URL as string | undefined) || '';
export const SUPABASE_ANON_KEY = (env.VITE_SUPABASE_ANON_KEY as string | undefined) || '';
export const SUPABASE_CONFIGURED = !!(SUPABASE_URL && SUPABASE_ANON_KEY);
export const GOOGLE_OAUTH = env.VITE_GOOGLE_OAUTH === 'true';
/** Base path the app is served from ('/' or e.g. '/AChargeX-/' on GitHub Pages). */
export const BASE_PATH: string = import.meta.env.BASE_URL || '/';
/** Public app URL without trailing slash, including any sub-path. */
export const APP_URL = (typeof window !== 'undefined' ? window.location.origin : 'http://localhost:5173') + BASE_PATH.replace(/\/$/, '');

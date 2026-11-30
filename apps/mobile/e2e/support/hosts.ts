import { resolveAppEnv } from '../../src/appEnv';

// Hosts the e2e suite must never reach. The app bundle hard-codes several of
// these (src/appEnv.ts, packages/content), so every one of them is either
// answered by a synthetic stub or aborted by the harness — never forwarded.
export const PRODUCTION_HOSTS = [
  'secavejbaapapvvqbwed.supabase.co',
  'clearpass-app-production.up.railway.app',
  'clearpass-app.vercel.app',
  'getclearpass.co.uk',
  'api.revenuecat.com',
  'api.stripe.com',
  'js.stripe.com',
  'checkout.stripe.com',
  'api.anthropic.com',
  'o0.ingest.sentry.io',
  'o0.ingest.de.sentry.io',
] as const;

export const SUPABASE_PROJECT_REF = 'secavejbaapapvvqbwed';
export const SUPABASE_HOST = `${SUPABASE_PROJECT_REF}.supabase.co`;
export const RAILWAY_HOST = 'clearpass-app-production.up.railway.app';

// ── The backend the exported bundle under test talks to ─────────────────────
//
// The export bakes in EXPO_PUBLIC_APP_ENV / _SUPABASE_URL / _SUPABASE_ANON_KEY /
// _API_URL / _UI_V2 at build time. Run the suite with the SAME values (the
// default webServer export inherits them from this process) and the harness
// resolves them exactly as the app does (src/appEnv.ts, release build):
//
//   unset / production -> production Supabase + Railway (both always stubbed)
//   local / staging    -> EXPO_PUBLIC_SUPABASE_URL + EXPO_PUBLIC_API_URL
//                         (stubbed too, even on loopback: a stubbed test must
//                         never reach the real local stack with a fake token)
//
// A misconfigured local/staging env throws here, as the app would at startup.
export const APP_CONFIG = resolveAppEnv(
  {
    EXPO_PUBLIC_APP_ENV: process.env.EXPO_PUBLIC_APP_ENV,
    EXPO_PUBLIC_SUPABASE_URL: process.env.EXPO_PUBLIC_SUPABASE_URL,
    EXPO_PUBLIC_SUPABASE_ANON_KEY: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY,
    EXPO_PUBLIC_API_URL: process.env.EXPO_PUBLIC_API_URL,
    EXPO_PUBLIC_UI_V2: process.env.EXPO_PUBLIC_UI_V2,
  },
  { isDev: false },
);

/** Origin of the Supabase project the bundle uses (production or local/staging). */
export const APP_SUPABASE_ORIGIN = new URL(APP_CONFIG.supabaseUrl).origin;
/** Origin of the ClearPass API server the bundle uses (Railway or local/staging). */
export const APP_API_ORIGIN = new URL(APP_CONFIG.apiUrl).origin;

/**
 * supabase-js (web) persists the session in localStorage under
 * `sb-<first label of the Supabase hostname>-auth-token` (SupabaseClient
 * constructor), e.g. sb-secavejbaapapvvqbwed-auth-token in production and
 * sb-127-auth-token for a local stack on http://127.0.0.1:<port>.
 */
export const SUPABASE_AUTH_STORAGE_KEY = `sb-${new URL(APP_CONFIG.supabaseUrl).hostname.split('.')[0]}-auth-token`;

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function isLoopback(hostname: string): boolean {
  return LOOPBACK.has(hostname);
}

function defaultPort(protocol: string): string {
  return protocol === 'https:' || protocol === 'wss:' ? '443' : '80';
}

/**
 * Same server? Compares host and port, ignoring http/ws scheme differences
 * (Realtime uses ws:// on the Supabase origin) and treating every loopback
 * spelling as one host.
 */
export function sameServer(url: URL, origin: string): boolean {
  const o = new URL(origin);
  const hostA = isLoopback(url.hostname) ? 'loopback' : url.hostname;
  const hostB = isLoopback(o.hostname) ? 'loopback' : o.hostname;
  return hostA === hostB && (url.port || defaultPort(url.protocol)) === (o.port || defaultPort(o.protocol));
}

/** A request to the Supabase project the bundle is configured for, or any *.supabase.co. */
export function isSupabaseUrl(url: URL): boolean {
  return url.hostname.endsWith('.supabase.co') || sameServer(url, APP_SUPABASE_ORIGIN);
}

/** A request to the ClearPass API server: production Railway or the configured one. */
export function isApiUrl(url: URL): boolean {
  return url.hostname === RAILWAY_HOST || sameServer(url, APP_API_ORIGIN);
}

/**
 * Whether the bundle under test has ClearPass 2.0 (ui_v2) on. Derived from
 * the app env (never on in production). E2E_UI_V2=0/1 may state it
 * explicitly; a value that contradicts the env is a configuration error.
 */
export const UI_V2: boolean = (() => {
  const explicit = process.env.E2E_UI_V2;
  if (explicit === undefined || explicit === '') return APP_CONFIG.uiV2;
  const wanted = explicit === '1';
  if (wanted !== APP_CONFIG.uiV2) {
    throw new Error(
      `E2E_UI_V2=${explicit} contradicts the app env (EXPO_PUBLIC_APP_ENV=${APP_CONFIG.appEnv}, ` +
        `ui_v2 ${APP_CONFIG.uiV2 ? 'on' : 'off'}). Run the suite with the env the export was built with.`,
    );
  }
  return wanted;
})();
export const FLAG_OFF = !UI_V2;

// Fails the run, before any test, if the served export was built with a
// different app env than the one this process resolved (./hosts APP_CONFIG).
//
// Why: the harness stubs the backend the env names and derives the session
// storage key from it. Testing a local-config export with a production env
// (or the reverse, or ui_v2 on vs off) would seed the session under the wrong
// key and could silently turn "the new screen is absent" checks into false
// passes. So the export's own inlined config is read and compared.
//
// Only the local export's own loopback origin is fetched (from Node). A remote
// opt-in origin (E2E_REMOTE_BASE_URL) is never fetched here.
import { resolveAppEnv, type RawAppEnvVars } from '../../src/appEnv';
import { APP_CONFIG, isLoopback } from './hosts';

const KEYS = [
  'EXPO_PUBLIC_APP_ENV',
  'EXPO_PUBLIC_SUPABASE_URL',
  'EXPO_PUBLIC_SUPABASE_ANON_KEY',
  'EXPO_PUBLIC_API_URL',
  'EXPO_PUBLIC_UI_V2',
] as const;

// src/appConfig.ts passes the inlined values as one object literal, e.g.
// {EXPO_PUBLIC_APP_ENV:"local",EXPO_PUBLIC_SUPABASE_URL:"http://...",...,EXPO_PUBLIC_UI_V2:void 0}
const VALUE = String.raw`("(?:[^"\\]|\\.)*"|void 0|undefined)`;
const CONFIG_RE = new RegExp(KEYS.map((k) => `${k}:${VALUE}`).join(','));

function literal(v: string): string | undefined {
  return v === 'void 0' || v === 'undefined' ? undefined : (JSON.parse(v) as string);
}

const checked = new Map<string, Promise<void>>();

async function check(origin: string): Promise<void> {
  const html = await (await fetch(`${origin}/`)).text();
  const entries = [...html.matchAll(/src="(\/_expo\/static\/js\/web\/[^"]+\.js)"/g)].map((m) => m[1]);
  if (entries.length === 0) throw new Error(`e2e export check: no Expo web bundle referenced by ${origin}/`);
  let raw: RawAppEnvVars | null = null;
  for (const src of entries) {
    const m = CONFIG_RE.exec(await (await fetch(`${origin}${src}`)).text());
    if (m) {
      raw = Object.fromEntries(KEYS.map((k, i) => [k, literal(m[i + 1])])) as RawAppEnvVars;
      break;
    }
  }
  if (!raw) {
    throw new Error(
      `e2e export check: could not find the inlined app env (src/appConfig.ts) in the bundle served at ${origin}. ` +
        'Update CONFIG_RE in e2e/support/exportCheck.ts if the bundler output changed.',
    );
  }
  const built = resolveAppEnv(raw, { isDev: false });
  const diffs = (['appEnv', 'supabaseUrl', 'apiUrl', 'uiV2'] as const).filter((k) => built[k] !== APP_CONFIG[k]);
  if (diffs.length > 0) {
    throw new Error(
      `e2e export check: the export at ${origin} was built for ` +
        `${built.appEnv} (Supabase ${built.supabaseUrl}, API ${built.apiUrl}, ui_v2 ${built.uiV2 ? 'on' : 'off'}) ` +
        `but this run resolved ${APP_CONFIG.appEnv} (Supabase ${APP_CONFIG.supabaseUrl}, API ${APP_CONFIG.apiUrl}, ` +
        `ui_v2 ${APP_CONFIG.uiV2 ? 'on' : 'off'}). Run the suite with the EXPO_PUBLIC_* values the export was built with ` +
        '(see e2e/README.md).',
    );
  }
}

/** Once per worker and origin. No-op for a non-loopback origin. */
export function assertExportMatchesEnv(baseURL: string | undefined): Promise<void> {
  if (!baseURL) return Promise.resolve();
  const url = new URL(baseURL);
  if (!isLoopback(url.hostname)) return Promise.resolve();
  let p = checked.get(url.origin);
  if (!p) {
    p = check(url.origin);
    checked.set(url.origin, p);
  }
  return p;
}

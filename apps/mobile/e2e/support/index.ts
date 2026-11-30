// Import `test` and `expect` from here in every spec, never from
// '@playwright/test' directly — this `test` installs the network harness.
import { test as base, expect } from '@playwright/test';
import { NetworkHarness, formatUnexpected } from './harness';
import { assertExportMatchesEnv } from './exportCheck';

export { expect };
export type { NetworkHarness, NetworkStub, RecordedRequest } from './harness';
export { json } from './stubs';
export {
  PRODUCTION_HOSTS,
  SUPABASE_HOST,
  RAILWAY_HOST,
  APP_CONFIG,
  APP_SUPABASE_ORIGIN,
  APP_API_ORIGIN,
  SUPABASE_AUTH_STORAGE_KEY,
  UI_V2,
  FLAG_OFF,
  isApiUrl,
  isSupabaseUrl,
} from './hosts';
export { clientNavigate } from './navigation';
export { seedLearner, seedLocalStorage, signInAs, syntheticProgress, STORAGE_KEYS } from './learner';
export { stubBackend, seed, dismissCelebrations, USER, PROGRESS } from './stubBackend';
export type { StubOptions } from './stubBackend';

/** The deployed origin, only when explicitly opted in (see playwright.config.ts). */
const REMOTE_ORIGIN = process.env.E2E_REMOTE_BASE_URL
  ? new URL(process.env.E2E_REMOTE_BASE_URL).origin
  : null;

/** True when pages come from the local export (not the E2E_REMOTE_BASE_URL opt-in). */
export const LOCAL_EXPORT = REMOTE_ORIGIN === null;

export const test = base.extend<{ network: NetworkHarness; localBackend: boolean }>({
  // Opt-in (test.use({ localBackend: true })): the configured Supabase and API
  // origins pass through instead of being stubbed. Refused unless both are
  // loopback (a local stack), so it can never reach a hosted backend. Only for
  // specs that sign in with real LOCAL seed credentials and never seed a
  // synthetic session.
  localBackend: [false, { option: true }],

  network: [
    async ({ context, baseURL, localBackend }, use) => {
      // The served export must be built with the env this run resolved
      // (./hosts): otherwise stubs and the session key would not line up.
      if (!REMOTE_ORIGIN) await assertExportMatchesEnv(baseURL);
      // Only the export's own origin passes through (plus the opted-in remote
      // origin); other loopback ports are stubbed or blocked like any host.
      const origins = [REMOTE_ORIGIN ?? (baseURL ? new URL(baseURL).origin : null)].filter((o): o is string => !!o);
      const harness = new NetworkHarness(origins, { localBackend });
      await harness.install(context);
      await use(harness);
      // Catch requests fired just after the last assertion (e.g. on-mount fetches).
      await harness.settle();
      const unexpected = harness.unexpected;
      if (unexpected.length > 0) {
        throw new Error(
          `e2e network guard: ${unexpected.length} request(s) to un-stubbed external hosts ` +
            `were blocked. Stub them (see e2e/README.md) or remove the call:\n${formatUnexpected(unexpected)}`,
        );
      }
    },
    { auto: true },
  ],

  // APIRequestContext bypasses page routing, so it could reach a real host.
  // Specs must drive the app through the page instead.
  request: async ({}, use) => {
    void use;
    throw new Error('e2e network guard: the `request` fixture is disabled (it bypasses the stub harness).');
  },
});

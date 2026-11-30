import type { Page } from '@playwright/test';
import { MAPPED_ROUTES, V2_TAB_ORDER } from '../src/nav/routeMap';
import { resolveBootstrapDestination } from '../server/lib/bootstrapRouting';
import {
  test,
  expect,
  APP_CONFIG,
  LOCAL_EXPORT,
  UI_V2,
  isApiUrl,
  isSupabaseUrl,
  type NetworkHarness,
} from './support';

/**
 * P2-2 route coverage (ClearPass 2.0). Visits every route in
 * docs/clearpass-2.0/02-navigation-mapping.md (MAPPED_ROUTES) and checks it
 * renders or redirects, never hitting Expo Router's "Unmatched Route" page,
 * and (ui_v2 exports) that the five tabs work.
 *
 * Signed out: runs against any local export with the shared network harness
 * (e2e/support): Supabase and API calls, production or local, are stubbed and
 * never sent; anything else fails the test.
 *
 * Signed in (opt-in): signs in with REAL credentials of a seeded learner on
 * the LOCAL Supabase stack, so it needs an export built with
 * EXPO_PUBLIC_APP_ENV=local and E2E_EMAIL / E2E_PASSWORD set; otherwise it is
 * skipped. Only then does the harness let the local (loopback) Supabase and
 * API through (`localBackend`, refused for any non-loopback backend). No
 * synthetic session is ever seeded in that mode.
 *
 * How to run against each export: e2e/README.md ("ClearPass 2.0 specs").
 */

const EMAIL = process.env.E2E_EMAIL;
const PASSWORD = process.env.E2E_PASSWORD;

test.skip(!LOCAL_EXPORT, 'route coverage needs the local export (not E2E_REMOTE_BASE_URL)');

/** Every request that left the page went to the app's own (stubbed) Supabase / API. */
function expectOnlyAppBackend(network: NetworkHarness) {
  const other = network.requests.filter((r) => !isSupabaseUrl(new URL(r.url)) && !isApiUrl(new URL(r.url)));
  expect(other.map((r) => `${r.method} ${r.url}`)).toEqual([]);
  expect(network.unexpected).toEqual([]);
}

async function signIn(page: Page) {
  await page.goto('/auth/signin');
  await page.getByTestId('email-input').fill(EMAIL!);
  await page.getByTestId('password-input').fill(PASSWORD!);
  await page.getByText('Sign In', { exact: true }).last().click();
  await page.waitForURL((u) => !u.pathname.startsWith('/auth/signin'), { timeout: 20000 });
  await page.waitForTimeout(4000);
  // A fresh device queues the existing celebration modals: dismiss them.
  for (let i = 0; i < 10; i++) {
    const btn = page.getByText('Continue', { exact: true }).first();
    if (!(await btn.isVisible().catch(() => false))) break;
    await btn.click();
    await page.waitForTimeout(800);
  }
}

/** Screens bootstrap keeps that then replace themselves on web, signed out. */
const SELF_REDIRECTS: Record<string, string> = {
  // app/auth/reminders.tsx: web has no notifications, so it goes straight on.
  '/auth/reminders': '/home',
};

test.describe('every mapped route resolves (signed out)', () => {
  for (const r of MAPPED_ROUTES.filter((x) => x.expect === 'public')) {
    test(`${r.path}`, async ({ page, network }) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(r.path);
      await page.waitForTimeout(1500);
      await expect(page.getByText('Unmatched Route')).toHaveCount(0);

      // Where a signed-out first visit actually ends up. "public" in the
      // mapping means "reachable without an account", not "kept on a cold
      // load": app/_layout.tsx bootstrap (server/lib/bootstrapRouting.js)
      // keeps only PUBLIC_ROUTES and /auth/* and sends every other cold load
      // to /onboarding. So /, /landing, /taster, /payment-success,
      // /connect-return and /connect-refresh redirect there (pre-existing
      // product behaviour; /landing and /taster are reached in-app instead,
      // see clientNavigate in e2e/support/navigation.ts).
      const segment = r.path.split('/')[1] ?? '';
      const decision = resolveBootstrapDestination({ hasSession: false, launchedSegment: segment, hasSeenOnboarding: false });
      if (decision.action === 'onboarding') {
        await expect.poll(() => new URL(page.url()).pathname, { timeout: 10000 }).toBe('/onboarding');
      } else {
        // Kept by bootstrap; a few screens then move on by themselves.
        await expect.poll(() => new URL(page.url()).pathname, { timeout: 10000 }).toBe(SELF_REDIRECTS[r.path] ?? r.path);
      }

      // Known, pre-existing: /taster logs a React #418 hydration warning in a
      // static web export with the flag OFF too (taster.tsx is untouched here).
      const known = r.path === '/taster' ? errors.filter((e) => !/Minified React error #418/.test(e)) : errors;
      expect(known).toEqual([]);
      expectOnlyAppBackend(network);
    });
  }
});

test.describe('signed-in routes and the five tabs (real local seed account)', () => {
  test.skip(!EMAIL || !PASSWORD, 'set E2E_EMAIL and E2E_PASSWORD to a seeded local learner');
  test.skip(APP_CONFIG.appEnv !== 'local', 'real sign-in only against an EXPO_PUBLIC_APP_ENV=local export');
  test.use({ localBackend: true });

  test('every mapped route renders or redirects', async ({ page, network }) => {
    test.setTimeout(240_000);
    await signIn(page);
    for (const r of MAPPED_ROUTES) {
      await page.goto(r.path);
      await page.waitForTimeout(1200);
      await expect(page.getByText('Unmatched Route'), r.path).toHaveCount(0);
    }
    expectOnlyAppBackend(network);
  });

  test('tab bar: five tabs, each selectable', async ({ page, network }) => {
    test.skip(!UI_V2, 'the five-tab bar is ui_v2 only (flag-off export)');
    await signIn(page);
    await page.goto('/home');
    const labels = { home: 'Home', learn: 'Learn', tests: 'Tests', progress: 'Progress', profile: 'Profile' } as const;
    for (const key of V2_TAB_ORDER) {
      await page.locator(`[role="tab"][aria-label="${labels[key]}"]`).first().click();
      await expect(page.locator(`[role="tab"][aria-label="${labels[key]}"][aria-selected="true"]`).first()).toBeVisible();
    }
    expectOnlyAppBackend(network);
  });
});

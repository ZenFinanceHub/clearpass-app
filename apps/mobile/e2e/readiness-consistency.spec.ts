import type { Locator, Page } from '@playwright/test';
import { test, expect, APP_CONFIG, LOCAL_EXPORT, UI_V2, isApiUrl, isSupabaseUrl, type NetworkHarness } from './support';

/**
 * UX-R A: readiness numbers agree across Home (flag off: "pass prob" stat +
 * roadmap gauge; ui_v2: Daily Coach "Road to Test Ready" badge + gauge) and
 * Progress (pass probability / readiness estimate card), and learners with
 * practice history never show 0% Practice Accuracy or Topic Coverage on a
 * fresh browser.
 *
 * Signs in with REAL credentials of seeded LOCAL learners, so it needs an
 * EXPO_PUBLIC_APP_ENV=local export and E2E_READINESS_ACCOUNTS, a comma list
 * of `email:kind` (kind = established | pro | new | nodate), plus
 * E2E_PASSWORD. The harness lets only the local (loopback) Supabase and API
 * through (`localBackend`). Run with --workers=1.
 *
 *   E2E_READINESS_ACCOUNTS=ux-a-established@clearpass.local:established,ux-a-pro@clearpass.local:pro,\
 *   ux-a-new@clearpass.local:new,ux-a-nodate@clearpass.local:nodate E2E_PASSWORD=... \
 *   BASE_URL=http://localhost:8151 npx playwright test e2e/readiness-consistency.spec.ts --workers=1
 */

type Kind = 'established' | 'pro' | 'new' | 'nodate';
const ACCOUNTS: { email: string; kind: Kind }[] = (process.env.E2E_READINESS_ACCOUNTS ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
  .map((s) => {
    const i = s.lastIndexOf(':');
    return { email: s.slice(0, i), kind: s.slice(i + 1) as Kind };
  });
const PASSWORD = process.env.E2E_PASSWORD;

test.skip(!LOCAL_EXPORT, 'needs the local export');
test.skip(APP_CONFIG.appEnv !== 'local', 'real sign-in only against an EXPO_PUBLIC_APP_ENV=local export');
test.skip(ACCOUNTS.length === 0 || !PASSWORD, 'set E2E_READINESS_ACCOUNTS and E2E_PASSWORD (seeded local learners)');
test.use({ localBackend: true });

function expectOnlyAppBackend(network: NetworkHarness) {
  const other = network.requests.filter((r) => !isSupabaseUrl(new URL(r.url)) && !isApiUrl(new URL(r.url)));
  expect(other.map((r) => `${r.method} ${r.url}`)).toEqual([]);
  expect(network.unexpected).toEqual([]);
}

async function signIn(page: Page, email: string) {
  await page.goto('/auth/signin');
  await page.getByTestId('email-input').fill(email);
  await page.getByTestId('password-input').fill(PASSWORD!);
  await page.getByText('Sign In', { exact: true }).last().click();
  await page.waitForURL((u) => !u.pathname.startsWith('/auth/signin'), { timeout: 20000 });
  await page.waitForTimeout(4000);
  await dismissModals(page);
}

async function dismissModals(page: Page) {
  for (let i = 0; i < 12; i++) {
    const btn = page.getByText('Continue', { exact: true }).first();
    if (!(await btn.isVisible().catch(() => false))) break;
    await btn.click();
    await page.waitForTimeout(700);
  }
}

/** First visible match's integer percentage, or null if absent. */
async function pct(loc: Locator): Promise<number | null> {
  const el = loc.first();
  if (!(await el.isVisible().catch(() => false))) return null;
  const m = (await el.innerText()).match(/(\d+)\s*%/);
  return m ? Number(m[1]) : null;
}

/** By test id when the build has it, else by the label next to the value (exports built before the ids). */
const valueNextTo = (page: Page, label: string) =>
  page.getByText(label, { exact: true }).locator('xpath=following-sibling::*[1]');
const valueBefore = (page: Page, label: string) =>
  page.getByText(label, { exact: true }).locator('xpath=preceding-sibling::*[1]');
async function byIdOr(page: Page, id: string, fallback: Locator): Promise<number | null> {
  const v = await pct(page.getByTestId(id));
  return v !== null ? v : pct(fallback);
}

export interface ReadinessReading {
  homeHeadline: number | null; // flag off: "pass prob" stat; ui_v2: "N% ready" badge (null at journey start)
  gauge: number | null;
  progressProbability: number | null;
  accuracy: number | null;
  coverage: number | null;
  mocks: number | null;
  streak: number | null;
  progressEmpty: boolean;
}

/** Opt-in evidence: E2E_SHOT_DIR=<dir> saves full-page screenshots (prefix from E2E_SHOT_PREFIX). */
async function shot(page: Page, name: string) {
  const dir = process.env.E2E_SHOT_DIR;
  if (!dir) return;
  await page.screenshot({ path: `${dir}/${process.env.E2E_SHOT_PREFIX ?? ''}${name}.png`, fullPage: true });
}

async function read(page: Page, kind: string): Promise<ReadinessReading> {
  await page.goto('/home');
  await page.waitForTimeout(3500);
  await dismissModals(page);
  await shot(page, `${kind}-home`);
  const homeHeadline = UI_V2
    ? await byIdOr(page, 'roadmap-badge', page.getByText(/^\d+% ready$/))
    : await byIdOr(page, 'home-pass-prob', valueBefore(page, 'pass prob'));
  const gauge = await byIdOr(page, 'roadmap-gauge-value', valueBefore(page, 'ready'));

  await page.goto('/progress');
  await page.waitForTimeout(3500);
  await dismissModals(page);
  await shot(page, `${kind}-progress`);
  const progressEmpty = await page.getByText('Your stats will appear here').isVisible().catch(() => false);
  const progressProbability = await byIdOr(page, 'pp-probability', valueBefore(page, 'probability'));
  return {
    homeHeadline,
    gauge,
    progressProbability,
    accuracy: await byIdOr(page, 'pp-accuracyScore', valueNextTo(page, 'Practice Accuracy')),
    coverage: await byIdOr(page, 'pp-coverageScore', valueNextTo(page, 'Topic Coverage')),
    mocks: await byIdOr(page, 'pp-mockScore', valueNextTo(page, 'Mock Tests')),
    streak: await byIdOr(page, 'pp-consistencyScore', valueNextTo(page, 'Study Streak')),
    progressEmpty,
  };
}

test.describe('readiness numbers agree across Home, Daily Coach and Progress', () => {
  for (const { email, kind } of ACCOUNTS) {
    test(`${kind} (${email})`, async ({ page, network }, testInfo) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width: 390, height: 844 });
      await signIn(page, email);
      const r = await read(page, kind);
      await testInfo.attach('reading', { body: JSON.stringify(r, null, 2), contentType: 'application/json' });
      console.log(`[readiness] ${UI_V2 ? 'v2' : 'v1'} ${kind} ${JSON.stringify(r)}`);

      if (kind === 'new') {
        expect(r.progressEmpty, 'Progress shows the empty state, not 0% scores').toBe(true);
        if (UI_V2) expect(r.homeHeadline, 'journey start: no "% ready" badge').toBeNull();
        expect(r.gauge).toBe(0);
        return;
      }

      // One number everywhere.
      expect(r.homeHeadline, 'Home headline').not.toBeNull();
      expect(r.gauge, 'roadmap gauge = Home headline').toBe(r.homeHeadline);
      expect(r.progressProbability, 'Progress card = Home headline').toBe(r.homeHeadline);

      // History exists, so accuracy and coverage reflect it (never 0% on a fresh browser).
      expect(r.accuracy, 'Practice Accuracy').toBeGreaterThan(0);
      expect(r.coverage, 'Topic Coverage').toBeGreaterThan(0);
      if (kind === 'established' || kind === 'pro') {
        expect(r.accuracy!).toBeGreaterThanOrEqual(50);
        expect(r.coverage!).toBeGreaterThanOrEqual(50);
        expect(r.streak).toBe(100);
      }
      if (UI_V2) {
        // The readiness estimate is never presented as a promise.
        await expect(page.getByTestId('pp-disclaimer')).toBeVisible();
        await expect(page.getByText(/you will pass|ready to pass your theory test/i)).toHaveCount(0);
      }
      expectOnlyAppBackend(network);
    });
  }
});

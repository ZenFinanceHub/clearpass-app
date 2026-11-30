import type { Page } from '@playwright/test';
import { test, expect, APP_CONFIG, LOCAL_EXPORT } from './support';

/**
 * UX-R item 2: achievements and celebrations, against REAL local accounts.
 *
 * Signs in with real credentials of fresh synthetic accounts on the LOCAL
 * Supabase stack (never a hosted backend: `localBackend` refuses anything that
 * isn't loopback), so it needs an EXPO_PUBLIC_APP_ENV=local export and:
 *   E2E_PASSWORD             password of the accounts below
 *   E2E_FRESH_EMAIL          brand-new learner, nothing answered yet
 *   E2E_HISTORY_EMAIL        learner with lots of history but achievements []
 *                            and no celebration record (the local seed's shape)
 *   E2E_MULTI_EMAIL          learner one session away from several thresholds
 *                            (6-day streak studied yesterday, 95 answered)
 * Each account is single-use (the test changes its progress), so run ONE
 * project per set of accounts (--project=...). Flag-on and flag-off exports.
 * --workers=1.
 */

const PASSWORD = process.env.E2E_PASSWORD;
const FRESH = process.env.E2E_FRESH_EMAIL;
const HISTORY = process.env.E2E_HISTORY_EMAIL;
const MULTI = process.env.E2E_MULTI_EMAIL;

test.skip(!LOCAL_EXPORT, 'needs the local export');
test.skip(APP_CONFIG.appEnv !== 'local', 'real sign-in only against an EXPO_PUBLIC_APP_ENV=local export');
test.use({ localBackend: true });

const CONTINUE = (page: Page) => page.getByText('Continue', { exact: true });

async function signIn(page: Page, email: string) {
  await page.goto('/auth/signin');
  await page.getByTestId('email-input').fill(email);
  await page.getByTestId('password-input').fill(PASSWORD!);
  await page.getByText('Sign In', { exact: true }).last().click();
  await page.waitForURL((u) => !u.pathname.startsWith('/auth/signin'), { timeout: 20000 });
}

/**
 * Wait for any celebration to appear, then dismiss every one that shows,
 * counting them. Modals auto-dismiss after 6 s, so this clicks promptly.
 */
async function countCelebrations(page: Page, settleMs = 4000): Promise<number> {
  await page.waitForTimeout(settleMs);
  let n = 0;
  for (let i = 0; i < 12; i++) {
    const btn = CONTINUE(page).first();
    if (!(await btn.isVisible().catch(() => false))) break;
    n += 1;
    await btn.click();
    await page.waitForTimeout(1200);
  }
  return n;
}

/** In-app (client-side) navigation, so tabs that are already mounted stay mounted. */
async function inAppGo(page: Page, path: string) {
  await page.evaluate((to) => {
    history.pushState({}, '', to);
    dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }, path);
  await page.waitForURL((u) => u.pathname === path);
  await page.waitForTimeout(1500);
}

async function answerSession(page: Page) {
  await page.getByText('Start Practice', { exact: true }).first().click();
  for (let i = 0; i < 12; i++) {
    await page.getByText('A', { exact: true }).first().click();
    const next = page.getByText(/^(Next Question ->|See Results)$/).first();
    await expect(next).toBeVisible();
    const done = (await next.textContent())?.includes('See Results');
    await next.click();
    if (done) return;
  }
  throw new Error('practice session did not finish');
}

/** Wait for a celebration to open (they auto-dismiss after 6 s). */
async function celebrationOpen(page: Page): Promise<boolean> {
  return CONTINUE(page).first().waitFor({ state: 'visible', timeout: 8000 }).then(() => true, () => false);
}

/** "N / 10 unlocked" on the Progress screen. */
async function unlockedCount(page: Page): Promise<number> {
  const label = page.getByText(/^\d+ \/ \d+ unlocked$/).first();
  await expect(label).toBeVisible({ timeout: 15000 });
  return Number((await label.textContent())!.split(' ')[0]);
}

const shot = (name: string) => `${process.env.E2E_SHOT_DIR ?? 'test-results'}/${name}.png`;

test('fresh account: one celebration for a practice session that unlocks several things; persists; never re-celebrated', async ({ page }) => {
  test.skip(!PASSWORD || !FRESH, 'set E2E_PASSWORD and E2E_FRESH_EMAIL');
  test.setTimeout(240_000);
  await signIn(page, FRESH!);
  expect.soft(await countCelebrations(page)).toBe(0); // nothing earned yet

  // Mount the Progress tab while it is still empty.
  await inAppGo(page, '/progress');
  await expect.soft(page.getByText('Your stats will appear here')).toBeVisible();

  await inAppGo(page, '/practice');
  await answerSession(page);
  // 10 questions is also the free daily allowance: the celebration must still
  // show (it used to be swallowed by the daily-limit screen, then replayed).
  expect.soft(await celebrationOpen(page)).toBe(true);
  await page.screenshot({ path: shot('fresh-practice-celebration'), fullPage: false });
  // First session done + Road to Test Ready milestone + "First Steps": ONE modal.
  expect.soft(await page.getByTestId('celebration-also-item').count()).toBeGreaterThanOrEqual(2);
  expect.soft(await page.getByTestId('celebration-also').textContent().catch(() => '')).toContain('First Steps');
  expect.soft(await countCelebrations(page, 0)).toBe(1);

  // The already-mounted Progress tab shows what was just earned.
  await inAppGo(page, '/progress');
  const unlocked = await unlockedCount(page);
  expect.soft(unlocked).toBeGreaterThanOrEqual(1);
  await page.screenshot({ path: shot('fresh-progress-after-practice'), fullPage: false });

  // Reload: still unlocked, and Home does not celebrate again.
  await page.goto('/home');
  expect.soft(await countCelebrations(page)).toBe(0);
  await inAppGo(page, '/progress');
  expect.soft(await unlockedCount(page)).toBe(unlocked);

  // A new device / after sign-out (all local storage gone): the server
  // copy keeps both the achievements and the "already celebrated" record.
  await page.evaluate(() => localStorage.clear());
  await signIn(page, FRESH!);
  expect.soft(await countCelebrations(page)).toBe(0);
  await inAppGo(page, '/progress');
  expect.soft(await unlockedCount(page)).toBe(unlocked);
});

test('seeded-history account: no burst of old celebrations, and the badges its stats earned show unlocked', async ({ page }) => {
  test.skip(!PASSWORD || !HISTORY, 'set E2E_PASSWORD and E2E_HISTORY_EMAIL');
  test.setTimeout(180_000);
  await signIn(page, HISTORY!);
  await page.screenshot({ path: shot('history-home-after-sign-in'), fullPage: false });
  expect.soft(await countCelebrations(page)).toBe(0);
  await inAppGo(page, '/progress');
  // 410 answered, 9-day streak: First Steps, Hat Trick, Week Warrior, Century.
  expect.soft(await unlockedCount(page)).toBeGreaterThanOrEqual(4);
  await page.screenshot({ path: shot('history-progress'), fullPage: false });
  await page.reload();
  await page.goto('/home');
  expect.soft(await countCelebrations(page)).toBe(0);
});

test('several simultaneous unlocks: exactly one modal listing them (Reduced Motion: no confetti)', async ({ page }) => {
  test.skip(!PASSWORD || !MULTI, 'set E2E_PASSWORD and E2E_MULTI_EMAIL');
  test.setTimeout(180_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signIn(page, MULTI!);
  await countCelebrations(page); // not asserted: earlier progress is the baseline
  await inAppGo(page, '/practice');
  await answerSession(page);
  expect.soft(await celebrationOpen(page)).toBe(true);
  await page.screenshot({ path: shot('multi-practice-celebration-reduced-motion'), fullPage: false });
  expect.soft(await page.getByTestId('celebration-modal').count()).toBe(1);
  expect.soft(await page.getByTestId('celebration-also-item').count()).toBeGreaterThanOrEqual(3);
  expect.soft(await page.getByTestId('celebration-confetti').count()).toBe(0);
  expect.soft(await countCelebrations(page, 0)).toBe(1);
});

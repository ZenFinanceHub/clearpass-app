import type { Page } from '@playwright/test';
import { test, expect, FLAG_OFF, LOCAL_EXPORT, seed, stubBackend, dismissCelebrations } from './support';

/**
 * ClearPass 2.0 (ui_v2) M1: in-app Reduce Motion toggle and Topic revision.
 *
 * STUBBED BACKEND, synthetic data only (e2e/support): every Supabase and API
 * request, production or local, is answered in the browser and never sent;
 * anything else is aborted. A fake, synthetic session and synthetic local
 * progress are written to localStorage before the app loads.
 *
 * Against a flag-off export (EXPO_PUBLIC_UI_V2 unset, or any production-config
 * export) it checks instead that neither feature appears (the flag-off screens
 * are unchanged). How to run against each export: e2e/README.md
 * ("ClearPass 2.0 specs").
 */

test.skip(!LOCAL_EXPORT, 'signs in a synthetic learner: local export only (not E2E_REMOTE_BASE_URL)');

/** The switch in the Reduce Motion row (the innermost element holding both). */
function reduceMotionSwitch(page: Page) {
  return page.locator('div')
    .filter({ has: page.getByText('Reduce Motion', { exact: true }) })
    .filter({ has: page.getByRole('switch') })
    .last()
    .getByRole('switch');
}

test.describe('ui_v2 on', () => {
  test.skip(FLAG_OFF, 'flag-off build');

  test('Learn: Topic revision opens a picker; a topic starts the existing topic practice', async ({ page, network }) => {
    stubBackend(network);
    await seed(page, network);
    await page.goto('/learn');
    await dismissCelebrations(page);
    const entry = page.getByTestId('hub-topic-revision');
    await expect(entry).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId('topic-picker')).toHaveCount(0);
    await entry.click();
    const picker = page.getByTestId('topic-picker');
    await expect(picker).toBeVisible();
    await expect(picker.getByTestId('topic-pick-MotorwayRules')).toContainText('Weakest');
    await expect(picker.getByTestId('topic-pick-MotorwayRules')).toContainText('41%');
    await expect(picker.getByTestId('topic-pick-HazardAwareness')).toContainText('Not started');
    await picker.getByTestId('topic-pick-HazardAwareness').click();
    await expect(page).toHaveURL(/\/practice/);
    // The existing topic launcher started a session (it leaves the start screen).
    await expect(page.getByText(/Question 1 of|1\s*\/\s*\d+/).first()).toBeVisible({ timeout: 15000 });
  });

  test('Home: weak-topic coach card links to the topic picker', async ({ page, network }) => {
    stubBackend(network);
    await seed(page, network);
    await page.goto('/home');
    await dismissCelebrations(page);
    const link = page.getByTestId('coach-choose-topic');
    await expect(link).toBeVisible({ timeout: 20000 });
    // Home queues the existing celebration modals for this synthetic progress.
    await page.waitForTimeout(2500);
    await dismissCelebrations(page);
    await link.click();
    await expect(page).toHaveURL(/\/learn/);
    await expect(page.getByTestId('topic-picker')).toBeVisible();
  });

  const storedRm = (page: Page) =>
    page.evaluate(() => JSON.parse(localStorage.getItem('accessibility_settings') ?? '{}').reduceMotion);

  test('Profile: Reduce Motion is off by default, can be turned on, and is saved locally', async ({ page, network }) => {
    stubBackend(network);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await seed(page, network);
    await page.goto('/settings');
    await dismissCelebrations(page);
    await expect(page.getByText('Reduce Motion', { exact: true })).toBeVisible({ timeout: 20000 });
    const sw = reduceMotionSwitch(page);
    // OS off + nothing stored: off, and the learner can change it.
    await expect(sw).not.toBeChecked();
    await expect(sw).toBeEnabled();
    expect(await storedRm(page)).toBeUndefined();
    await sw.click();
    await expect(sw).toBeChecked();
    expect(await storedRm(page)).toBe(true);
    // Persisted: survives a reload.
    await page.reload();
    await expect(page.getByText('Reduce Motion', { exact: true })).toBeVisible({ timeout: 20000 });
    await expect(reduceMotionSwitch(page)).toBeChecked();
  });

  test('Profile: with the OS setting on, Reduce Motion is on and locked, even if turned off in the app', async ({ page, network }) => {
    stubBackend(network);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    // The learner had turned it off in ClearPass: the OS setting still wins.
    await seed(page, network, { extra: { accessibility_settings: JSON.stringify({ reduceMotion: false }) } });
    await page.goto('/settings');
    await dismissCelebrations(page);
    await expect(page.getByText('Reduce Motion', { exact: true })).toBeVisible({ timeout: 20000 });
    const sw = reduceMotionSwitch(page);
    await expect(sw).toBeChecked();
    await expect(sw).toBeDisabled();
    await expect(page.getByText("On because your device's Reduce Motion setting is on", { exact: true })).toBeVisible();
    await sw.click({ force: true });
    await expect(sw).toBeChecked();
    expect(await storedRm(page)).toBe(false);
  });
});

test.describe('ui_v2 off (unchanged)', () => {
  test.skip(!FLAG_OFF, 'set E2E_UI_V2=0 against a flag-off export');

  test('no Reduce Motion row in Settings, no Topic revision in the Study hub', async ({ page, network }) => {
    stubBackend(network);
    await seed(page, network);
    await page.goto('/settings');
    await dismissCelebrations(page);
    await expect(page.getByText('Cream Background', { exact: true })).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('Reduce Motion', { exact: true })).toHaveCount(0);
    await page.goto('/learn');
    await page.waitForTimeout(2500);
    await expect(page.getByTestId('learn-hub')).toHaveCount(0);
    await expect(page.getByText('Topic revision', { exact: true })).toHaveCount(0);
  });
});

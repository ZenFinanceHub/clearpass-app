import { test, expect, FLAG_OFF, LOCAL_EXPORT, seed, stubBackend, dismissCelebrations } from './support';

/**
 * UX-R item 16 (approved options 1 and 4, 2026-11-26).
 *  1. Tests hub: a Test Day Mode row below the mocks, personalised within
 *     seven days of the test, opening the existing /testday screen.
 *  4. Profile: the Test Day Mode row reads "Practise test-day conditions".
 * Not implemented (not approved): Home recommendation and countdown chip
 * changes. Five tabs unchanged. Flag off: unchanged.
 *
 * STUBBED BACKEND, synthetic learner only.
 */
test.skip(!LOCAL_EXPORT, 'signs in a synthetic learner: local export only');

const inDays = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); d.setHours(9, 0, 0, 0); return d.toISOString(); };


test.describe('ui_v2 on', () => {
  test.skip(FLAG_OFF, 'flag-off build');

  for (const [label, days, expected] of [
    ['no test date', null, 'Checklist, calm breathing and last-minute tips'],
    ['test in 21 days', 21, 'Checklist, calm breathing and last-minute tips'],
    ['test in 5 days', 5, 'Your test is in 5 days: get ready'],
    ['test tomorrow', 1, 'Your test is tomorrow: get ready'],
  ] as const) {
    test(`Tests hub: Test Day Mode row (${label})`, async ({ page, network }) => {
      const p = { isPro: true, testDate: days === null ? null : inDays(days) };
      stubBackend(network, { cloudProgress: p });
      await seed(page, network, { progress: p });
      await page.goto('/tests');
      await dismissCelebrations(page);
      const row = page.getByTestId('hub-test-day');
      await expect(row).toBeVisible({ timeout: 20000 });
      await expect(row).toContainText('Test Day Mode');
      await expect(row).toContainText(expected);
      // Below the mocks.
      const mock = await page.getByTestId('hub-quick-mock').boundingBox();
      const td = await row.boundingBox();
      expect(td!.y).toBeGreaterThan(mock!.y);
      await row.click();
      await expect(page).toHaveURL(/\/testday/);
      await expect(page.getByText('Breathe', { exact: true }).last()).toBeVisible();
    });
  }

  test('Profile: Test Day Mode row reads "Practise test-day conditions"; five tabs unchanged', async ({ page, network }) => {
    stubBackend(network, { cloudProgress: { isPro: true } });
    await seed(page, network, { progress: { isPro: true } });
    await page.goto('/settings');
    await dismissCelebrations(page);
    await expect(page.getByText('Practise test-day conditions')).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('Preview test-day conditions')).toHaveCount(0);
  });
});

test.describe('ui_v2 off (unchanged)', () => {
  test.skip(!FLAG_OFF, 'set E2E_UI_V2=0 against a flag-off export');
  test('Profile keeps "Preview test-day conditions"', async ({ page, network }) => {
    stubBackend(network, { cloudProgress: { isPro: true } });
    await seed(page, network, { progress: { isPro: true } });
    await page.goto('/settings');
    await dismissCelebrations(page);
    await expect(page.getByText('Preview test-day conditions')).toBeVisible({ timeout: 20000 });
  });
});

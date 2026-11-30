import type { Page } from '@playwright/test';
import { test, expect, FLAG_OFF, LOCAL_EXPORT, UI_V2, seed, stubBackend, dismissCelebrations } from './support';

/**
 * UX-R workstream E: Practice hub restyle (item 11) and a discoverable Next
 * Question button (item 12).
 *
 * STUBBED BACKEND, synthetic learner only (e2e/support). Runs against a ui_v2
 * export and a flag-off export: the new hub and the pinned Next button are
 * ui_v2 only; with the flag off the hub keeps its layout (real icons instead
 * of [!] [>] [x]) and every mode still opens.
 */

test.skip(!LOCAL_EXPORT, 'signs in a synthetic learner: local export only');

async function openHub(page: Page) {
  await page.goto('/practice');
  await dismissCelebrations(page);
  await expect(page.getByTestId('practice-start')).toBeVisible({ timeout: 20000 });
}

test.describe(`item 11: Practice hub (ui_v2 ${UI_V2 ? 'on' : 'off'})`, () => {
  test('all four modes are offered, with real icons and no placeholder glyphs', async ({ page, network }) => {
    stubBackend(network);
    await seed(page, network);
    await openHub(page);
    if (UI_V2) {
      await expect(page.getByTestId('practice-hub-v2')).toBeVisible();
      await expect(page.getByText('More ways to practise', { exact: true })).toBeVisible();
    } else {
      await expect(page.getByText('Practice Mode', { exact: true })).toBeVisible();
    }
    for (const id of ['practice-mode-weak-spots', 'practice-mode-speed-round', 'practice-mode-battle']) {
      await expect(page.getByTestId(id)).toBeVisible();
    }
    const text = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
    expect(text.match(/\[(?:\s|\s?[A-Za-z!?*~+>=<.-]{1,6}\s?)\]/g) ?? []).toEqual([]);
  });

  test('Weak Spots stays locked under 5 missed questions, with a reason', async ({ page, network }) => {
    stubBackend(network);
    await seed(page, network);
    await openHub(page);
    const weak = page.getByTestId('practice-mode-weak-spots');
    await expect(weak).toContainText(/weak spots (appear|after a few sessions)/i);
    await weak.click({ force: true });
    await page.waitForTimeout(800);
    await expect(page.getByTestId('practice-start')).toBeVisible();
  });

  test('Start Practice, Speed Round and Battle Mode each open their mode', async ({ page, network }) => {
    stubBackend(network);
    await seed(page, network);
    await openHub(page);
    await page.getByTestId('practice-start').click();
    await expect(page.getByText(/Question 1 of/).first()).toBeVisible({ timeout: 20000 });

    await openHub(page);
    await page.getByTestId('practice-mode-speed-round').click();
    await expect(page.getByText('Q 1 / 10', { exact: true })).toBeVisible({ timeout: 20000 });

    await openHub(page);
    await page.getByTestId('practice-mode-battle').click();
    await expect(page.getByText(/^Q 1 \/ \d+$/).first()).toBeVisible({ timeout: 20000 });
  });
});

test.describe('item 12: Next Question is visible without scrolling (ui_v2)', () => {
  test.skip(FLAG_OFF, 'ui_v2: the flag-off layout is unchanged');

  for (const vp of [
    { width: 375, height: 667 },
    { width: 390, height: 844 },
    { width: 412, height: 915 },
    { width: 1440, height: 900 },
  ]) {
    test(`${vp.width}x${vp.height}: after answering, Next sits fully inside the viewport`, async ({ page, network }) => {
      await page.setViewportSize(vp);
      stubBackend(network);
      await seed(page, network);
      await openHub(page);
      await page.getByTestId('practice-start').click();
      await expect(page.getByText(/Question 1 of/).first()).toBeVisible({ timeout: 20000 });
      await page.getByText('A', { exact: true }).first().click();
      const next = page.getByTestId('practice-next');
      await expect(next).toBeVisible();
      await expect(page.getByTestId('practice-next-footer')).toBeVisible();
      const box = await next.boundingBox();
      expect(box, 'Next has a box').not.toBeNull();
      expect(box!.y, 'Next top inside the viewport').toBeGreaterThanOrEqual(0);
      expect(box!.y + box!.height, 'Next bottom inside the viewport (no scrolling)').toBeLessThanOrEqual(vp.height);
      expect(box!.height, '44px minimum target').toBeGreaterThanOrEqual(44);
      // It is the real control: it advances.
      const label = (await next.innerText()).trim();
      await next.click();
      if (/Next Question/.test(label)) await expect(page.getByText(/Question 2 of/).first()).toBeVisible();
    });
  }
});

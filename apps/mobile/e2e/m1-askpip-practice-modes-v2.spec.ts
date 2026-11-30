import type { Page } from '@playwright/test';
import { test, expect, FLAG_OFF, LOCAL_EXPORT, seed, stubBackend, dismissCelebrations, type NetworkHarness } from './support';

/**
 * ClearPass 2.0 (ui_v2): "Ask Pip about this" on the Speed Round, Weak Spots
 * and Battle Mode results screens (incorrect answers only). Sibling of
 * m1-subscription-askpip-mocks-v2.spec.ts, which covers practice results and
 * mock review.
 *
 * STUBBED BACKEND, synthetic data only (e2e/support): every Supabase
 * and API request, production or local, is answered in the browser and
 * never sent; anything else is aborted. The tutor's
 * existing /api/explain call is answered with a canned synthetic reply.
 *
 * Against a ui_v2 export it checks the new screens; against a flag-off
 * export (EXPO_PUBLIC_UI_V2 unset, or any production-config export) it checks
 * the results screens are unchanged instead.
 * How to run against each export: e2e/README.md ("ClearPass 2.0 specs").
 */

test.skip(!LOCAL_EXPORT, 'signs in a synthetic learner: local export only (not E2E_REMOTE_BASE_URL)');

/** Real question ids whose correct answer is NOT option A, so tapping A is always wrong. */
const WEAK_IDS = ['AB2001', 'AB2003', 'AB2005', 'AB2007', 'AB2008'];
const WEAK_SEED = { '@clearpass/wrong_counts': JSON.stringify(Object.fromEntries(WEAK_IDS.map((id) => [id, 2]))) };

const OPENING = /^Can you explain this question: .+ - The correct answer is .+\. I answered .+\.$/;

async function openPractice(page: Page, network: NetworkHarness, extra: Record<string, string> = {}) {
  await seed(page, network, { progress: { isPro: true }, extra });
  await page.goto('/practice');
  await dismissCelebrations(page);
  // The hub's Start Practice control (title is "Practice" with ui_v2, "Practice Mode" flag off; UX-R 11).
  await expect(page.getByTestId('practice-start')).toBeVisible({ timeout: 20000 });
}

/** Results screens queue the existing celebration modals a moment after they appear. */
async function settleCelebrations(page: Page) {
  await page.waitForTimeout(2500);
  await dismissCelebrations(page);
}

const tapA = (page: Page) => page.getByText('A', { exact: true }).first().click();

/** Plays a Speed Round tapping A each time; returns how many were wrong (from the "N / 10" score). */
async function playSpeedRound(page: Page): Promise<number> {
  await page.getByTestId('practice-mode-speed-round').click();
  for (let i = 1; i <= 10; i++) {
    await expect(page.getByText(`Q ${i} / 10`, { exact: true })).toBeVisible({ timeout: 10000 });
    await tapA(page);
  }
  await expect(page.getByText('Question Breakdown')).toBeVisible({ timeout: 15000 });
  await settleCelebrations(page);
  const score = (await page.getByText(/^\d+ \/ \d+$/).first().textContent()) ?? '';
  const [right, total] = score.split(' / ').map(Number);
  return total - right;
}

/** Plays Battle Mode tapping A each time; returns how many were wrong (the score only rises on a correct answer). */
async function playBattle(page: Page): Promise<number> {
  await page.getByTestId('practice-mode-battle').click();
  const counter = page.getByText(/^Q \d+ \/ \d+$/).first();
  await expect(counter).toBeVisible({ timeout: 20000 });
  const total = Number(((await counter.textContent()) ?? '').split(' / ')[1]);
  expect(total).toBeGreaterThan(0);
  const scoreEl = page.getByText('SCORE', { exact: true }).locator('xpath=preceding-sibling::*[1]');
  let wrong = 0;
  for (let i = 1; i <= total; i++) {
    await expect(page.getByText(`Q ${i} / ${total}`, { exact: true })).toBeVisible({ timeout: 10000 });
    const before = Number(await scoreEl.textContent());
    await tapA(page);
    await expect(page.getByText('Next question in 1s...')).toBeVisible();
    if (Number(await scoreEl.textContent()) === before) wrong++;
  }
  await expect(page.getByText('Max Combo', { exact: true })).toBeVisible({ timeout: 15000 });
  await settleCelebrations(page);
  return wrong;
}

/** Drills Weak Spots: taps A (always wrong for WEAK_IDS) on `n` questions, then Finish. */
async function playWeakSpots(page: Page, n: number) {
  const weak = page.getByTestId('practice-mode-weak-spots');
  // The count is still shown: "(N)" flag off, "N to clear" with ui_v2 (UX-R 11).
  await expect(weak).toContainText(new RegExp(`\\(${WEAK_IDS.length}\\)|${WEAK_IDS.length} to clear`));
  await weak.click();
  const wrongNote = page.getByText('Incorrect - keep going!');
  for (let i = 0; i < n; i++) {
    await expect(page.getByText('WEAK SPOTS', { exact: true })).toBeVisible({ timeout: 10000 });
    await expect(wrongNote).toHaveCount(0);
    await tapA(page);
    await expect(wrongNote).toBeVisible();
  }
  await expect(wrongNote).toHaveCount(0, { timeout: 5000 });
  await page.getByText('Finish', { exact: true }).click();
  await expect(page.getByText('WEAK SPOTS DRILL', { exact: true })).toBeVisible({ timeout: 15000 });
  await settleCelebrations(page);
}

async function expectTutorOpened(page: Page, explain: unknown[]) {
  await expect(page).toHaveURL(/\/tutor/);
  await expect(page.getByText('Synthetic Pip reply.').first()).toBeVisible({ timeout: 15000 });
  const body = explain[0] as { messages?: Array<{ role: string; content: string }> };
  return body?.messages?.[0]?.content ?? '';
}

test.describe('ui_v2 on', () => {
  test.skip(FLAG_OFF, 'flag-off build');

  test('Speed Round results: "Ask Pip about this" on each incorrect question opens the tutor prefilled', async ({ page, network }) => {
    test.setTimeout(120_000);
    const explain: unknown[] = [];
    stubBackend(network, { cloudProgress: { isPro: true }, explainRequests: explain });
    await openPractice(page, network);
    const wrong = await playSpeedRound(page);
    expect(wrong).toBeGreaterThan(0);
    const buttons = page.locator('[data-testid^="ask-pip-about-"]');
    await expect(buttons).toHaveCount(wrong);
    await expect(buttons.first()).toContainText('Ask Pip about this');
    await buttons.first().click();
    expect(await expectTutorOpened(page, explain)).toMatch(OPENING);
  });

  test('Weak Spots results: lists each question missed in the drill, once, and Ask Pip opens the tutor', async ({ page, network }) => {
    test.setTimeout(120_000);
    const explain: unknown[] = [];
    stubBackend(network, { cloudProgress: { isPro: true }, explainRequests: explain });
    await openPractice(page, network, WEAK_SEED);
    await playWeakSpots(page, 3);
    await expect(page.getByTestId('ask-pip-review')).toContainText('Questions to review');
    const buttons = page.locator('[data-testid^="ask-pip-about-"]');
    await expect(buttons).toHaveCount(3);
    const ids = await buttons.evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.replace('ask-pip-about-', '')));
    expect(new Set(ids).size).toBe(3);
    for (const id of ids) expect(WEAK_IDS).toContain(id);
    await buttons.first().click();
    const opening = await expectTutorOpened(page, explain);
    expect(opening).toMatch(OPENING);
    expect(opening).not.toMatch(/I answered No answer selected\.$/);
  });

  test('Battle Mode results: "Ask Pip about this" for each incorrect answer opens the tutor prefilled', async ({ page, network }) => {
    test.setTimeout(150_000);
    const explain: unknown[] = [];
    stubBackend(network, { cloudProgress: { isPro: true }, explainRequests: explain });
    await openPractice(page, network);
    const wrong = await playBattle(page);
    expect(wrong).toBeGreaterThan(0);
    await expect(page.getByTestId('ask-pip-review')).toContainText('Questions to review');
    const buttons = page.locator('[data-testid^="ask-pip-about-"]');
    await expect(buttons).toHaveCount(wrong);
    await buttons.last().click();
    expect(await expectTutorOpened(page, explain)).toMatch(OPENING);
  });
});

test.describe('ui_v2 off (unchanged)', () => {
  test.skip(!FLAG_OFF, 'set E2E_UI_V2=0 against a flag-off export');

  async function expectNoAskPip(page: Page) {
    await expect(page.locator('[data-testid^="ask-pip-about-"]')).toHaveCount(0);
    await expect(page.getByTestId('ask-pip-review')).toHaveCount(0);
    await expect(page.getByText('Questions to review')).toHaveCount(0);
    await expect(page.getByText('Ask Pip about this')).toHaveCount(0);
  }

  test('Speed Round results: no "Ask Pip about this"', async ({ page, network }) => {
    test.setTimeout(120_000);
    stubBackend(network, { cloudProgress: { isPro: true } });
    await openPractice(page, network);
    expect(await playSpeedRound(page)).toBeGreaterThan(0);
    await expect(page.getByText('Play Again', { exact: true })).toBeVisible();
    await expectNoAskPip(page);
  });

  test('Weak Spots results: no review list', async ({ page, network }) => {
    test.setTimeout(120_000);
    stubBackend(network, { cloudProgress: { isPro: true } });
    await openPractice(page, network, WEAK_SEED);
    await playWeakSpots(page, 3);
    await expect(page.getByText('Drill Again', { exact: true })).toBeVisible();
    await expectNoAskPip(page);
  });

  test('Battle Mode results: no review list', async ({ page, network }) => {
    test.setTimeout(150_000);
    stubBackend(network, { cloudProgress: { isPro: true } });
    await openPractice(page, network);
    expect(await playBattle(page)).toBeGreaterThan(0);
    await expect(page.getByText('Play Again', { exact: true })).toBeVisible();
    await expectNoAskPip(page);
  });
});

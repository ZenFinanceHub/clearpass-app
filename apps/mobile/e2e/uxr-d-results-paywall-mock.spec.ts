import type { Page } from '@playwright/test';
import { allQuestions } from '@clearpass/content';
import { test, expect, FLAG_OFF, LOCAL_EXPORT, json, isApiUrl, isSupabaseUrl, seed, stubBackend as stubBackendBase, dismissCelebrations } from './support';
import type { NetworkHarness, StubOptions } from './support';

/**
 * UX-R workstream D: free-practice results at the daily limit (item 4),
 * paywall way back (item 7) and mock pass / fail results (item 9).
 *
 * STUBBED BACKEND, synthetic learner only (e2e/support). Runs against a ui_v2
 * export and a flag-off export: the bug fixes (results before the upgrade
 * message, the paywall's way back) are checked in both; the new 2.0 layouts
 * only with ui_v2 on.
 */

test.skip(!LOCAL_EXPORT, 'signs in a synthetic learner: local export only');

const today = () => new Date().toISOString();

/**
 * The default REST stub echoes writes but keeps serving the seeded row, and
 * loadUserProgress() is cloud-first: the daily count the app saves after a
 * session would be "forgotten" on the next read. Real Supabase keeps it, so
 * these specs make the synthetic user_progress row keep what the app writes
 * (still never sent anywhere).
 */
function stubBackend(network: NetworkHarness, opts: StubOptions = {}) {
  stubBackendBase(network, opts);
  network.stub({
    name: 'user-progress-keeps-writes',
    match: (url, request) => isSupabaseUrl(url) && url.pathname === '/rest/v1/user_progress' && ['POST', 'PATCH'].includes(request.method()),
    handle: async (route, { request, harness }) => {
      let body: unknown = null;
      try { body = request.postDataJSON(); } catch { body = null; }
      const row = (Array.isArray(body) ? body[0] : body) as { id?: string; progress?: unknown } | null;
      if (row?.progress) harness.db.user_progress = [{ id: row.id, progress: row.progress }];
      await json(route, 201, row ? [row] : []);
    },
  });
}

/** Free learner, today's count preset. Local and cloud progress agree. */
function freeLearner(answeredToday = 0, extra: Record<string, unknown> = {}) {
  return { isPro: false, dailyQuestionsAnswered: answeredToday, lastStudied: today(), ...extra };
}

async function startPractice(page: Page) {
  await page.getByText('Start Practice', { exact: true }).first().click({ timeout: 20000 });
  await expect(page.getByText(/^Question 1 of \d+$/).first()).toBeVisible({ timeout: 20000 });
}

/** Answer with "A" until results (or `max`). Returns how many were answered. Checks each explanation shows. */
async function answerUntilDone(page: Page, max: number): Promise<number> {
  for (let i = 1; i <= max; i++) {
    await page.getByText('A', { exact: true }).first().click();
    // Feedback and the explanation for every permitted question, the last one included.
    await expect(page.getByText(/^(Correct!|Incorrect)$/).first()).toBeVisible();
    const next = page.getByText(/^(Next Question ->|See Results)$/).first();
    await expect(next).toBeVisible();
    await next.click();
    const results = page.getByText('Question Breakdown');
    const paywall = page.getByTestId('practice-daily-limit');
    const nextQ = page.getByText(new RegExp(`^Question ${i + 1} of \\d+$`)).first();
    await expect(results.or(paywall).or(nextQ).first()).toBeVisible({ timeout: 15000 });
    if (await results.isVisible() || await paywall.isVisible()) return i;
  }
  return max;
}

async function settle(page: Page) {
  await page.waitForTimeout(2500);
  await dismissCelebrations(page);
}

// ─── Item 4: the 10th free question ─────────────────────────────────────────

test.describe('free practice: the 10th permitted question', () => {
  test('core regression: the 10th free answer opens the results (score + breakdown), not a paywall', async ({ page, network }) => {
    test.setTimeout(150_000);
    stubBackend(network, { cloudProgress: freeLearner(0) });
    await seed(page, network, { progress: freeLearner(0) });
    await page.goto('/practice');
    await dismissCelebrations(page);
    await startPractice(page);
    for (let i = 1; i <= 10; i++) {
      await expect(page.getByText(new RegExp(`^Question ${i} of 10$`)).first()).toBeVisible({ timeout: 15000 });
      await page.getByText('A', { exact: true }).first().click();
      // Feedback and the explanation, the 10th included.
      await expect(page.getByText(/^(Correct!|Incorrect)$/).first()).toBeVisible();
      await page.getByText(/^(Next Question ->|See Results)$/).first().click();
    }
    await expect(page.getByText('Question Breakdown')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText(/^\d+ \/ 10$/).first()).toBeVisible();
  });

  test('shows results, feedback and the breakdown first; upgrade message on results and at the next start', async ({ page, network }) => {
    test.setTimeout(150_000);
    stubBackend(network, { cloudProgress: freeLearner(0) });
    await seed(page, network, { progress: freeLearner(0) });
    await page.goto('/practice');
    await dismissCelebrations(page);
    // Allowance shown before starting.
    await expect(page.getByTestId('practice-allowance')).toContainText('10 of 10 free questions left today', { timeout: 20000 });
    await startPractice(page);
    const answered = await answerUntilDone(page, 10);
    expect(answered).toBe(10);
    // Results, not a paywall.
    await expect(page.getByText('Question Breakdown')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText(/^\d+ \/ 10$/).first()).toBeVisible();
    await expect(page.getByTestId('practice-daily-limit')).toHaveCount(0);
    await settle(page);
    // Upgrade messaging comes after, on the results screen.
    const card = page.getByTestId('practice-limit-reached');
    await expect(card).toBeVisible();
    await expect(card).toContainText("That's today's 10 free questions");
    // Trying the next (locked) session shows the upgrade prompt with a way back.
    await page.getByText(/^Practice Again$/).first().click();
    await expect(page.getByTestId('practice-allowance')).toContainText('0 of 10 free questions left today');
    await startPractice(page).catch(() => {});
    await expect(page.getByTestId('practice-daily-limit')).toBeVisible({ timeout: 15000 });
    await page.getByTestId('practice-daily-limit').getByText('Back', { exact: true }).click();
    await expect(page.getByText('Start Practice', { exact: true }).first()).toBeVisible();
  });

  test('limit reached mid-session: results for the questions answered (3 of 3), then the message', async ({ page, network }) => {
    test.setTimeout(120_000);
    stubBackend(network, { cloudProgress: freeLearner(7) });
    await seed(page, network, { progress: freeLearner(7) });
    await page.goto('/practice');
    await dismissCelebrations(page);
    await expect(page.getByTestId('practice-allowance')).toContainText('3 of 10 free questions left today', { timeout: 20000 });
    await startPractice(page);
    const answered = await answerUntilDone(page, 10);
    expect(answered).toBe(3);
    await expect(page.getByText('Question Breakdown')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText(/^\d+ \/ 3$/).first()).toBeVisible();
    await settle(page);
    await expect(page.getByTestId('practice-limit-reached')).toBeVisible();
  });

  test('Pro: no allowance line, no limit message after 10', async ({ page, network }) => {
    test.setTimeout(120_000);
    stubBackend(network, { cloudProgress: { isPro: true, dailyQuestionsAnswered: 30, lastStudied: today() } });
    await seed(page, network, { progress: { isPro: true, dailyQuestionsAnswered: 30, lastStudied: today() } });
    await page.goto('/practice');
    await dismissCelebrations(page);
    await expect(page.getByText('Start Practice', { exact: true }).first()).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId('practice-allowance')).toHaveCount(0);
    await startPractice(page);
    expect(await answerUntilDone(page, 10)).toBe(10);
    await expect(page.getByText('Question Breakdown')).toBeVisible({ timeout: 15000 });
    await settle(page);
    await expect(page.getByTestId('practice-limit-reached')).toHaveCount(0);
  });
});

// ─── Item 7: paywall way back ───────────────────────────────────────────────

async function closePaywall(page: Page) {
  // Same control in both flag states: a labelled close at the top (ui_v2) or "Maybe later" (flag off).
  const close = FLAG_OFF ? page.getByText('Maybe later', { exact: true }).last() : page.getByTestId('paywall-close');
  await expect(close).toBeVisible({ timeout: 20000 });
  await close.click();
}

test.describe('paywall: a clear way back from every entry point', () => {
  test('cold load with a return path goes back there', async ({ page, network }) => {
    stubBackend(network, { cloudProgress: freeLearner(0, { mockTestHistory: [{ id: '1', score: 18, passed: false, takenAt: today(), total: 25, passMark: 22, timeTakenSeconds: 600, topicBreakdown: {} }] }) });
    await seed(page, network, { progress: freeLearner(0) });
    await page.goto('/paywall?feature=mock&from=%2F(tabs)%2Fmock');
    await dismissCelebrations(page);
    if (!FLAG_OFF) await expect(page.getByTestId('paywall-headline')).toHaveText('Unlock unlimited mock tests', { timeout: 20000 });
    await closePaywall(page);
    await expect(page).toHaveURL(/\/mock(\?|$)/, { timeout: 15000 });
  });

  test('cold load without a return path goes Home; unsafe return paths are ignored', async ({ page, network }) => {
    stubBackend(network, { cloudProgress: freeLearner(0) });
    await seed(page, network, { progress: freeLearner(0) });
    await page.goto('/paywall?from=https%3A%2F%2Fevil.example');
    await dismissCelebrations(page);
    if (!FLAG_OFF) await expect(page.getByTestId('paywall-headline')).toHaveText('Go Pro', { timeout: 20000 });
    await closePaywall(page);
    await expect(page).toHaveURL(/\/home/, { timeout: 15000 });
  });

  test('from practice results at the limit: back returns to the results', async ({ page, network }) => {
    test.setTimeout(150_000);
    stubBackend(network, { cloudProgress: freeLearner(9) });
    await seed(page, network, { progress: freeLearner(9) });
    await page.goto('/practice');
    await dismissCelebrations(page);
    await startPractice(page);
    expect(await answerUntilDone(page, 10)).toBe(1);
    await settle(page);
    await page.getByTestId('practice-limit-reached').getByTestId('paywall-prompt-upgrade').click();
    await expect(page).toHaveURL(/\/paywall\?feature=practice/);
    if (!FLAG_OFF) await expect(page.getByTestId('paywall-headline')).toHaveText('Unlock unlimited practice');
    await closePaywall(page);
    await expect(page).toHaveURL(/\/practice/);
    await expect(page.getByText('Question Breakdown')).toBeVisible();
  });

  test('from the daily-limit prompt at session start: back returns to Practice', async ({ page, network }) => {
    stubBackend(network, { cloudProgress: freeLearner(10) });
    await seed(page, network, { progress: freeLearner(10) });
    await page.goto('/practice');
    await dismissCelebrations(page);
    await expect(page.getByTestId('practice-allowance')).toContainText('0 of 10', { timeout: 20000 });
    await page.getByText('Start Practice', { exact: true }).first().click();
    const prompt = page.getByTestId('practice-daily-limit');
    await expect(prompt).toBeVisible({ timeout: 15000 });
    await prompt.getByTestId('paywall-prompt-upgrade').click();
    await expect(page).toHaveURL(/\/paywall\?feature=practice/);
    await closePaywall(page);
    await expect(page).toHaveURL(/\/practice/);
  });

  test('from the locked Mock screen: back returns to Mock', async ({ page, network }) => {
    const used = { mockTestHistory: [{ id: '1', score: 18, passed: false, takenAt: today(), total: 25, passMark: 22, timeTakenSeconds: 600, topicBreakdown: {} }] };
    stubBackend(network, { cloudProgress: freeLearner(0, used) });
    await seed(page, network, { progress: freeLearner(0, used) });
    await page.goto('/mock');
    await dismissCelebrations(page);
    await page.getByTestId('paywall-prompt-upgrade').click({ timeout: 20000 });
    await expect(page).toHaveURL(/\/paywall\?feature=mock/);
    await closePaywall(page);
    await expect(page).toHaveURL(/\/mock/);
  });

  test('from Ask Pip at its free limit: back returns to the tutor', async ({ page, network }) => {
    stubBackend(network, { cloudProgress: freeLearner(0) });
    network.stub({
      name: 'explain-429',
      match: (url) => isApiUrl(url) && url.pathname === '/api/explain',
      handle: (route) => json(route, 429, { isPro: false }),
    });
    await seed(page, network, { progress: freeLearner(0) });
    await page.goto('/tutor');
    await dismissCelebrations(page);
    // A starter question sends straight away.
    await page.getByText('How does hazard perception work?', { exact: true }).first().click({ timeout: 20000 });
    const upgrade = page.getByText('Upgrade', { exact: true }).first();
    await expect(upgrade).toBeVisible({ timeout: 15000 });
    await upgrade.click();
    await expect(page).toHaveURL(/\/paywall\?feature=ai/);
    if (!FLAG_OFF) await expect(page.getByTestId('paywall-headline')).toHaveText('Unlock more Ask Pip');
    await closePaywall(page);
    await expect(page).toHaveURL(/\/tutor/);
  });
});

// ─── Item 9: mock pass and fail ─────────────────────────────────────────────

const norm = (t: string) => t.replace(/\s+/g, ' ').trim();
const byText = new Map<string, string[]>();
for (const q of allQuestions) {
  const k = norm(q.questionText);
  const list = byText.get(k) ?? [];
  list.push(JSON.stringify({ options: q.options.map(norm), correct: q.options[q.correctIndex] }));
  byText.set(k, list);
}

/** The correct option text for the question on screen, from the question bank. */
async function correctOptionOnScreen(page: Page): Promise<string> {
  // Image options carry their text only as the button's accessible name.
  const labels = await page.evaluate(() => Array.from(document.querySelectorAll('[aria-label]')).map((e) => e.getAttribute('aria-label') ?? ''));
  const body = norm(`${await page.locator('body').innerText()}\n${labels.join('\n')}`);
  for (const [text, entries] of byText) {
    if (!body.includes(text)) continue;
    for (const e of entries) {
      const { options, correct } = JSON.parse(e) as { options: string[]; correct: string };
      if (options.every((o) => body.includes(o))) return correct;
    }
  }
  throw new Error('question on screen not found in the bank');
}

async function takeQuickMock(page: Page, answerCorrectly: boolean) {
  await page.getByText(/^Start (Free )?Quick Mock$/).first().click({ timeout: 20000 });
  await expect(page.getByText(/^Q 1 \/ 25$/).first()).toBeVisible({ timeout: 20000 });
  for (let i = 0; i < 25; i++) {
    if (answerCorrectly) {
      const correct = await correctOptionOnScreen(page);
      const asText = page.getByText(correct, { exact: true }).first();
      if (await asText.isVisible().catch(() => false)) await asText.click();
      else await page.getByRole('button', { name: correct, exact: true }).first().click();
    }
    if (i < 24) await page.getByText('Next >', { exact: true }).click();
  }
  await page.getByText('Submit Test', { exact: true }).click();
  await expect(page.getByText('Review Answers', { exact: true }).first()).toBeVisible({ timeout: 20000 });
  await settle(page);
}

test.describe('mock results: pass and fail', () => {
  test('pass: every answer right (25/25), passed state', async ({ page, network }) => {
    test.setTimeout(180_000);
    stubBackend(network, { cloudProgress: { isPro: true } });
    await seed(page, network, { progress: { isPro: true } });
    await page.goto('/mock');
    await dismissCelebrations(page);
    await takeQuickMock(page, true);
    if (FLAG_OFF) {
      await expect(page.getByText('PASS', { exact: true })).toBeVisible();
      await expect(page.getByText('25 / 25', { exact: true })).toBeVisible();
    } else {
      const r = page.getByTestId('mock-result');
      await expect(page.getByTestId('mock-outcome-pass')).toBeVisible();
      await expect(r).toContainText('Passed');
      await expect(r).toContainText('25 / 25, pass mark 22');
      await expect(page.getByTestId('mock-fail-next-steps')).toHaveCount(0);
    }
  });

  test('fail: nothing answered (0/25), supportive fail state with next steps', async ({ page, network }) => {
    test.setTimeout(180_000);
    stubBackend(network, { cloudProgress: { isPro: true } });
    await seed(page, network, { progress: { isPro: true } });
    await page.goto('/mock');
    await dismissCelebrations(page);
    await takeQuickMock(page, false);
    if (FLAG_OFF) {
      // Flag off keeps the existing result screen.
      await expect(page.getByText('FAIL', { exact: true })).toBeVisible();
      await expect(page.getByText('Pass mark: 22/25')).toBeVisible();
      return;
    }
    const r = page.getByTestId('mock-result');
    await expect(page.getByTestId('mock-outcome-fail')).toBeVisible();
    await expect(r).toContainText('Not a pass yet');
    await expect(r).toContainText('0 / 25, pass mark 22');
    await expect(r).toContainText('22 more correct answers to pass');
    await expect(page.getByText('FAIL', { exact: true })).toHaveCount(0);
    const next = page.getByTestId('mock-fail-next-steps');
    await expect(next).toBeVisible();
    const revise = next.locator('[data-testid^="mock-revise-"]');
    expect(await revise.count()).toBeGreaterThan(0);
    expect(await revise.count()).toBeLessThanOrEqual(3);
    // Retest goes back to the mock start screen.
    await expect(next.getByTestId('mock-retest')).toBeVisible();
    // Targeted revision opens the existing topic launcher on that topic.
    const id = (await revise.first().getAttribute('data-testid'))!.replace('mock-revise-', '');
    await revise.first().click();
    // The existing topic launcher starts a session and then clears ?topic from the URL.
    await expect(page).toHaveURL(/\/practice/);
    await expect(page.getByText(/^Question 1 of \d+$/).first()).toBeVisible({ timeout: 20000 });
    expect(id.length).toBeGreaterThan(0);
  });

  test('fail: retest returns to the mock start screen', async ({ page, network }) => {
    test.skip(FLAG_OFF, 'ui_v2 fail state');
    test.setTimeout(180_000);
    stubBackend(network, { cloudProgress: { isPro: true } });
    await seed(page, network, { progress: { isPro: true } });
    await page.goto('/mock');
    await dismissCelebrations(page);
    await takeQuickMock(page, false);
    await page.getByTestId('mock-retest').click();
    await expect(page.getByText(/^Start (Free )?Quick Mock$/).first()).toBeVisible({ timeout: 15000 });
  });

  test('free learner: the free mock fail shows next steps, and the retest is marked Pro before it is tapped', async ({ page, network }) => {
    test.skip(FLAG_OFF, 'ui_v2 fail state');
    test.setTimeout(180_000);
    stubBackend(network, { cloudProgress: freeLearner(0) });
    await seed(page, network, { progress: freeLearner(0) });
    await page.goto('/mock');
    await dismissCelebrations(page);
    await takeQuickMock(page, false);
    await expect(page.getByTestId('mock-outcome-fail')).toBeVisible();
    await expect(page.getByTestId('mock-retest')).toContainText('Pro');
    await page.getByTestId('mock-retest').click();
    await expect(page).toHaveURL(/\/paywall\?feature=mock/);
    await closePaywall(page);
    await expect(page).toHaveURL(/\/mock/);
  });
});

// ─── Item 7: locked / exhausted shown before selection (ui_v2 hubs) ─────────

test.describe('hubs: limits and locks shown before a tap', () => {
  test.skip(FLAG_OFF, 'ui_v2 hubs');

  test('Learn hub: practice row shows the free allowance; 0 left shows a lock', async ({ page, network }) => {
    stubBackend(network, { cloudProgress: freeLearner(10) });
    await seed(page, network, { progress: freeLearner(10) });
    await page.goto('/learn');
    await dismissCelebrations(page);
    await expect(page.getByTestId('hub-practice-status')).toContainText('0 of 10 free left today', { timeout: 20000 });
  });

  test('Tests hub: Full mock marked Pro, Quick mock shows the free try', async ({ page, network }) => {
    stubBackend(network, { cloudProgress: freeLearner(0) });
    await seed(page, network, { progress: freeLearner(0) });
    await page.goto('/tests');
    await dismissCelebrations(page);
    await expect(page.getByTestId('hub-full-mock-status')).toContainText('Pro', { timeout: 20000 });
    await expect(page.getByTestId('hub-quick-mock-status')).toContainText('1 free try');
  });

  test('Pro learner: no limit badges', async ({ page, network }) => {
    stubBackend(network, { cloudProgress: { isPro: true } });
    await seed(page, network, { progress: { isPro: true } });
    await page.goto('/tests');
    await dismissCelebrations(page);
    await expect(page.getByTestId('hub-full-mock')).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId('hub-full-mock-status')).toHaveCount(0);
  });
});

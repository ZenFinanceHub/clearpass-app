import type { Page, Request } from '@playwright/test';
import { test, expect, FLAG_OFF, LOCAL_EXPORT, seed, stubBackend, dismissCelebrations } from './support';
import { learnerReadiness, TEST_READY_THRESHOLD, TOPIC_KEYS } from '../src/readinessData';
import { ACHIEVEMENTS } from '../../../packages/core/src/achievements';

/**
 * D23/D24 (readiness estimate, one figure everywhere) and D25 (test-date
 * validation), approved 2026-11-26.
 *  - An existing account carrying an old-formula readinessScore is upgraded
 *    on load: the saved figure becomes the shared estimate, Home shows it,
 *    and the old 85 no longer unlocks Test Ready.
 *  - A Test Ready achievement earned earlier is kept when the estimate
 *    falls, and no XP is paid twice.
 *  - A learner whose test date has passed still reaches Home and can set a
 *    new date (past dates rejected, future accepted).
 * Flag on and off. STUBBED BACKEND, synthetic learner only: progress writes
 * are read from the outgoing (stubbed) user_progress upserts.
 */
test.skip(!LOCAL_EXPORT, 'signs in a synthetic learner: local export only');

const daysFromNow = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); d.setHours(9, 0, 0, 0); return d; };
const ddmmyyyy = (d: Date) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;

/** The established learner's shape: four failed mocks, strong practice, 9-day streak. */
const FAILING = {
  isPro: true,
  totalQuestionsAnswered: 410,
  studyStreakDays: 9,
  testDate: daysFromNow(30).toISOString(),
  topicScores: Object.fromEntries(TOPIC_KEYS.map((t) => [t, 70])),
  mockTestHistory: [33, 37, 40, 38].map((score, i) => ({
    id: `m${i}`, score, passed: false, total: 50, passMark: 43, timeTakenSeconds: 2400, topicBreakdown: {},
    takenAt: daysFromNow(-12 + i * 3).toISOString(),
  })),
  practiceStats: { byTopic: Object.fromEntries(TOPIC_KEYS.map((t) => [t, { seen: 24, answered: 30, correct: 21 }])) },
};

/** Resolves with the next progress blob the app upserts to user_progress (optionally one matching `pred`). */
function nextProgressWrite(page: Page, pred: (p: Record<string, any>) => boolean = () => true): Promise<Record<string, any>> {
  const progressOf = (r: Request) => {
    const body = r.postDataJSON();
    return (Array.isArray(body) ? body[0] : body)?.progress;
  };
  return page.waitForRequest((r: Request) => {
    if (r.method() !== 'POST' || !r.url().includes('/rest/v1/user_progress')) return false;
    const p = progressOf(r);
    return !!p && pred(p);
  }, { timeout: 30000 }).then(progressOf);
}

test('existing account upgrades from the old calculation: the saved and shown figure is the shared estimate', async ({ page, network }) => {
  test.setTimeout(90_000);
  const old = { ...FAILING, readinessScore: 85, achievements: [] as string[] };
  stubBackend(network, { cloudProgress: old });
  await seed(page, network, { progress: old });
  const write = nextProgressWrite(page);
  await page.goto('/home');
  const saved = await write;
  const expected = learnerReadiness(old).value;
  expect(expected).toBeLessThan(TEST_READY_THRESHOLD);
  expect(saved.readinessScore).toBe(expected);
  expect(saved.achievements ?? []).not.toContain('test_ready');
  await dismissCelebrations(page);
  // Home shows the same figure (no device history, so the synced value).
  const shown = FLAG_OFF ? page.getByText(`${expected}%`).first() : page.getByTestId('roadmap-gauge-value');
  await expect(shown).toContainText(`${expected}%`, { timeout: 20000 });
  if (!FLAG_OFF) await expect(page.getByText(`Readiness estimate ${expected}%`)).toBeVisible();
});

test('a Test Ready achievement earned earlier is kept when the estimate falls; no XP is paid twice', async ({ page, network }) => {
  test.setTimeout(90_000);
  const earned = { ...FAILING, readinessScore: 90, xp: 1000, achievements: ACHIEVEMENTS.map((a) => a.id) };
  stubBackend(network, { cloudProgress: earned });
  await seed(page, network, { progress: earned });
  const write = nextProgressWrite(page);
  await page.goto('/home');
  const saved = await write;
  expect(saved.readinessScore).toBeLessThan(TEST_READY_THRESHOLD);
  expect(saved.achievements.filter((a: string) => a === 'test_ready')).toHaveLength(1);
  expect(saved.xp).toBe(1000);
  await dismissCelebrations(page);
  await page.goto('/progress');
  await dismissCelebrations(page);
  await expect(page.getByTestId('achievement-test_ready-unlocked')).toBeVisible({ timeout: 20000 });
});

test('a learner whose test date has passed reaches Home and can set a new date (past rejected, future saved)', async ({ page, network }) => {
  test.setTimeout(90_000);
  const past = { ...FAILING, readinessScore: 0, testDate: daysFromNow(-10).toISOString() };
  stubBackend(network, { cloudProgress: past });
  await seed(page, network, { progress: past });
  await page.goto('/home');
  await dismissCelebrations(page);
  await expect(page.getByText(/How did your test go\?/).first()).toBeVisible({ timeout: 20000 });
  await page.getByText(/^I need to resit$/).first().click();
  await expect(page).toHaveURL(/\/ipassed/);
  const input = page.getByPlaceholder('DD/MM/YYYY');
  await input.fill(ddmmyyyy(daysFromNow(-1)));
  await page.getByText('Update my study plan', { exact: true }).click();
  await expect(page.getByText(/That date has passed/)).toBeVisible();
  await expect(page).toHaveURL(/\/ipassed/);

  const future = daysFromNow(21);
  await input.fill(ddmmyyyy(future));
  const write = nextProgressWrite(page, (p) => !!p.testDate && new Date(p.testDate).getTime() > Date.now());
  await page.getByText('Update my study plan', { exact: true }).click();
  const saved = await write;
  const d = new Date(saved.testDate);
  expect([d.getFullYear(), d.getMonth(), d.getDate()]).toEqual([future.getFullYear(), future.getMonth(), future.getDate()]);
  await expect(page).toHaveURL(/\/home/, { timeout: 20000 });
});

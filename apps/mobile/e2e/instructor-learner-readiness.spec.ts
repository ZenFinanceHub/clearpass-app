import type { Page } from '@playwright/test';
import { test, expect, LOCAL_EXPORT, APP_CONFIG } from './support';
import { createRequire } from 'node:module';
import { learnerReadiness, TOPIC_KEYS } from '../src/readinessData';

// D24: the server's mirror of the estimate (weekly and parent emails).
const { readinessEstimate } = createRequire(__filename)('../server/lib/readinessEstimate.js');
import { TOPIC_SHORT_LABELS } from '../src/topicLabels';

/**
 * UX-R round 2, Task 2: the same learner reads the same readiness on their
 * own Home and Progress and on their instructor's dashboard card and pupil
 * detail (one source: learnerReadiness in src/readinessData.ts). Before, the
 * instructor showed the stored readinessScore (a different formula): 63%
 * against the pupil's own 76%. Also checks the pupil detail names every
 * topic (Task 3).
 *
 * REAL LOCAL BACKEND, seeded synthetic accounts only (the clearpass-local
 * stack). Run with E2E_PUPIL_EMAIL, E2E_INSTRUCTOR_EMAIL (linked, sharing
 * consented) and E2E_PASSWORD. Flag on and off.
 */
const PUPIL = process.env.E2E_PUPIL_EMAIL;
const INSTRUCTOR = process.env.E2E_INSTRUCTOR_EMAIL;
const PASSWORD = process.env.E2E_PASSWORD;

test.skip(!LOCAL_EXPORT, 'needs the local export');
test.skip(APP_CONFIG.appEnv !== 'local', 'real sign-in only against an EXPO_PUBLIC_APP_ENV=local export');
test.skip(!PUPIL || !INSTRUCTOR || !PASSWORD, 'set E2E_PUPIL_EMAIL, E2E_INSTRUCTOR_EMAIL and E2E_PASSWORD (linked seeded local accounts)');
test.use({ localBackend: true });

async function signIn(page: Page, email: string) {
  await page.goto('/auth/signin');
  await page.getByTestId('email-input').fill(email);
  await page.getByTestId('password-input').fill(PASSWORD!);
  await page.getByText('Sign In', { exact: true }).last().click();
  await page.waitForURL((u) => !u.pathname.startsWith('/auth/signin'), { timeout: 20000 });
  await page.waitForTimeout(4000);
  for (let i = 0; i < 12; i++) {
    const btn = page.getByText('Continue', { exact: true }).first();
    if (!(await btn.isVisible().catch(() => false))) break;
    await btn.click();
    await page.waitForTimeout(700);
  }
}

async function pct(page: Page, id: string): Promise<number> {
  const el = page.getByTestId(id).first();
  await expect(el, id).toBeVisible({ timeout: 20000 });
  const m = (await el.innerText()).match(/(\d+)\s*%/);
  expect(m, `${id} shows a percentage`).not.toBeNull();
  return Number(m![1]);
}

test('one learner, one readiness figure: Home, Progress, instructor card and pupil detail agree', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });

  await signIn(page, PUPIL!);
  await page.goto('/home');
  await page.waitForTimeout(3500);
  const home = await pct(page, 'roadmap-gauge-value');
  await page.goto('/progress');
  await page.waitForTimeout(3500);
  const progress = await pct(page, 'pp-probability');
  expect(progress, 'Progress card = Home').toBe(home);
  // D24: the same synced progress through the shared calculation and the
  // server's mirror (emails), and the stored readinessScore (Test Ready
  // achievement, countdown notification) all give the figure Home shows.
  const synced = JSON.parse((await page.evaluate(() => localStorage.getItem('@clearpass/user_progress'))) ?? 'null');
  expect(synced, 'pupil progress is on the device').not.toBeNull();
  expect(learnerReadiness(synced).value, 'shared calculation = Home').toBe(home);
  expect(readinessEstimate(synced).value, 'server (emails) = Home').toBe(home);
  expect(synced.readinessScore, 'stored readinessScore = Home').toBe(home);

  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await page.context().clearCookies();
  await signIn(page, INSTRUCTOR!);
  await page.goto('/instructor');
  const card = await pct(page, 'instructor-card-readiness');
  expect(card, 'instructor dashboard card = pupil Home').toBe(home);
  await page.getByTestId('instructor-card-readiness').first().click();
  const detail = await pct(page, 'pupil-detail-readiness');
  expect(detail, 'pupil detail = pupil Home').toBe(home);
  for (const key of TOPIC_KEYS) await expect(page.getByTestId(`pupil-topic-${key}`), key).toContainText(TOPIC_SHORT_LABELS[key]);
  console.log(`[instructor-readiness] home=${home} progress=${progress} card=${card} detail=${detail} server=${readinessEstimate(synced).value}`);
});

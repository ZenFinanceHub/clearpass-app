import { test, expect, LOCAL_EXPORT, seed, stubBackend, dismissCelebrations } from './support';
import { auditContrast, formatFailures, seedA11y } from './support/contrast';
import { TOPIC_KEYS } from '../src/readinessData';
import { TOPIC_LABELS } from '../src/topicLabels';

/**
 * UX-R round 2, Task 3: the learner's Topic Mastery showed percentage bars
 * with blank topic names. Root cause: the Progress screen hard-coded white
 * cards while the names follow the theme, so in Dark Mode they were white on
 * white. Every topic must be named and legible, in every theme, including an
 * older account whose progress only scored a few topics (missing ones are 0%).
 *
 * STUBBED BACKEND, synthetic learner only. Flag on and off.
 */
test.skip(!LOCAL_EXPORT, 'signs in a synthetic learner: local export only');

const OLDER_ACCOUNT = { isPro: true, totalQuestionsAnswered: 60, topicScores: { Alertness: 85, MotorwayRules: 41, VehicleLoading: 60 } };

for (const [name, a11y] of Object.entries({ light: {}, dark: { darkMode: true }, 'high-contrast-dark': { darkMode: true, highContrast: true } })) {
  test(`Topic Mastery names all 14 topics, legibly (${name}, older partial progress)`, async ({ page, network }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await seedA11y(page, { reduceMotion: true, ...a11y });
    stubBackend(network, { cloudProgress: OLDER_ACCOUNT });
    await seed(page, network, { progress: OLDER_ACCOUNT });
    await page.goto('/progress');
    await dismissCelebrations(page);
    await expect(page.getByText(/Your Progress/).first()).toBeVisible({ timeout: 20000 });
    for (const key of TOPIC_KEYS) {
      const row = page.getByTestId(`progress-topic-${key}`);
      await expect(row, key).toContainText(TOPIC_LABELS[key]);
    }
    await expect(page.getByTestId('progress-topic-Attitude')).toContainText('0%');
    const first = page.getByTestId(`progress-topic-${TOPIC_KEYS[0]}`);
    await first.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(300);
    const r = await auditContrast(page);
    expect(r.failures, formatFailures(`topic mastery ${name}`, r)).toEqual([]);
  });
}

import type { Page } from '@playwright/test';
import { test, expect, UI_V2, LOCAL_EXPORT, seed, stubBackend, dismissCelebrations, USER } from './support';

/**
 * UX-R workstream F regressions, flag on and off (run against a ui_v2 and a
 * flag-off export, see e2e/README.md "ClearPass 2.0 specs"):
 *
 *  - item 5:  no literal placeholder glyphs ([x], [lock], [ sp ], [~] ...) on any screen
 *  - item 13: one "Linked Instructors" heading (no duplicate, no extra stack header)
 *  - item 14: friendly greeting when the profile has no presentable name
 *  - item 15: leaderboard never shows an email or placeholder, cuts long names
 *  - offline cache: "Downloading content for offline use..." shows once, not every launch
 *
 * /profile and /aitutor (item 8) are in deep-links-v2.spec.ts.
 * STUBBED BACKEND, synthetic data only.
 */

test.skip(!LOCAL_EXPORT, 'signs in a synthetic learner: local export only');

/** Bracketed text standing in for an icon: [x], [lock], [ sp ], [ ], [~], [*], [OK]... */
const PLACEHOLDER = /\[\s?[A-Za-z!?*~+>=<.-]{0,6}\s?\]/g;

async function visibleText(page: Page): Promise<string> {
  return page.locator('body').innerText();
}

async function open(page: Page, path: string) {
  await page.goto(path);
  await page.waitForTimeout(2000);
  await dismissCelebrations(page);
}

// Screens (and states) that drew placeholder glyphs before UX-R item 5, plus
// every main screen. practice.tsx and mock.tsx belong to other UX-R
// workstreams: their remaining glyphs are tracked there (see the report).
const SCREENS: { path: string; progress?: Record<string, unknown>; otherWorkstream?: boolean }[] = [
  { path: '/home' },
  { path: '/learn' },
  { path: '/progress' }, // topic badges ([v] / [x] / [lock]), share-story button ([*])
  { path: '/leaderboard' },
  { path: '/settings' }, // accessibility rows ([ >> ] [ sp ] [ bg ] [ rm ]), offline cache rows ([+] / [ ])
  { path: '/highwaycode' }, // search ([?]), offline banner ([~])
  { path: '/roadsigns' },
  { path: '/hazard' },
  { path: '/tutor' },
  { path: '/aitutor' },
  { path: '/study-plan', progress: { testDate: '2027-01-21' } }, // task icons ([Q] [M] [z] ...)
  { path: '/studyplan' },
  { path: '/challenge' },
  { path: '/ipassed' }, // resit card ([OK])
  { path: '/testday' },
  { path: '/linked-instructors' },
  { path: '/paywall' },
  { path: '/auth/forgot-password' },
  { path: '/practice' }, // mode titles had [x] [!] [>] (fixed in UX-R E)
];

test.describe(`item 5: no placeholder glyphs (ui_v2 ${UI_V2 ? 'on' : 'off'})`, () => {
  for (const s of SCREENS) {
    test(s.path, async ({ page, network }) => {
      test.fail(!!s.otherWorkstream, 'practice.tsx placeholders are owned by another UX-R workstream');
      stubBackend(network);
      await seed(page, network, { progress: s.progress });
      await open(page, s.path);
      const found = (await visibleText(page)).match(PLACEHOLDER) ?? [];
      expect(found, `placeholder glyphs on ${s.path}`).toEqual([]);
    });
  }
});

test.describe(`item 14: friendly greeting (ui_v2 ${UI_V2 ? 'on' : 'off'})`, () => {
  const greeting = UI_V2 ? { none: 'Hi there', named: 'Hi Sam' } : { none: 'Hey there!', named: 'Hey, Sam!' };
  for (const username of ['synthetic-learner@example.invalid', '', 'user48213', 'null']) {
    test(`username ${JSON.stringify(username)} -> "${greeting.none}"`, async ({ page, network }) => {
      stubBackend(network);
      network.db.profiles = [{ id: USER.id, account_type: 'learner', username }];
      await seed(page, network);
      await open(page, '/home');
      await expect(page.getByText(greeting.none, { exact: true }).first()).toBeVisible();
      const text = await visibleText(page);
      expect(text).not.toContain('@example.invalid');
      if (username) expect(text).not.toContain(username);
    });
  }
  test(`a real name is used: "${greeting.named}"`, async ({ page, network }) => {
    stubBackend(network);
    network.db.profiles = [{ id: USER.id, account_type: 'learner', username: 'Sam' }];
    await seed(page, network);
    await open(page, '/home');
    await expect(page.getByText(greeting.named, { exact: true }).first()).toBeVisible();
  });
});

test.describe(`item 15: leaderboard names (ui_v2 ${UI_V2 ? 'on' : 'off'})`, () => {
  test('emails and placeholders never shown; long and emoji names fit', async ({ page, network }) => {
    stubBackend(network);
    const row = (username: string | null, xp: number) => ({ username, xp, readiness_score: 50, streak: 2, updated_at: '2026-11-20T10:00:00Z' });
    network.db.leaderboard = [
      row('Maximilian Alexander Featherstonehaugh-Worthington', 900),
      row('jo.bloggs+theory@example.invalid', 800),
      row('Zoë 🚗💨', 700),
      row(null, 600),
      row('user48213', 500),
      row('李小龙', 400),
      row('Synthetic', 300),
      row('   ', 200),
    ];
    await seed(page, network);
    await open(page, '/leaderboard');
    const text = await visibleText(page);
    expect(text).not.toContain('@');
    expect(text).not.toContain('user48213');
    expect(text).not.toMatch(/\bnull\b/);
    await expect(page.getByText('ClearPass learner', { exact: true })).toHaveCount(4);
    await expect(page.getByText('Zoë 🚗💨', { exact: true })).toBeVisible();
    await expect(page.getByText('李小龙', { exact: true })).toBeVisible();
    await expect(page.getByText('Synthetic (you)', { exact: true })).toBeVisible();
    // The long name is cut with an ellipsis and stays inside its row.
    const long = page.getByText(/^Maximilian Alexander .*…$/);
    await expect(long).toBeVisible();
    const fits = await long.evaluate((el) => {
      const row = el.closest('[style*="flex-direction: row"], div')!.parentElement!.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return r.right <= row.right + 1 && r.left >= row.left - 1;
    });
    expect(fits).toBe(true);
  });
});

test.describe(`item 13: one Linked Instructors heading (ui_v2 ${UI_V2 ? 'on' : 'off'})`, () => {
  test('no linked instructors yet', async ({ page, network }) => {
    stubBackend(network);
    await seed(page, network);
    await open(page, '/linked-instructors');
    await expect(page.getByText('Linked Instructors', { exact: true })).toHaveCount(1);
    await expect(page.getByText('No one is monitoring you yet')).toBeVisible();
    // Only the screen's own header: no default stack header titled "ClearPass" above it.
    await expect(page.getByText('ClearPass', { exact: true })).toHaveCount(0);
  });
  test('with a pending request, the linked section gets its own label', async ({ page, network }) => {
    stubBackend(network);
    const rel = (id: string, status: string) => ({
      id, status, instructor_id: `00000000-0000-4000-8000-00000000${id}`, learner_id: USER.id,
      created_at: '2026-11-01T10:00:00Z', progress_sharing_consent: status === 'accepted',
    });
    network.db.instructor_relationships = [rel('0a01', 'pending'), rel('0a02', 'accepted')];
    await seed(page, network);
    await open(page, '/linked-instructors');
    await expect(page.getByText('Linked Instructors', { exact: true })).toHaveCount(1);
    await expect(page.getByText('Instructor Requests', { exact: true })).toBeVisible();
    await expect(page.getByText('Currently linked', { exact: true })).toBeVisible();
  });
});

test.describe(`offline cache toast (ui_v2 ${UI_V2 ? 'on' : 'off'})`, () => {
  test('caches everything on first launch and does not show the toast again', async ({ page, network }) => {
    stubBackend(network);
    await seed(page, network);
    await open(page, '/home');
    await expect
      .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('@clearpass/cache_status') ?? '{}')), { timeout: 10000 })
      .toMatchObject({ questions: true, highwayCode: true, roadSigns: true });
    await page.reload();
    await page.waitForTimeout(1500);
    await expect(page.getByText('Downloading content for offline use...')).toHaveCount(0);
  });
});

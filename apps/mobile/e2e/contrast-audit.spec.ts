import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Page } from '@playwright/test';
import {
  test,
  expect,
  FLAG_OFF,
  LOCAL_EXPORT,
  UI_V2,
  seed,
  stubBackend,
  dismissCelebrations,
  type NetworkHarness,
} from './support';
import { auditContrast, formatFailures, seedA11y, type A11ySettings, type ContrastResult } from './support/contrast';

/**
 * UX-R items 3, 6 and 10: text contrast on the learning-content screens and
 * the onboarding journey, per accessibility theme and viewport.
 *
 * Every visible text node is measured against what is actually painted
 * behind it (e2e/support/contrast.ts) and must meet WCAG 2.2 AA: 4.5:1, or
 * 3:1 for large text. High Contrast must also reach 7:1 (AAA) for body text.
 *
 * STUBBED BACKEND, synthetic learner only (e2e/support). Runs against a ui_v2
 * or a flag-off export; the Tests hub is ui_v2 only.
 *
 * CONTRAST_REPORT=<file.jsonl> appends one line per screen (for the
 * before/after table); CONTRAST_SHOTS=<dir> saves a screenshot per screen.
 */

test.skip(!LOCAL_EXPORT, 'signs in a synthetic learner: local export only');

const THEMES: Record<string, A11ySettings> = {
  light: {},
  dark: { darkMode: true },
  'high-contrast': { highContrast: true },
  'high-contrast-dark': { highContrast: true, darkMode: true },
  cream: { creamBackground: true },
  'cream-high-contrast': { creamBackground: true, highContrast: true },
  'large-text': { largeText: true },
  'large-text-dark': { largeText: true, darkMode: true },
};

const VIEWPORTS = {
  '1440x900': { width: 1440, height: 900 },
  '768x1024': { width: 768, height: 1024 },
  '390x844': { width: 390, height: 844 },
  '375x667': { width: 375, height: 667 },
  '412x915': { width: 412, height: 915 },
} as const;
type ViewportName = keyof typeof VIEWPORTS;

type Step = (page: Page) => Promise<void>;
interface Screen {
  name: string;
  /** Signed-out screens get no synthetic session. */
  signedOut?: boolean;
  /** Only on the full matrix viewport (390x844), not on every viewport. */
  fullOnly?: boolean;
  v2Only?: boolean;
  /** Progress fields for this screen (local and cloud), on top of the default Pro learner. */
  progress?: Record<string, unknown>;
  open: Step;
}

async function goto(page: Page, url: string, ready: RegExp | string) {
  await page.goto(url);
  await dismissCelebrations(page);
  await expect(page.getByText(ready).first()).toBeVisible({ timeout: 20000 });
}

/** ui_v2: Home's topic deep link. Flag off (no deep link): the Practice tab's Start Practice. */
async function openPracticeQuestion(page: Page) {
  if (UI_V2) return goto(page, '/practice?topic=Alertness&t=1', /Question 1 of/);
  await goto(page, '/practice', /Start Practice/);
  await page.getByText('Start Practice', { exact: true }).first().click();
  await expect(page.getByText(/Question 1 of/).first()).toBeVisible({ timeout: 20000 });
}

/**
 * UX-R round 2 (Task 3): an established learner for the Progress screen, with
 * every topic band (strong, middling, weak), passed and failed mocks, locked
 * and unlocked achievements, and the free-plan banner. Synthetic only.
 */
const DAY = 86_400_000;
const PROGRESS_LEARNER: Record<string, unknown> = {
  isPro: false,
  totalQuestionsAnswered: 410, totalCorrect: 280, studyStreakDays: 9,
  lastStudyDate: new Date().toISOString().slice(0, 10),
  topicScores: {
    Alertness: 86, Attitude: 71, SafetyAndYourVehicle: 78, SafetyMargins: 64, HazardAwareness: 71,
    VulnerableRoadUsers: 82, OtherTypes: 64, VehicleHandling: 71, MotorwayRules: 38, RulesOfTheRoad: 64,
    RoadAndTrafficSigns: 61, DocumentsAndRegulations: 52, AccidentsAndEmergencies: 64, VehicleLoading: 45,
  },
  mockTestHistory: [[33, 13], [44, 9], [40, 4], [38, 1]].map(([score, ago], i) => ({
    id: `m${i}`, score, passed: score >= 43, total: 50, passMark: 43, timeTakenSeconds: 2400 + i * 60,
    takenAt: new Date(Date.now() - ago * DAY).toISOString(), topicBreakdown: {},
  })),
  hazardPerceptionHistory: [],
  achievements: ['streak_3', 'streak_7', 'century', 'first_pass'],
};

/** Opens /progress and scrolls `heading` to the top of the viewport. */
async function openProgressAt(page: Page, heading?: RegExp) {
  await goto(page, '/progress', /Your Progress/);
  if (!heading) return;
  const h = page.getByText(heading).first();
  await h.scrollIntoViewIfNeeded();
  await h.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(300);
}

const SCREENS: Screen[] = [
  // UX-R round 2: Progress (Topic Mastery names were white on white in Dark Mode).
  { name: 'progress-top', progress: PROGRESS_LEARNER, open: (p) => openProgressAt(p) },
  { name: 'progress-achievements', progress: PROGRESS_LEARNER, open: (p) => openProgressAt(p, /^Achievements$/i) },
  { name: 'progress-topic-mastery', progress: PROGRESS_LEARNER, open: (p) => openProgressAt(p, /^Topic Mastery$/i) },
  { name: 'progress-recent-mocks', progress: PROGRESS_LEARNER, fullOnly: true, open: (p) => openProgressAt(p, /^Recent Mock Tests$/i) },
  // UX-R 11: the Practice hub (ui_v2 restyle; flag off the existing screen with real icons).
  { name: 'practice-hub', open: (p) => goto(p, '/practice', /Start Practice/) },
  { name: 'learn-hub', open: (p) => goto(p, '/learn', UI_V2 ? /Topic revision/ : /Everything you need/) },
  { name: 'tests-hub', v2Only: true, fullOnly: true, open: (p) => goto(p, '/tests', /Full mock|mock/i) },
  {
    name: 'topic-revision-picker', v2Only: true, fullOnly: true,
    open: async (p) => {
      await goto(p, '/learn', /Topic revision/);
      await p.getByTestId('hub-topic-revision').click();
      await expect(p.getByTestId('topic-picker')).toBeVisible();
    },
  },
  { name: 'road-signs-list', open: (p) => goto(p, '/roadsigns', 'Road Signs') },
  {
    name: 'road-sign-detail',
    open: async (p) => {
      await goto(p, '/roadsigns', 'Road Signs');
      await p.getByPlaceholder(/search/i).fill('crossroads');
      await p.getByText(/crossroads/i).first().click();
      await expect(p.getByText('WHAT TO DO').first()).toBeVisible();
    },
  },
  { name: 'highway-code-list', fullOnly: true, open: (p) => goto(p, '/highwaycode', 'Highway Code') },
  {
    name: 'highway-code-rule', fullOnly: true,
    open: (p) => goto(p, '/highwaycode?ruleNumber=126', /Key Points/),
  },
  {
    name: 'highway-code-chapter', fullOnly: true,
    open: async (p) => {
      await goto(p, '/highwaycode?ruleNumber=126', /Key Points/);
      await p.getByText('View all rules in this chapter').click();
      await expect(p.getByText('Rules', { exact: true }).first()).toBeVisible();
    },
  },
  {
    name: 'practice-question',
    open: (p) => openPracticeQuestion(p),
  },
  {
    name: 'practice-explanation',
    open: async (p) => {
      await openPracticeQuestion(p);
      await p.getByText('A', { exact: true }).first().click();
      await expect(p.getByText(/^(Next Question ->|See Results)$/).first()).toBeVisible();
    },
  },
  {
    name: 'mock-review', fullOnly: true,
    open: async (p) => {
      await goto(p, '/mock', /^Start (Free )?Quick Mock$/);
      await p.getByText(/^Start (Free )?Quick Mock$/).first().click();
      for (let i = 0; i < 30; i++) {
        const submit = p.getByText('Submit Test', { exact: true });
        if (await submit.isVisible().catch(() => false)) break;
        await p.getByText('Next >', { exact: true }).click();
      }
      await p.getByText('Submit Test', { exact: true }).click();
      await expect(p.getByText('Review Answers', { exact: true }).first()).toBeVisible({ timeout: 20000 });
      await p.waitForTimeout(2500);
      await dismissCelebrations(p);
      await p.getByText('Review Answers', { exact: true }).first().click();
      await expect(p.getByText('Q1', { exact: true })).toBeVisible();
    },
  },
  { name: 'ask-pip', fullOnly: true, open: (p) => goto(p, '/tutor', /Pip/) },
  // Onboarding journey (item 10).
  {
    name: 'onboarding-welcome', signedOut: true,
    open: (p) => goto(p, '/onboarding', 'Welcome to ClearPass'),
  },
  {
    name: 'onboarding-date-slide', signedOut: true, fullOnly: true,
    open: async (p) => {
      await goto(p, '/onboarding', 'Welcome to ClearPass');
      for (let i = 0; i < 3; i++) await p.getByText('Next', { exact: true }).click();
      await expect(p.getByText('Set your test date')).toBeVisible();
    },
  },
  { name: 'onboarding-account-type', fullOnly: true, open: (p) => goto(p, '/auth/choose-account-type', /learner|Learner/) },
  { name: 'onboarding-test-date', open: (p) => goto(p, '/auth/testdate', 'When is your theory test?') },
];

const FULL_VIEWPORT: ViewportName = '390x844';
/** Themes run on every viewport; the rest only on FULL_VIEWPORT. */
const EVERY_VIEWPORT_THEMES = new Set(['light', 'dark', 'high-contrast', 'high-contrast-dark', 'large-text']);

function report(line: Record<string, unknown>) {
  const file = process.env.CONTRAST_REPORT;
  if (file) fs.appendFileSync(file, JSON.stringify(line) + '\n');
}

async function prepare(page: Page, network: NetworkHarness, theme: A11ySettings, signedOut: boolean, progress?: Record<string, unknown>) {
  await seedA11y(page, { reduceMotion: true, ...theme });
  if (signedOut) return;
  const p = { isPro: true, ...(progress ?? {}) };
  stubBackend(network, { cloudProgress: p });
  await seed(page, network, { progress: p });
}

test.describe('text contrast (WCAG 2.2 AA) per theme and viewport', () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chromium', 'viewports are set per test; one project is enough');
  });

  for (const [themeName, theme] of Object.entries(THEMES)) {
    for (const [vpName, viewport] of Object.entries(VIEWPORTS) as [ViewportName, { width: number; height: number }][]) {
      const full = vpName === FULL_VIEWPORT;
      if (!full && !EVERY_VIEWPORT_THEMES.has(themeName)) continue;
      for (const screen of SCREENS) {
        if (!full && screen.fullOnly) continue;
        if (screen.v2Only && FLAG_OFF) continue;
        test(`${screen.name} | ${themeName} | ${vpName}`, async ({ page, network }) => {
          test.setTimeout(screen.name === 'mock-review' ? 150_000 : 60_000);
          await page.setViewportSize(viewport);
          await prepare(page, network, theme, !!screen.signedOut, screen.progress);
          await screen.open(page);
          await page.waitForTimeout(600);
          const shots = process.env.CONTRAST_SHOTS;
          if (shots) {
            fs.mkdirSync(shots, { recursive: true });
            await page.screenshot({ path: path.join(shots, `${screen.name}--${themeName}--${vpName}--${UI_V2 ? 'v2' : 'v1'}.png`) });
          }
          const r: ContrastResult = await auditContrast(page);
          report({ screen: screen.name, theme: themeName, viewport: vpName, uiV2: UI_V2, ...r });
          expect(r.checked, 'audit found text to check').toBeGreaterThan(3);
          expect(r.failures, formatFailures(`${screen.name} ${themeName} ${vpName}`, r)).toEqual([]);
          if (theme.highContrast) {
            // High Contrast target: AAA (7:1) for every text node.
            expect(r.minRatio ?? 0, `${screen.name} ${themeName}: High Contrast min ratio is below 7:1 (${JSON.stringify(r.minNode)})`).toBeGreaterThanOrEqual(7);
          }
        });
      }
    }
  }
});

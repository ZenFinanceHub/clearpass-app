// Run: node --experimental-strip-types --test scripts/lib/celebrationPlan.test.mjs
// UX-R item 2: achievements and celebrations (unlock, persist, dedupe, consolidate).
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { register, createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  planCelebrations, celebrationCandidates, celebrationAlso, CELEBRATION_PRIORITY, CELEBRATION_CONFIGS,
} from '../../src/celebrationPlan.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

// The real achievements from packages/core (see coreLoaderHooks.mjs).
// The CI script-test job installs no dependencies, and the loader needs the
// project's TypeScript. Skip cleanly there; with deps installed (local runs,
// `npm ci` in apps/mobile) every test below runs.
try {
  createRequire(import.meta.url)('typescript');
} catch {
  console.log('# celebrationPlan tests skipped: typescript is not installed (run npm ci in apps/mobile)');
  process.exit(0);
}
register('./coreLoaderHooks.mjs', import.meta.url);
const core = await import(pathToFileURL(path.resolve(root, '../../packages/core/src/achievements.ts')).href);
const { getXpLevel } = await import(pathToFileURL(path.resolve(root, '../../packages/core/src/xp.ts')).href);
const levelOf = (xp) => getXpLevel(xp).level;

const TOPICS = 14;
function progress(over = {}) {
  return {
    userId: 'u1',
    topicScores: Object.fromEntries(Array.from({ length: TOPICS }, (_, i) => [`T${i}`, 0])),
    totalQuestionsAnswered: 0,
    mockTestHistory: [],
    readinessScore: 0,
    lastStudied: '2026-11-26T10:00:00.000Z',
    studyStreakDays: 0,
    xp: 0,
    achievements: [],
    dailyChallenge: null,
    testDate: null,
    battleModeHistory: [],
    isPro: false,
    proExpiresAt: null,
    dailyQuestionsAnswered: 0,
    hazardPerceptionHistory: [],
    ...over,
  };
}
const scores = (n, v) => Object.fromEntries(Array.from({ length: TOPICS }, (_, i) => [`T${i}`, i < n ? v : 0]));

// The local seed's learner-established (seed-local.js): lots of history,
// achievements [] and no celebration record.
const ESTABLISHED = progress({
  totalQuestionsAnswered: 410, studyStreakDays: 9, xp: 4200, topicScores: scores(14, 60),
  mockTestHistory: [33, 37, 40, 38].map((score) => ({ score, passed: false, timeTakenSeconds: 2400 })),
  hazardPerceptionHistory: [{ passed: false }, { passed: true }, { passed: true }],
});

// ── The reported defect ──────────────────────────────────────────────────────

test('seeded history with no record: no burst of celebrations (was six in a row)', () => {
  const qualifying = celebrationCandidates(ESTABLISHED, levelOf(ESTABLISHED.xp));
  assert.equal(qualifying.length, 6, 'the six modals reviewers saw: first session, 7-day streak, 100 questions, hazard, milestone, level');
  const plan = planCelebrations({ after: ESTABLISHED, local: [], levelOf });
  assert.deepEqual(plan.events, []);
  assert.deepEqual(plan.celebrated, qualifying.map((c) => c.key).sort(), 'the baseline is recorded');
  assert.equal(plan.changed, true);
});

test('seeded history: the achievements its stats earned are unlocked once, XP awarded once', () => {
  const first = core.checkAchievements(ESTABLISHED);
  const ids = first.newAchievements.map((a) => a.id);
  for (const id of ['first_session', 'streak_3', 'streak_7', 'century']) assert.ok(ids.includes(id), id);
  assert.ok(first.updatedProgress.xp > ESTABLISHED.xp);
  const again = core.checkAchievements(first.updatedProgress);
  assert.deepEqual(again.newAchievements, [], 'nothing unlocks twice');
  assert.equal(again.updatedProgress.xp, first.updatedProgress.xp, 'no duplicate XP reward');
  assert.deepEqual(again.updatedProgress.achievements, first.updatedProgress.achievements);
});

// ── First practice session on a fresh account ────────────────────────────────

const FRESH = progress();
const AFTER_FIRST = progress({ totalQuestionsAnswered: 10, xp: 30, topicScores: scores(3, 70) });

test('first session: everything reached is ONE celebration, led by the most significant', () => {
  const plan = planCelebrations({ after: AFTER_FIRST, before: FRESH, local: [], levelOf });
  assert.deepEqual(plan.events, ['first_practice_complete', 'milestone_reached']);
  assert.ok(plan.celebrated.includes('first_practice_complete'));
  assert.ok(plan.celebrated.includes('milestone_reached_1'));
  const ach = core.checkAchievements(AFTER_FIRST);
  assert.deepEqual(ach.newAchievements.map((a) => a.id), ['first_session']);
  const also = celebrationAlso(plan.events, ach.newAchievements);
  assert.deepEqual(also.map((i) => i.title), ['Milestone Reached!', 'First Steps']);
});

test('persisted on the progress: reload and new device (local record wiped) never re-celebrate', () => {
  const plan = planCelebrations({ after: AFTER_FIRST, before: FRESH, local: [], levelOf });
  const saved = { ...AFTER_FIRST, celebratedEvents: plan.celebrated };
  // Reload, same device.
  assert.deepEqual(planCelebrations({ after: saved, local: plan.celebrated, levelOf }).events, []);
  // Signed out (device record cleared) and back in: the synced record still holds.
  const relogin = planCelebrations({ after: saved, local: [], levelOf });
  assert.deepEqual(relogin.events, []);
  assert.equal(relogin.changed, false, 'nothing to write back');
});

test('device record only (progress saved before this fix): still deduped, and copied to the progress', () => {
  const plan = planCelebrations({ after: AFTER_FIRST, local: ['first_practice_complete', 'milestone_reached_1'], levelOf });
  assert.deepEqual(plan.events, []);
  assert.equal(plan.changed, true);
  assert.deepEqual(plan.celebrated, ['first_practice_complete', 'milestone_reached_1']);
});

test('legacy device keys (markCelebrated stored bare event names) are honoured', () => {
  const plan = planCelebrations({ after: AFTER_FIRST, before: FRESH, local: ['first_practice_complete'], levelOf });
  assert.deepEqual(plan.events, ['milestone_reached']);
});

test('no record and no "before" for a session: the pre-session state is the baseline, the new crossings still celebrate', () => {
  const before = progress({ totalQuestionsAnswered: 95, studyStreakDays: 6, xp: 90, topicScores: scores(8, 55) });
  const after = progress({ totalQuestionsAnswered: 105, studyStreakDays: 7, xp: 140, topicScores: scores(8, 60) });
  const plan = planCelebrations({ after, before, local: [], levelOf });
  assert.deepEqual(plan.events, ['streak_7_days', '100_questions', 'level_up']);
  const ach = core.checkAchievements(after);
  const also = celebrationAlso(plan.events, ach.newAchievements);
  assert.deepEqual(also.map((i) => i.title), ['100 Questions!', 'Level Up!', 'First Steps', 'Hat Trick', 'Week Warrior', 'Century']);
});

test('an empty record ([]) is a record: a later session celebrates normally', () => {
  const after = { ...AFTER_FIRST, celebratedEvents: [] };
  assert.deepEqual(planCelebrations({ after, before: { ...FRESH, celebratedEvents: [] }, local: [], levelOf }).events,
    ['first_practice_complete', 'milestone_reached']);
});

test('each level and milestone celebrates once, the next one still does', () => {
  const l2 = progress({ totalQuestionsAnswered: 30, xp: 120, topicScores: scores(3, 70), celebratedEvents: ['first_practice_complete', 'milestone_reached_1'] });
  const p1 = planCelebrations({ after: l2, local: [], levelOf });
  assert.deepEqual(p1.events, ['level_up']);
  const l3 = { ...l2, xp: 300, celebratedEvents: p1.celebrated };
  assert.deepEqual(planCelebrations({ after: l3, local: [], levelOf }).events, ['level_up']);
  assert.deepEqual(planCelebrations({ after: { ...l3, celebratedEvents: [...p1.celebrated, 'level_up_3'] }, local: [], levelOf }).events, []);
});

test('priority covers every event exactly once; internal markers never listed', () => {
  assert.deepEqual([...CELEBRATION_PRIORITY].sort(), Object.keys(CELEBRATION_CONFIGS).sort());
  assert.deepEqual(celebrationAlso(['level_up'], [{ id: 'perfect_ten_eligible', title: 'x' }]), []);
});

// ── Wiring (source checks) ───────────────────────────────────────────────────

test('UserProgress carries the synced record; fresh progress has none (so a missing record is detectable)', () => {
  assert.match(read('../../packages/core/src/types/UserProgress.ts'), /celebratedEvents\?: string\[\];/);
  const storage = read('src/storage.ts');
  const fresh = storage.match(/export function createFreshUserProgress[\s\S]*?\n}\n/)[0];
  assert.doesNotMatch(fresh, /celebratedEvents/);
  assert.match(storage, /reconcileAchievements\(/, 'loading progress unlocks achievements its stats already earned');
});

test('no screen queues one modal per event any more', () => {
  for (const f of ['app/(tabs)/home.tsx', 'app/(tabs)/practice.tsx', 'app/(tabs)/mock.tsx', 'app/(tabs)/hazard.tsx', 'src/home/HomeV2Screen.tsx']) {
    const src = read(f);
    assert.doesNotMatch(src, /celebQueue|checkAndTriggerCelebrations/, f);
    assert.match(src, /claimCelebrations\(/, f);
  }
});

test('the modal respects Reduced Motion everywhere (useReduceMotion when no prop is passed)', () => {
  const modal = read('src/components/CelebrationModal.tsx');
  assert.match(modal, /useReduceMotion\(\)/);
  assert.match(modal, /testID="celebration-confetti"/);
  assert.match(modal, /<Pip /, 'Pip stays');
});

test('the Progress tab reloads on focus (a mounted tab showed stale, locked badges)', () => {
  assert.match(read('app/(tabs)/progress.tsx'), /useFocusEffect\(/);
});

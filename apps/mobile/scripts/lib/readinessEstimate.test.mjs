// Run: node --experimental-strip-types --test scripts/lib/readinessEstimate.test.mjs
//
// D23 (readiness estimate, Option A) and D24 (one shared figure): the
// decision's scenario list, bounds and missing-data handling, the upgrade
// from the old stored score, and parity between the app calculation
// (src/readinessData.ts) and the server's mirror (server/lib/readinessEstimate.js).
import test from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import {
  TOPIC_KEYS, learnerReadiness, passProbabilityFromStats, withCurrentReadiness, isTestReady, completedMocks,
  READINESS_CAP_NO_MOCK, READINESS_CAP_NO_RECENT_PASS, READINESS_MAX, TEST_READY_THRESHOLD,
} from '../../src/readinessData.ts';

const require = createRequire(import.meta.url);
const server = require('../../server/lib/readinessEstimate.js');

const NOW = Date.UTC(2026, 10, 26, 12);
const daysAgo = (d) => new Date(NOW - d * 86400000).toISOString();
/** Mocks oldest first, like progress.mockTestHistory; `passed` as the app records it (score >= 43 of 50). */
const mocks = (...scores) => scores.map((score, i) => ({ score, passed: score >= 43, total: 50, passMark: 43, takenAt: daysAgo((scores.length - i) * 3) }));
/** practiceStats: `perTopic` distinct questions in each of `topics` topics, answered twice, at `acc`. */
const stats = (acc, perTopic = 25, topics = 14) => ({
  byTopic: Object.fromEntries(TOPIC_KEYS.slice(0, topics).map((t) => [t, { seen: perTopic, answered: perTopic * 2, correct: Math.round(perTopic * 2 * acc) }])),
});
const learner = (mockScores, acc, streak = 7, extra = {}) => ({
  mockTestHistory: mocks(...mockScores), studyStreakDays: streak, practiceStats: acc == null ? undefined : stats(acc), ...extra,
});
const est = (p) => learnerReadiness(p);

test('new learner, no mocks, no practice: 0 and gated on taking a mock', () => {
  const r = est({ mockTestHistory: [], studyStreakDays: 0 });
  assert.strictEqual(r.value, 0);
  assert.strictEqual(r.gate, 'no-mock');
});

test('high topic mastery without a mock is capped at 60, however strong the practice', () => {
  const r = est(learner([], 0.95, 30));
  assert.strictEqual(r.value, READINESS_CAP_NO_MOCK);
  assert.strictEqual(r.gate, 'no-mock');
  assert.match(r.recommendation, /mock test/i);
});

test('repeated failed mocks are capped at 79 and never reach Test Ready', () => {
  const r = est(learner([33, 37, 40, 38], 0.7, 9));
  assert.ok(r.value <= READINESS_CAP_NO_RECENT_PASS, `got ${r.value}`);
  assert.strictEqual(r.gate, 'no-recent-pass');
  assert.ok(!isTestReady(r.value));
});

test('near misses without a pass: capped at 79 even with excellent practice', () => {
  const r = est(learner([42, 41, 42], 0.9, 14));
  assert.strictEqual(r.value, READINESS_CAP_NO_RECENT_PASS);
  assert.strictEqual(r.recommendation, 'Pass a mock test to reach Test Ready');
});

test('one passed mock lifts the cap: Test Ready becomes reachable', () => {
  const failing = est(learner([38, 40, 41], 0.8, 7));
  const onePass = est(learner([38, 40, 44], 0.8, 7));
  assert.strictEqual(onePass.gate, 'none');
  assert.ok(onePass.value > failing.value);
  assert.ok(isTestReady(onePass.value), `got ${onePass.value}`);
});

test('consistently passed mocks: high, never above the 95 maximum', () => {
  const r = est(learner([45, 46, 47, 48, 50], 0.98, 60));
  assert.strictEqual(r.value, READINESS_MAX);
  assert.strictEqual(r.gate, 'none');
});

test('falling recent scores lower the estimate', () => {
  const steady = est(learner([46, 45, 46, 45], 0.75, 7)).value;
  const falling = est(learner([46, 45, 40, 36], 0.75, 7)).value;
  const fallen = est(learner([46, 45, 40, 36, 34], 0.75, 7)).value;
  assert.ok(falling < steady, `${falling} < ${steady}`);
  assert.ok(fallen < falling, `${fallen} < ${falling}`);
});

test('a previous pass followed by three failures is capped at 79 again', () => {
  const before = est(learner([45, 46], 0.8, 7));
  const after = est(learner([45, 46, 40, 39, 41], 0.8, 7));
  assert.ok(isTestReady(before.value), `before: ${before.value}`);
  assert.ok(after.value <= READINESS_CAP_NO_RECENT_PASS, `after: ${after.value}`);
  assert.strictEqual(after.gate, 'no-recent-pass');
});

test('incomplete and malformed mock entries are ignored; missing fields fall back safely', () => {
  const bad = [
    { score: NaN, takenAt: daysAgo(1) },
    { score: 60, total: 50, takenAt: daysAgo(1) },  // impossible score
    { score: -3, takenAt: daysAgo(1) },
    null,
    { takenAt: daysAgo(1) },
  ];
  assert.deepStrictEqual(completedMocks(bad), []);
  assert.strictEqual(est({ mockTestHistory: bad, studyStreakDays: 7, practiceStats: stats(0.9) }).gate, 'no-mock');
  // An older entry with no `passed`, `total` or valid date still counts, as a 50-question mock, oldest.
  const old = completedMocks([{ score: 45, takenAt: 'garbage' }, { score: 30, takenAt: daysAgo(2) }]);
  assert.deepStrictEqual(old.map((m) => [m.pct, m.passed]), [[60, false], [90, true]]);
  // A 25-question Quick mock is scored on its own total, not out of 50.
  assert.strictEqual(completedMocks([{ score: 22, total: 25, passed: true, takenAt: daysAgo(1) }])[0].pct, 88);
});

test('missing values never produce NaN and stay within 0 to 95', () => {
  for (const p of [null, undefined, {}, { mockTestHistory: null }, { studyStreakDays: NaN }, { practiceStats: { byTopic: { Alertness: { seen: 'x' } } } }]) {
    const r = est(p);
    assert.ok(Number.isInteger(r.value) && r.value >= 0 && r.value <= READINESS_MAX, JSON.stringify(p));
  }
});

// Deterministic generator for the property and parity checks.
function* generated(n) {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let i = 0; i < n; i++) {
    const count = Math.floor(rnd() * 7);
    const history = Array.from({ length: count }, (_, k) => {
      const total = rnd() < 0.2 ? 25 : 50;
      const score = Math.floor(rnd() * (total + 1));
      const m = { score, takenAt: rnd() < 0.05 ? 'bad' : daysAgo(count - k + rnd()), total: rnd() < 0.3 ? undefined : total };
      if (rnd() < 0.7) m.passed = score >= Math.ceil(total * 0.86);
      return m;
    });
    const topics = Math.floor(rnd() * 15);
    const practiceStats = rnd() < 0.15 ? undefined : {
      byTopic: Object.fromEntries(TOPIC_KEYS.slice(0, topics).map((t) => {
        const answered = Math.floor(rnd() * 80);
        return [t, { seen: Math.floor(rnd() * (answered + 1)), answered, correct: Math.floor(rnd() * (answered + 1)) }];
      })),
    };
    yield { mockTestHistory: history, studyStreakDays: Math.floor(rnd() * 12), practiceStats };
  }
}

test('property: always an integer 0-95; never Test Ready without a pass in the last three completed mocks', () => {
  for (const p of generated(5000)) {
    const r = est(p);
    assert.ok(Number.isInteger(r.value) && r.value >= 0 && r.value <= READINESS_MAX);
    const recent = completedMocks(p.mockTestHistory).slice(0, 3);
    if (recent.length === 0) assert.ok(r.value <= READINESS_CAP_NO_MOCK);
    if (!recent.some((m) => m.passed)) assert.ok(r.value < TEST_READY_THRESHOLD);
  }
});

test('PARITY: the server mirror gives the identical figure, gate and breakdown (learner = instructor = server)', () => {
  const scenarios = [
    learner([], null, 0), learner([], 0.95, 30), learner([33, 37, 40, 38], 0.7, 9), learner([42, 41, 42], 0.9, 14),
    learner([38, 40, 44], 0.8, 7), learner([45, 46, 47], 0.98, 60), learner([46, 45, 40, 36], 0.75, 2),
    null, {}, { mockTestHistory: null },
  ];
  for (const p of [...scenarios, ...generated(5000)]) {
    const app = est(p);
    const srv = server.readinessEstimate(p);
    assert.deepStrictEqual(
      { value: srv.value, gate: srv.gate, breakdown: srv.breakdown },
      { value: app.value, gate: app.gate, breakdown: app.breakdown },
      JSON.stringify(p),
    );
  }
  assert.strictEqual(server.TEST_READY_THRESHOLD, TEST_READY_THRESHOLD);
  assert.strictEqual(server.READINESS_CAP_NO_MOCK, READINESS_CAP_NO_MOCK);
  assert.strictEqual(server.READINESS_CAP_NO_RECENT_PASS, READINESS_CAP_NO_RECENT_PASS);
});

test('existing accounts upgrade: the old stored readinessScore is replaced by the shared estimate', () => {
  // The established synthetic learner: old-formula stored score 70, four failed mocks.
  const stored = { ...learner([33, 37, 40, 38], 0.65, 9), readinessScore: 85 };
  const up = withCurrentReadiness(stored);
  assert.strictEqual(up.readinessScore, est(stored).value);
  assert.ok(up.readinessScore < TEST_READY_THRESHOLD, 'an old score of 85 no longer makes this learner Test Ready');
  assert.strictEqual(withCurrentReadiness(up), up, 'already current: same object, nothing to save');
  assert.strictEqual(stored.readinessScore, 85, 'input not mutated');
});

test('passProbabilityFromStats tolerates a null progress (instructor viewing a pupil with no row yet)', () => {
  assert.strictEqual(passProbabilityFromStats(null, null).probability, 0);
});

test('countdown notification: the shared estimate, worded as an estimate, never a promise', async () => {
  const { countdownBody } = await import('../../src/readinessData.ts');
  assert.strictEqual(countdownBody(76), "Your readiness estimate is 76%. Keep practising, you've got this!");
  assert.doesNotMatch(countdownBody(95), /you('|’)re \d+% ready|will pass|guarantee/i);
  assert.strictEqual(countdownBody(NaN), "Your readiness estimate is 0%. Keep practising, you've got this!");
});

// Run: node --experimental-strip-types --test scripts/lib/readinessData.test.mjs
//
// UX-R A: the pass probability's Practice Accuracy and Topic Coverage read
// a synced per-topic summary (progress.practiceStats) merged with the
// device's spaced-repetition state, instead of the device state alone.
import test from 'node:test';
import assert from 'node:assert';
import {
  TOPIC_KEYS, OTHER_TOPIC, practiceStatsFromReviews, mergePracticeStats, addSessionToPracticeStats,
  practiceTotals, practiceStatsChanged, passProbabilityFromStats, passProbabilityForLearner, headlineReadiness, goalDate,
  learnerReadiness,
} from '../../src/readinessData.ts';

// ── Oracle: an independent re-statement of the approved readiness estimate
// (D23, Option A, docs/clearpass-2.0/09-readiness-accuracy.md), written from
// the decision text rather than copied from src/readinessData.ts, over the
// device's spaced-repetition state. Weights 0.4/0.3/0.2/0.1, max 95; mock
// and accuracy scored from 50%; caps 60 (no mock) and 79 (no pass in the
// last three).
function legacyPassProbability(progress, srState, topicOf) {
  const recent = [...progress.mockTestHistory]
    .sort((a, b) => new Date(b.takenAt).getTime() - new Date(a.takenAt).getTime())
    .slice(0, 3);
  let mockScore = 0;
  if (recent.length > 0) {
    const pcts = recent.map((r) => (r.score / (r.total ?? 50)) * 100);
    const avg = (pcts[0] * 2 + pcts.slice(1).reduce((x, y) => x + y, 0)) / (recent.length + 1);
    mockScore = Math.round(Math.max(0, Math.min(100, ((avg - 50) / 36) * 100)));
  }
  const reviews = Object.values(srState.reviews);
  let accuracyScore = 0;
  if (reviews.length > 0) {
    const totalAnswered = reviews.reduce((s, r) => s + r.totalReviews, 0);
    const totalCorrect = reviews.reduce((s, r) => s + r.correctReviews, 0);
    const accuracy = totalAnswered > 0 ? (totalCorrect / totalAnswered) * 100 : 0;
    const scaled = Math.max(0, Math.min(100, ((accuracy - 50) / 25) * 100));
    accuracyScore = Math.round(scaled * Math.min(1, reviews.length / 50));
  }
  const topicCounts = new Map();
  for (const r of reviews) {
    const t = topicOf(r.questionId);
    if (t) topicCounts.set(t, (topicCounts.get(t) ?? 0) + 1);
  }
  const covered = TOPIC_KEYS.filter((t) => (topicCounts.get(t) ?? 0) >= 10).length;
  const coverageScore = Math.round((covered / 14) * 100);
  const streak = progress.studyStreakDays ?? 0;
  const consistencyScore = streak >= 7 ? 100 : streak >= 3 ? 50 : 0;
  const raw = Math.round(0.4 * mockScore + 0.3 * accuracyScore + 0.2 * coverageScore + 0.1 * consistencyScore);
  const passedRecent = recent.some((r) => r.passed ?? (r.score / (r.total ?? 50)) * 100 >= 86);
  const cap = recent.length === 0 ? 60 : passedRecent ? 95 : 79;
  return { probability: Math.min(raw, cap), breakdown: { mockScore, accuracyScore, coverageScore, consistencyScore } };
}

// ── Realistic fixtures ──────────────────────────────────────────────────────
const NOW = Date.UTC(2026, 10, 26, 12);
const daysAgo = (d) => new Date(NOW - d * 86400000).toISOString();

/** Deterministic SR state: `perTopic` distinct questions per topic, each answered `reps` times, `acc` correct. */
function srState(perTopic, reps, acc, extraUnknown = 0) {
  const reviews = {};
  let k = 0;
  for (const t of TOPIC_KEYS) {
    for (let i = 0; i < perTopic; i++) {
      const id = `${t}-${i}`;
      const correct = Math.round(reps * acc[(k++) % acc.length]);
      reviews[id] = { questionId: id, totalReviews: reps, correctReviews: correct };
    }
  }
  for (let i = 0; i < extraUnknown; i++) reviews[`gone-${i}`] = { questionId: `gone-${i}`, totalReviews: 2, correctReviews: 1 };
  return { reviews, lastUpdated: '', dailyReviewCounts: {} };
}
const topicOf = (id) => (id.startsWith('gone-') ? undefined : id.split('-')[0]);

const ESTABLISHED = {
  mockTestHistory: [[33, 13], [37, 9], [40, 4], [38, 1]].map(([score, d]) => ({ score, takenAt: daysAgo(d) })),
  studyStreakDays: 9,
};
const PRO = {
  mockTestHistory: [[41, 10], [44, 5], [46, 1]].map(([score, d]) => ({ score, takenAt: daysAgo(d) })),
  studyStreakDays: 14,
};
const NEW = { mockTestHistory: [], studyStreakDays: 0 };

test('Option A: device-only state gives exactly the independently stated rule (established, pro, new, thin, unknown ids)', () => {
  const cases = [
    [ESTABLISHED, srState(22, 1, [0.6, 0.7, 0.8, 0.5])],
    [PRO, srState(30, 2, [0.8, 0.85, 0.9])],
    [NEW, { reviews: {}, lastUpdated: '', dailyReviewCounts: {} }],
    [{ ...ESTABLISHED, studyStreakDays: 3 }, srState(3, 1, [1, 0])],
    [PRO, srState(9, 3, [0.7], 7)],
  ];
  for (const [p, sr] of cases) {
    const want = legacyPassProbability(p, sr, topicOf);
    const got = passProbabilityForLearner({ ...p, practiceStats: undefined }, sr.reviews, topicOf);
    assert.deepStrictEqual({ probability: got.probability, breakdown: got.breakdown }, want);
  }
});

test('REGRESSION: a fresh device (no SR state) uses the synced summary, not 0% accuracy / 0% coverage', () => {
  const sr = srState(22, 1, [0.6, 0.7, 0.8, 0.5]);
  const synced = practiceStatsFromReviews(sr.reviews, topicOf);
  const onOldDevice = passProbabilityForLearner({ ...ESTABLISHED, practiceStats: synced }, sr.reviews, topicOf);
  const onFreshDevice = passProbabilityForLearner({ ...ESTABLISHED, practiceStats: synced }, {}, topicOf);
  assert.ok(onFreshDevice.breakdown.accuracyScore > 0, 'accuracy must not drop to 0 on a new device');
  assert.strictEqual(onFreshDevice.breakdown.coverageScore, 100);
  assert.deepStrictEqual(onFreshDevice, onOldDevice, 'same learner, same numbers on every device');
});

test('merge never double counts and keeps the fuller source per topic', () => {
  const cloud = { byTopic: { Alertness: { seen: 20, answered: 40, correct: 30 }, Attitude: { seen: 5, answered: 5, correct: 4 } } };
  const device = { byTopic: { Alertness: { seen: 8, answered: 10, correct: 9 }, Attitude: { seen: 9, answered: 12, correct: 6 } } };
  const m = mergePracticeStats(cloud, device);
  assert.deepStrictEqual(m.byTopic.Alertness, { seen: 20, answered: 40, correct: 30 });
  assert.deepStrictEqual(m.byTopic.Attitude, { seen: 9, answered: 12, correct: 6 });
  assert.deepStrictEqual(mergePracticeStats(m, m), m, 'idempotent');
});

test('merge sanitises bad shapes: negative, NaN, correct > answered, seen > answered', () => {
  const m = mergePracticeStats({ byTopic: { Alertness: { seen: 50, answered: 10, correct: 99 }, Attitude: { seen: -1, answered: NaN, correct: 2 } } }, null);
  assert.deepStrictEqual(m.byTopic.Alertness, { seen: 10, answered: 10, correct: 10 });
  assert.deepStrictEqual(m.byTopic.Attitude, { seen: 0, answered: 0, correct: 0 });
});

test('a session adds its answers; the device merge then supplies distinct questions', () => {
  const cloud = { byTopic: { MotorwayRules: { seen: 12, answered: 15, correct: 6 } } };
  const after = addSessionToPracticeStats(cloud, [
    { topic: 'MotorwayRules', correct: true }, { topic: 'MotorwayRules', correct: false }, { topic: 'VehicleLoading', correct: true },
  ]);
  assert.deepStrictEqual(after.byTopic.MotorwayRules, { seen: 12, answered: 17, correct: 7 });
  assert.deepStrictEqual(after.byTopic.VehicleLoading, { seen: 0, answered: 1, correct: 1 });
  // On a device that has signed out and in again, SR only holds the new session:
  const device = practiceStatsFromReviews([{ questionId: 'VehicleLoading-1', totalReviews: 1, correctReviews: 1 }], topicOf);
  const merged = mergePracticeStats(after, device);
  assert.deepStrictEqual(merged.byTopic.VehicleLoading, { seen: 1, answered: 1, correct: 1 });
  assert.deepStrictEqual(merged.byTopic.MotorwayRules, { seen: 12, answered: 17, correct: 7 });
  assert.ok(practiceStatsChanged(cloud, merged));
  assert.ok(!practiceStatsChanged(merged, mergePracticeStats(merged, device)));
});

test('unknown (removed) questions count towards accuracy and volume but never coverage', () => {
  const s = practiceStatsFromReviews(srState(0, 1, [1], 60).reviews, topicOf);
  assert.deepStrictEqual(Object.keys(s.byTopic), [OTHER_TOPIC]);
  const r = passProbabilityFromStats(NEW, s);
  assert.strictEqual(r.breakdown.coverageScore, 0);
  assert.strictEqual(r.breakdown.accuracyScore, 0); // 50% accuracy is the Option A baseline: 0
  assert.deepStrictEqual(practiceTotals(s), { seen: 60, answered: 120, correct: 60 });
});

test('realistic fixtures: values are what the formula says, and new learners show zeros', () => {
  // Established: mocks 38 (x2), 40, 37 -> 76.5%; (76.5 - 50) / 36 -> 74.
  // 300 distinct, 410 answered, 269 correct (65.6%): (65.6 - 50) / 25 -> 62.
  const est = { byTopic: Object.fromEntries(TOPIC_KEYS.map((t, i) => [t, { seen: i < 13 ? 21 : 27, answered: i < 13 ? 29 : 33, correct: i < 13 ? 19 : 22 }])) };
  const r = passProbabilityFromStats(ESTABLISHED, est);
  assert.strictEqual(r.breakdown.mockScore, 74);
  assert.strictEqual(r.breakdown.coverageScore, 100);
  assert.strictEqual(r.breakdown.consistencyScore, 100);
  assert.strictEqual(r.breakdown.accuracyScore, 62);
  assert.strictEqual(r.probability, 78); // 0.4*74 + 0.3*62 + 0.2*100 + 0.1*100 = 78.2, under the 79 cap (no pass)
  assert.strictEqual(r.gate, 'no-recent-pass');
  const n = passProbabilityFromStats(NEW, { byTopic: {} });
  assert.deepStrictEqual(n.breakdown, { mockScore: 0, accuracyScore: 0, coverageScore: 0, consistencyScore: 0 });
  assert.strictEqual(n.probability, 0);
});

test('REGRESSION: Progress goal date is the learner\'s test date, not always eight weeks out', () => {
  const now = new Date(2026, 10, 26, 12);
  assert.strictEqual(goalDate(new Date(2026, 11, 10, 9).toISOString(), now), '10 Dec 2026');
  assert.strictEqual(goalDate(new Date(2026, 10, 26, 8).toISOString(), now), '26 Nov 2026', 'test today still counts');
  assert.strictEqual(goalDate(null, now), '21 Jan 2027', 'no date: eight weeks, as before');
  assert.strictEqual(goalDate(new Date(2026, 10, 1).toISOString(), now), '21 Jan 2027', 'past date: eight weeks, as before');
  assert.strictEqual(goalDate('not a date', now), '21 Jan 2027');
});

test('headline readiness: pass probability once computed, else readiness; clamped and rounded', () => {
  assert.strictEqual(headlineReadiness(null, 70), 70);
  assert.strictEqual(headlineReadiness(undefined, 70), 70);
  assert.strictEqual(headlineReadiness(46, 70), 46);
  assert.strictEqual(headlineReadiness(0, 70), 0);
  assert.strictEqual(headlineReadiness(120.4, 0), 100);
});

// ─── UX-R round 2, Task 2: one readiness figure for learner and instructor ──
{
  const topicOf = (id) => ({ q1: 'Alertness', q2: 'Alertness', q3: 'MotorwayRules' })[id];
  const synced = {
    studyStreakDays: 5,
    mockTestHistory: [{ score: 35, takenAt: '2026-11-20T10:00:00Z' }, { score: 39, takenAt: '2026-11-24T10:00:00Z' }],
    readinessScore: 63, // the stale stored value the instructor used to show
    practiceStats: { byTopic: Object.fromEntries(TOPIC_KEYS.slice(0, 8).map((t) => [t, { seen: 12, answered: 24, correct: 16 }])) },
  };

  test('learnerReadiness: instructor (synced progress only) = the formula over practiceStats, not the stored readinessScore', () => {
    const r = learnerReadiness(synced);
    assert.strictEqual(r.value, passProbabilityFromStats(synced, synced.practiceStats).probability);
    assert.notStrictEqual(r.value, synced.readinessScore);
  });

  test('learnerReadiness: the learner device (with reviews) = passProbabilityForLearner, i.e. what Home and Progress show', () => {
    const reviews = { q1: { questionId: 'q1', totalReviews: 3, correctReviews: 2 } };
    assert.deepStrictEqual(
      { ...learnerReadiness(synced, reviews, topicOf), value: undefined },
      { ...passProbabilityForLearner(synced, reviews, topicOf), value: undefined },
    );
  });

  test('learner and instructor agree once the device history is synced (Home backfills practiceStats)', () => {
    const reviews = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`x${i}`, { questionId: `x${i}`, totalReviews: 2, correctReviews: 2 }]));
    const topic = (id) => (id.startsWith('x') ? 'VehicleLoading' : undefined);
    const onDevice = learnerReadiness(synced, reviews, topic).value;
    const afterSync = { ...synced, practiceStats: mergePracticeStats(synced.practiceStats, practiceStatsFromReviews(reviews, topic)) };
    assert.strictEqual(learnerReadiness(afterSync).value, onDevice);
  });

  test('learnerReadiness: no progress history reads 0, never NaN', () => {
    assert.strictEqual(learnerReadiness({ mockTestHistory: [] }).value, 0);
  });
}

// Run: node --experimental-strip-types --test scripts/lib/seedFixtures.test.mjs
//
// UX-R A: the local seed's learner fixtures must be internally consistent,
// so every screen (Home, Daily Coach, Progress) shows agreeing numbers:
// answers, per-topic accuracy, coverage and mocks all describe the same
// learner, in the shapes the app actually reads.
import test from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { TOPIC_KEYS, practiceTotals, passProbabilityForLearner, learnerReadiness } from '../../src/readinessData.ts';

const require = createRequire(import.meta.url);
const seed = require('../../server/scripts/seed-local.js');
const here = path.dirname(fileURLToPath(import.meta.url));
const learners = seed.ACCOUNTS.filter((a) => a.progress);

test('seed topics are exactly the app topic keys', () => {
  assert.deepStrictEqual([...seed.TOPICS].sort(), [...TOPIC_KEYS].sort());
});

test('seed bank sizes match packages/content', () => {
  const dir = path.join(here, '../../../../packages/content/src/questions');
  const counts = {};
  for (const f of readdirSync(dir)) {
    for (const m of readFileSync(path.join(dir, f), 'utf8').matchAll(/topicCategory:\s*TopicCategory\.(\w+)/g)) {
      counts[m[1]] = (counts[m[1]] ?? 0) + 1;
    }
  }
  assert.deepStrictEqual(seed.BANK_SIZES, counts);
});

for (const a of learners) {
  test(`${a.email}: synced practice summary agrees with the rest of the fixture`, () => {
    const p = a.progress;
    assert.ok(p.practiceStats && typeof p.practiceStats.byTopic === 'object', 'practiceStats present (the app reads it for accuracy and coverage)');
    const totals = practiceTotals(p.practiceStats);
    assert.strictEqual(totals.answered, p.totalQuestionsAnswered, 'per-topic answers add up to totalQuestionsAnswered');
    for (const t of TOPIC_KEYS) {
      const s = p.practiceStats.byTopic[t];
      if (p.totalQuestionsAnswered === 0) { assert.strictEqual(s, undefined); continue; }
      assert.ok(s, `${t} has answers`);
      assert.ok(s.seen >= 1 && s.seen <= s.answered && s.seen <= seed.BANK_SIZES[t], `${t} seen within answers and bank`);
      assert.ok(s.correct >= 0 && s.correct <= s.answered);
      // Accuracy in the summary matches the topic score the Topic Mastery list shows (rounding only).
      assert.ok(Math.abs(Math.round((s.correct / s.answered) * 100) - p.topicScores[t]) <= Math.ceil(100 / s.answered / 2) + 1,
        `${t}: ${s.correct}/${s.answered} vs topic score ${p.topicScores[t]}`);
    }
    for (const m of p.mockTestHistory) {
      assert.strictEqual(m.total, 50);
      assert.strictEqual(m.passMark, 43);
      assert.strictEqual(m.passed, m.score >= m.passMark);
      assert.strictEqual(Object.keys(m.topicBreakdown).length, 14);
    }
    // D24: the stored figure is the shared estimate every screen shows.
    assert.strictEqual(p.readinessScore, learnerReadiness(p).value);
  });
}

test('REGRESSION: established and Pro fixtures show non-zero Practice Accuracy and Topic Coverage on a fresh device', () => {
  for (const email of ['learner-established@clearpass.local', 'learner-pro@clearpass.local']) {
    const p = seed.ACCOUNTS.find((a) => a.email === email).progress;
    const r = passProbabilityForLearner(p, {}, () => undefined); // no on-device spaced-repetition state
    assert.ok(r.breakdown.accuracyScore > 0, `${email} accuracy`);
    assert.ok(r.breakdown.coverageScore > 0, `${email} coverage`);
  }
});

test('fixture readiness values (pinned; D23 Option A readiness estimate)', () => {
  const by = Object.fromEntries(learners.map((a) => [a.email, a.progress.readinessScore]));
  assert.deepStrictEqual(
    {
      established: by['learner-established@clearpass.local'],
      pro: by['learner-pro@clearpass.local'],
      nodate: by['learner-nodate@clearpass.local'],
      newWithDate: by['learner-new-testdate@clearpass.local'],
    },
    // established: four failed mocks, so capped below Test Ready (was 70 on the
    // retired formula and 90 on the old headline).
    { established: 76, pro: 95, nodate: 28, newWithDate: 0 },
  );
});

'use strict';
// The server's readiness estimate (D23/D24). Full scenario coverage and
// parity with the app calculation: apps/mobile/scripts/lib/
// readinessEstimate.test.mjs. These cover what only the server does.
const test = require('node:test');
const assert = require('node:assert');
const { readinessEstimate, TEST_READY_THRESHOLD } = require('./readinessEstimate');

const mock = (score, daysAgo) => ({ score, passed: score >= 43, total: 50, takenAt: new Date(Date.UTC(2026, 10, 26) - daysAgo * 864e5).toISOString() });

test('recomputes from the progress: a stale stored readinessScore (older app, retired formula) is ignored', () => {
  const p = { readinessScore: 88, studyStreakDays: 9, mockTestHistory: [mock(33, 12), mock(37, 9), mock(40, 4), mock(38, 1)] };
  const r = readinessEstimate(p);
  assert.ok(r.value < TEST_READY_THRESHOLD);
  assert.strictEqual(r.gate, 'no-recent-pass');
  assert.notStrictEqual(r.value, 88);
});

test('empty, missing or malformed progress (weekly job over every row) gives 0, never NaN or a throw', () => {
  for (const p of [undefined, null, {}, { mockTestHistory: 'x', practiceStats: 5, studyStreakDays: '7' }]) {
    assert.strictEqual(readinessEstimate(p).value, 0);
  }
});

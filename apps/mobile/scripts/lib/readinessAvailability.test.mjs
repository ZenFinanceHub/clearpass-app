// Run: node --experimental-strip-types --test scripts/lib/readinessAvailability.test.mjs
import test from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { readinessAvailability, AWAITING_SYNC_TEXT } from '../../src/readinessAvailability.ts';
import { ACCOUNTS } from '../../server/scripts/seed-local.js';
const require = createRequire(import.meta.url);
const mirror = require('../../server/lib/readinessAvailability.js');

const stats = (answered) => ({ byTopic: { Alertness: { seen: 1, answered, correct: 1 } } });

test('wording is exactly the approved text', () => assert.equal(AWAITING_SYNC_TEXT, "Waiting for the learner's app to update"));

test('awaiting-sync only when answers or mocks exist but there is no practice summary', () => {
  assert.equal(readinessAvailability({ totalQuestionsAnswered: 40 }), 'awaiting-sync');
  assert.equal(readinessAvailability({ totalQuestionsAnswered: 40, practiceStats: null }), 'awaiting-sync');
  assert.equal(readinessAvailability({ totalQuestionsAnswered: 40, practiceStats: { byTopic: {} } }), 'awaiting-sync');
  assert.equal(readinessAvailability({ totalQuestionsAnswered: 40, practiceStats: stats(0) }), 'awaiting-sync');
  assert.equal(readinessAvailability({ mockTestHistory: [{ score: 30 }] }), 'awaiting-sync');
  assert.equal(readinessAvailability({ totalQuestionsAnswered: 40, practiceStats: stats(12) }), 'available');
  assert.equal(readinessAvailability({ mockTestHistory: [{ score: 30 }], practiceStats: stats(3) }), 'available');
});

test('a learner with no history is "available": the low number is true, not missing data', () => {
  for (const p of [null, undefined, {}, { totalQuestionsAnswered: 0, mockTestHistory: [] }, { totalQuestionsAnswered: null }]) {
    assert.equal(readinessAvailability(p), 'available');
  }
});

test('junk values never throw and never count as history or stats', () => {
  assert.equal(readinessAvailability({ totalQuestionsAnswered: Number.NaN, mockTestHistory: 'x' }), 'available');
  assert.equal(readinessAvailability({ totalQuestionsAnswered: 5, practiceStats: { byTopic: { A: { answered: Infinity } } } }), 'awaiting-sync');
  assert.equal(readinessAvailability({ totalQuestionsAnswered: 5, practiceStats: { byTopic: { A: null } } }), 'awaiting-sync');
});

test('PARITY: app and server mirror agree on every synthetic account, their stripped variants and generated blobs', () => {
  const same = (p) => assert.equal(readinessAvailability(p), mirror.readinessAvailability(p), JSON.stringify(p).slice(0, 120));
  assert.equal(AWAITING_SYNC_TEXT, mirror.AWAITING_SYNC_TEXT);
  for (const a of ACCOUNTS) {
    if (!a.progress) continue;
    same(a.progress);
    const { practiceStats, ...old } = a.progress; // what an older app version syncs
    same(old);
    // the synthetic fixtures all carry practiceStats, so the unchanged ones are available
    if (a.progress.totalQuestionsAnswered > 0) assert.equal(readinessAvailability(a.progress), 'available', a.email);
    if (a.progress.totalQuestionsAnswered > 0) assert.equal(readinessAvailability(old), 'awaiting-sync', a.email);
  }
  let seed = 7;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  for (let i = 0; i < 3000; i++) {
    same({
      totalQuestionsAnswered: rnd() < 0.2 ? undefined : Math.floor(rnd() * 3) === 0 ? 0 : Math.floor(rnd() * 500),
      mockTestHistory: rnd() < 0.5 ? [] : [{ score: 30 }],
      practiceStats: rnd() < 0.4 ? null : { byTopic: { A: { answered: Math.floor(rnd() * 3) } } },
    });
  }
});

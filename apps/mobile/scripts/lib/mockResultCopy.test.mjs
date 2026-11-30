// Run: node --experimental-strip-types --test scripts/lib/mockResultCopy.test.mjs
// UX-R item 9: differentiated pass / fail mock results.
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STANDARD_MOCK, QUICK_MOCK, mockOutcomeCopy, weakestMockTopics } from '../../src/mockResultCopy.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');

test('pass marks match what mock.tsx scores against: 43/50 Standard, 22/25 Quick', () => {
  assert.deepEqual({ ...STANDARD_MOCK }, { total: 50, passMark: 43 });
  assert.deepEqual({ ...QUICK_MOCK }, { total: 25, passMark: 22 });
  const src = fs.readFileSync(path.join(root, 'app/(tabs)/mock.tsx'), 'utf8');
  assert.match(src, /const TOTAL_QUESTIONS = 50;/);
  assert.match(src, /const PASS_MARK = 43;/);
  assert.match(src, /const QUICK_QUESTIONS = 25;/);
  assert.match(src, /const QUICK_PASS_MARK = 22;/);
  // and pass is still "correct >= pass mark"
  assert.match(src, /const passed = correct >= activePassMarkRef\.current;/);
});

test('pass boundary: exactly the pass mark passes, one below fails (both formats)', () => {
  assert.equal(mockOutcomeCopy({ correct: 43, total: 50, passMark: 43 }).passed, true);
  assert.equal(mockOutcomeCopy({ correct: 42, total: 50, passMark: 43 }).passed, false);
  assert.equal(mockOutcomeCopy({ correct: 22, total: 25, passMark: 22 }).passed, true);
  assert.equal(mockOutcomeCopy({ correct: 21, total: 25, passMark: 22 }).passed, false);
});

test('fail copy: supportive, shows score vs threshold and the gap; never says FAIL', () => {
  const c = mockOutcomeCopy({ correct: 15, total: 25, passMark: 22 });
  assert.equal(c.verdict, 'Not a pass yet');
  assert.equal(c.scoreLine, '15 / 25, pass mark 22');
  assert.equal(c.gapLine, '7 more correct answers to pass');
  assert.doesNotMatch(`${c.verdict} ${c.pipLine}`, /fail/i);
  assert.equal(mockOutcomeCopy({ correct: 21, total: 25, passMark: 22 }).gapLine, '1 more correct answer to pass');
  assert.match(mockOutcomeCopy({ correct: 41, total: 50, passMark: 43 }).pipLine, /So close/);
  assert.match(mockOutcomeCopy({ correct: 0, total: 25, passMark: 22 }).pipLine, /weakest topics/);
});

test('pass copy', () => {
  const c = mockOutcomeCopy({ correct: 46, total: 50, passMark: 43 });
  assert.equal(c.verdict, 'Passed');
  assert.equal(c.gapLine, '3 above the pass mark');
  assert.equal(mockOutcomeCopy({ correct: 43, total: 50, passMark: 43 }).gapLine, 'Right on the pass mark');
  assert.match(mockOutcomeCopy({ correct: 25, total: 25, passMark: 22 }).pipLine, /Full marks/);
});

test('weakest topics: lowest score first, only topics with something wrong, max 3', () => {
  const w = weakestMockTopics({
    Alertness: { correct: 4, total: 4 },
    MotorwayRules: { correct: 1, total: 4 },
    VehicleLoading: { correct: 0, total: 1 },
    Attitude: { correct: 2, total: 4 },
    RoadAndTrafficSigns: { correct: 1, total: 4 },
    SafetyMargins: { correct: 0, total: 0 },
  });
  assert.deepEqual(w.map((t) => t.key), ['VehicleLoading', 'MotorwayRules', 'RoadAndTrafficSigns']);
  assert.equal(w[1].pct, 25);
  assert.deepEqual(weakestMockTopics({ Alertness: { correct: 3, total: 3 } }), []);
  assert.equal(weakestMockTopics({ A: { correct: 0, total: 2 }, B: { correct: 0, total: 2 } }, 1).length, 1);
});

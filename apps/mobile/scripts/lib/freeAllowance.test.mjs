// Run: node --experimental-strip-types --test scripts/lib/freeAllowance.test.mjs
// UX-R item 4: the free daily practice allowance and its gating decisions.
// Pins the allowance (a pricing decision: do not change it here without
// Craig) and the rule that the last permitted question ends on its results.
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FREE_QUESTION_LIMIT,
  answeredTodayFrom,
  practiceQuestionsLeft,
  canStartPracticeSession,
  afterAnswerStep,
  isLastFreeQuestion,
  practiceAllowanceLabel,
} from '../../src/freeAllowance.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');

test('the free allowance is exactly 10 practice questions a day', () => {
  assert.equal(FREE_QUESTION_LIMIT, 10);
  // src/subscription.ts (what the app imports) re-exports this one number.
  const sub = fs.readFileSync(path.join(root, 'src/subscription.ts'), 'utf8');
  assert.match(sub, /export \{ FREE_QUESTION_LIMIT \} from '\.\/freeAllowance';/);
  assert.doesNotMatch(sub, /FREE_QUESTION_LIMIT\s*=/);
});

test('session start gate: free learners can start until 10 are used; Pro always can', () => {
  for (let n = 0; n < 10; n++) assert.equal(canStartPracticeSession(false, n), true, `answered ${n}`);
  assert.equal(canStartPracticeSession(false, 10), false);
  assert.equal(canStartPracticeSession(false, 25), false);
  assert.equal(canStartPracticeSession(true, 0), true);
  assert.equal(canStartPracticeSession(true, 500), true);
});

test('questions left: counts down to 0, never negative; null (unlimited) for Pro', () => {
  assert.equal(practiceQuestionsLeft(false, 0), 10);
  assert.equal(practiceQuestionsLeft(false, 3), 7);
  assert.equal(practiceQuestionsLeft(false, 10), 0);
  assert.equal(practiceQuestionsLeft(false, 14), 0);
  assert.equal(practiceQuestionsLeft(false, -2), 10);
  assert.equal(practiceQuestionsLeft(true, 3), null);
});

test('the 10th permitted answer leads to RESULTS (with the limit noted), never straight to a paywall', () => {
  // 10th question of a first 10-question session.
  assert.equal(afterAnswerStep({ isPro: false, answeredToday: 10, isLastInSession: true }), 'results_limit_reached');
  // Limit reached mid-session (3 answered earlier today, 7th of this session).
  assert.equal(afterAnswerStep({ isPro: false, answeredToday: 10, isLastInSession: false }), 'results_limit_reached');
  // Below the limit: normal flow.
  assert.equal(afterAnswerStep({ isPro: false, answeredToday: 9, isLastInSession: false }), 'next');
  assert.equal(afterAnswerStep({ isPro: false, answeredToday: 5, isLastInSession: true }), 'results');
  // Pro: never limited.
  assert.equal(afterAnswerStep({ isPro: true, answeredToday: 10, isLastInSession: false }), 'next');
  assert.equal(afterAnswerStep({ isPro: true, answeredToday: 40, isLastInSession: true }), 'results');
  // No step can ever be a paywall: the only outcomes are these three.
  const outcomes = new Set();
  for (const isPro of [true, false]) for (let n = 0; n <= 12; n++) for (const last of [true, false]) {
    outcomes.add(afterAnswerStep({ isPro, answeredToday: n, isLastInSession: last }));
  }
  assert.deepEqual([...outcomes].sort(), ['next', 'results', 'results_limit_reached']);
});

test('no extra question is allowed after the 10th: the gate closes exactly at 10', () => {
  // After a limit-reached session, the next start is refused...
  assert.equal(canStartPracticeSession(false, 10), false);
  // ...and the answer that reaches 10 is labelled as the last one.
  assert.equal(isLastFreeQuestion(false, 9), true);
  assert.equal(isLastFreeQuestion(false, 8), false);
  assert.equal(isLastFreeQuestion(true, 9), false);
});

test("today's count resets on a new (UTC) day exactly as practice start always did", () => {
  const p = { lastStudied: '2026-11-26T09:12:00.000Z', dailyQuestionsAnswered: 7 };
  assert.equal(answeredTodayFrom(p, '2026-11-26'), 7);
  assert.equal(answeredTodayFrom(p, '2026-11-27'), 0);
  assert.equal(answeredTodayFrom({ lastStudied: '2026-11-26T00:00:00Z' }, '2026-11-26'), 0);
  assert.equal(answeredTodayFrom(null, '2026-11-26'), 0);
});

test('allowance label shown before selection', () => {
  assert.equal(practiceAllowanceLabel(false, 0), '10 of 10 free questions left today');
  assert.equal(practiceAllowanceLabel(false, 9), '1 of 10 free questions left today');
  assert.equal(practiceAllowanceLabel(false, 10), '0 of 10 free questions left today');
  assert.equal(practiceAllowanceLabel(true, 10), null);
});

test('practice.tsx uses the shared decisions (no paywall phase reachable from Next)', () => {
  const src = fs.readFileSync(path.join(root, 'app/(tabs)/practice.tsx'), 'utf8');
  const handleNext = src.slice(src.indexOf('const handleNext = useCallback'), src.indexOf('const handleExplain'));
  assert.ok(handleNext.length > 0, 'handleNext found');
  assert.match(handleNext, /afterAnswer\(/); // practiceFlow (P0-2), the decision shared with its tests
  assert.doesNotMatch(handleNext, /setPhase\('dailyLimit'\)/);
});

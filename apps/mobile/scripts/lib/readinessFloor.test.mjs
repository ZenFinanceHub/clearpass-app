import test from 'node:test';
import assert from 'node:assert/strict';
import { LOW_READINESS_FLOOR, lowReadinessDisplay } from '../../src/readinessFloor.ts';

test('D26: below the floor the learner sees "Journey started!" with the exact estimate as secondary text', () => {
  assert.equal(LOW_READINESS_FLOOR, 10);
  assert.deepEqual(lowReadinessDisplay(1), { low: true, headline: 'Journey started!', secondary: 'Readiness estimate 1%' });
  assert.deepEqual(lowReadinessDisplay(9.4), { low: true, headline: 'Journey started!', secondary: 'Readiness estimate 9%' });
});

test('D26: at or above the floor the number is shown unchanged', () => {
  assert.deepEqual(lowReadinessDisplay(10), { low: false, headline: '10%', secondary: null });
  assert.deepEqual(lowReadinessDisplay(72), { low: false, headline: '72%', secondary: null });
});

test('D26: junk input is treated as 0, clamped, never NaN', () => {
  assert.equal(lowReadinessDisplay(NaN).secondary, 'Readiness estimate 0%');
  assert.equal(lowReadinessDisplay(250).headline, '100%');
});

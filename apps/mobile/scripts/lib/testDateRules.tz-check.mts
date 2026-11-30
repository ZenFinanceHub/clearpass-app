// Helper for testDateRules.test.mjs: run once per TZ (set by the parent).
// Exits non-zero, printing the failure, if a rule breaks in this time zone.
import assert from 'node:assert';
import { validateTestDateInput } from '../../src/testDateRules.ts';

const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min);
const cases: Array<[Date, string, boolean]> = [
  [at(2026, 11, 26, 0, 0), '26/11/2026', true],
  [at(2026, 11, 26, 23, 59), '26/11/2026', true],
  [at(2026, 11, 26, 0, 0), '25/11/2026', false],
  [at(2026, 11, 26, 23, 59), '25/11/2026', false],
  [at(2026, 11, 26, 23, 59), '27/11/2026', true],
  // UK clock change (29 March 2026, 1am) and NZ (5 April 2026, 3am).
  [at(2026, 3, 29, 0, 30), '29/03/2026', true],
  [at(2026, 3, 29, 23, 30), '28/03/2026', false],
  [at(2026, 4, 5, 23, 30), '05/04/2026', true],
];
for (const [now, input, ok] of cases) {
  const r = validateTestDateInput(input, now);
  assert.strictEqual(r.error === null, ok, `${process.env.TZ} now=${now.toString()} input=${input} -> ${r.error}`);
}
console.log('ok');

// Run: node --experimental-strip-types --test scripts/lib/testDateRules.test.mjs
//
// D25: one test-date validation for onboarding, /auth/testdate and the Home
// editors (src/testDateRules.ts). Past dates are rejected, today and future
// dates (up to two years) are accepted, compared by the learner's LOCAL
// calendar day, including just after midnight and just before it, in time
// zones either side of UTC and across the clock change.
import test from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseDdMmYyyy, testDateError, validateTestDateInput } from '../../src/testDateRules.ts';

const at = (y, m, d, h = 12, min = 0) => new Date(y, m - 1, d, h, min);

test('past dates are rejected with the date-of-birth hint, worded for the screen', () => {
  const now = at(2026, 11, 26);
  const r = validateTestDateInput('25/11/2026', now, 'tap "Skip for now"');
  assert.strictEqual(r.iso, null);
  assert.match(r.error, /has passed/);
  assert.match(r.error, /Skip for now/);
  assert.match(validateTestDateInput('01/01/2020', now).error, /I don’t have a date yet/, 'default hint unchanged for /auth/testdate');
});

test('today and future dates are accepted; more than two years ahead is not', () => {
  const now = at(2026, 11, 26);
  assert.strictEqual(validateTestDateInput('26/11/2026', now).error, null, 'today');
  assert.strictEqual(validateTestDateInput('27/11/2026', now).error, null, 'tomorrow');
  assert.strictEqual(validateTestDateInput('26/11/2028', now).error, null, 'exactly two years');
  assert.match(validateTestDateInput('27/11/2028', now).error, /2 years/);
});

test('format and impossible dates', () => {
  const now = at(2026, 11, 26);
  for (const bad of ['', '26-11-2026', '99/99/9999', '31/04/2027', '29/02/2027', '00/12/2026', '1/12/2026']) {
    assert.strictEqual(validateTestDateInput(bad, now).error, 'Enter a valid date in DD/MM/YYYY format', bad);
  }
  assert.notStrictEqual(parseDdMmYyyy('29/02/2028'), null, 'leap day');
  assert.strictEqual(validateTestDateInput('  27/11/2026 ', now).error, null, 'surrounding spaces');
});

test('local midnight boundaries: today is valid from 00:00 to 23:59, yesterday never', () => {
  for (const [h, min] of [[0, 0], [0, 1], [23, 59]]) {
    const now = at(2026, 11, 26, h, min);
    assert.strictEqual(validateTestDateInput('26/11/2026', now).error, null, `today at ${h}:${min}`);
    assert.match(validateTestDateInput('25/11/2026', now).error, /has passed/, `yesterday at ${h}:${min}`);
  }
});

test('the same rules hold in time zones either side of UTC and across the clock change', () => {
  const script = fileURLToPath(new URL('./testDateRules.tz-check.mts', import.meta.url));
  for (const tz of ['Europe/London', 'Pacific/Auckland', 'America/Los_Angeles', 'Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
    const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', script], { env: { ...process.env, TZ: tz }, encoding: 'utf8' });
    assert.strictEqual(r.status, 0, `${tz}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /ok/, tz);
  }
});

test('an existing saved date that has since passed is still readable and replaceable (not re-validated on load)', () => {
  // A learner who saved 10/11/2026 opens the app on 26/11/2026: the stored
  // ISO is past, but only NEW input is validated, so a new future date saves.
  const now = at(2026, 11, 26);
  const stored = at(2026, 11, 10, 0).toISOString();
  assert.match(testDateError(stored, now), /has passed/);
  assert.strictEqual(validateTestDateInput('10/12/2026', now).error, null);
});

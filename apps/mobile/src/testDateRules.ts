/**
 * Sanity rules for the theory test date a learner types in during onboarding.
 * A past date (we've seen 1973, almost certainly a date of birth) breaks the
 * countdown, the reminders and the urgency copy, so it's rejected with a
 * message that says what we're asking for.
 */

export const MAX_YEARS_AHEAD = 2;

/** The way out each screen offers when the learner has no date yet. */
const DEFAULT_SKIP_HINT = 'tap "I don’t have a date yet"';

/** DD/MM/YYYY (the learner's local calendar day) -> ISO of local midnight, or null if not a real date. */
export function parseDdMmYyyy(input: string): string | null {
  const m = input.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return null;
  const day = parseInt(m[1]!, 10);
  const month = parseInt(m[2]!, 10) - 1;
  const year = parseInt(m[3]!, 10);
  const d = new Date(year, month, day);
  if (isNaN(d.getTime()) || d.getMonth() !== month || d.getDate() !== day) return null;
  return d.toISOString();
}

/** Returns an error message, or null if the date is acceptable. Compared by local calendar day: today is allowed. */
export function testDateError(isoDate: string, now: Date, skipHint: string = DEFAULT_SKIP_HINT): string | null {
  const d = new Date(isoDate);
  if (isNaN(d.getTime())) return 'Enter a valid date in DD/MM/YYYY format';
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  if (day < today) {
    return `That date has passed. Enter the date of your theory test (not your date of birth), or ${skipHint}.`;
  }
  const latest = new Date(today.getFullYear() + MAX_YEARS_AHEAD, today.getMonth(), today.getDate());
  if (day > latest) return `That’s more than 2 years away. Check the year, or ${skipHint}.`;
  return null;
}

/**
 * One validation for every test-date input (D25): /auth/testdate,
 * onboarding and the Home date editors. The typed DD/MM/YYYY must be a real
 * date, not in the past (today is fine) and at most two years ahead.
 */
export function validateTestDateInput(input: string, now: Date, skipHint?: string): { iso: string; error: null } | { iso: null; error: string } {
  const iso = parseDdMmYyyy(input.trim());
  if (!iso) return { iso: null, error: 'Enter a valid date in DD/MM/YYYY format' };
  const error = testDateError(iso, now, skipHint);
  return error ? { iso: null, error } : { iso, error: null };
}

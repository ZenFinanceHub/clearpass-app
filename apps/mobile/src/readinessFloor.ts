/**
 * D26: below this readiness the LEARNER headline reads "Journey started!" with
 * "Readiness estimate N%" as secondary text (Home, the gauge, the Progress
 * card). The calculation is unchanged and instructor views keep the exact
 * number. Dependency-free so plain-Node tests can import it.
 */
export const LOW_READINESS_FLOOR = 10;

export function lowReadinessDisplay(value: number): { low: boolean; headline: string; secondary: string | null } {
  const v = Math.round(Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0)));
  if (v < LOW_READINESS_FLOOR) return { low: true, headline: 'Journey started!', secondary: `Readiness estimate ${v}%` };
  return { low: false, headline: `${v}%`, secondary: null };
}

/**
 * The free plan's daily practice allowance and the gating decisions built on
 * it. PURE: no imports, so plain Node tests it
 * (scripts/lib/freeAllowance.test.mjs pins the number and the rules).
 *
 * The allowance itself is unchanged: 10 practice questions a day on the free
 * plan, counted in UserProgress.dailyQuestionsAnswered and reset on a new
 * day; Pro is unlimited. What this module fixes is WHEN the learner is told:
 * a question they were allowed to answer always ends on its results screen
 * (score, breakdown, explanations); the upgrade message comes on that results
 * screen and again when they try to start the next, locked, session.
 */

/** Free practice questions per day. Changing this is a pricing decision. */
export const FREE_QUESTION_LIMIT = 10;

/**
 * Today's count exactly as practice.tsx startSession has always read it: the
 * stored count, reset to 0 when lastStudied is not today (UTC date of the ISO
 * strings, unchanged).
 */
export function answeredTodayFrom(
  progress: { lastStudied?: string | null; dailyQuestionsAnswered?: number | null } | null | undefined,
  todayIsoDate: string,
): number {
  if (!progress) return 0;
  const last = (progress.lastStudied ?? '').split('T')[0];
  if (last !== todayIsoDate) return 0;
  return progress.dailyQuestionsAnswered ?? 0;
}

/** Questions left today, or null for unlimited (Pro). Never negative. */
export function practiceQuestionsLeft(isPro: boolean, answeredToday: number): number | null {
  if (isPro) return null;
  return Math.max(0, FREE_QUESTION_LIMIT - Math.max(0, answeredToday));
}

/** Gate at session start: may a new practice session begin? */
export function canStartPracticeSession(isPro: boolean, answeredToday: number): boolean {
  return practiceQuestionsLeft(isPro, answeredToday) !== 0;
}

export type AfterAnswerStep =
  /** More questions in this session, allowance left: show the next one. */
  | 'next'
  /** Session finished normally: results. */
  | 'results'
  /** The answer just given used the last free question: results first, then upgrade messaging on them. */
  | 'results_limit_reached';

/**
 * What "Next" does after an answered question. `answeredToday` already
 * includes the question just answered. Before the fix the limit case
 * replaced the results screen with a paywall; it is now always results.
 */
export function afterAnswerStep(opts: { isPro: boolean; answeredToday: number; isLastInSession: boolean }): AfterAnswerStep {
  if (!opts.isPro && opts.answeredToday >= FREE_QUESTION_LIMIT) return 'results_limit_reached';
  return opts.isLastInSession ? 'results' : 'next';
}

/** True when the answer on screen is the learner's last free one today (labels "Next" as "See Results"). */
export function isLastFreeQuestion(isPro: boolean, answeredBeforeThis: number): boolean {
  return !isPro && answeredBeforeThis + 1 >= FREE_QUESTION_LIMIT;
}

/** e.g. "7 of 10 free questions left today"; null for Pro. */
export function practiceAllowanceLabel(isPro: boolean, answeredToday: number): string | null {
  const left = practiceQuestionsLeft(isPro, answeredToday);
  if (left === null) return null;
  return `${left} of ${FREE_QUESTION_LIMIT} free questions left today`;
}

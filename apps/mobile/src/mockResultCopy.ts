/**
 * Mock test results (UX-R item 9): what the result screen says for a pass and
 * for a fail. PURE: no imports, so plain Node tests it
 * (scripts/lib/mockResultCopy.test.mjs).
 *
 * Pass marks are the DVSA ones app/(tabs)/mock.tsx scores against (and the
 * test pins): Standard 43/50, Quick 22/25. Nothing here changes scoring;
 * it only words the outcome and picks the topics to revise next.
 */

export const STANDARD_MOCK = { total: 50, passMark: 43 } as const;
export const QUICK_MOCK = { total: 25, passMark: 22 } as const;

export type TopicTallies = Record<string, { correct: number; total: number }>;

export interface WeakTopic {
  key: string;
  correct: number;
  total: number;
  pct: number;
}

/**
 * The topics to revise first: those with any question wrong, lowest score
 * first (ties: more questions wrong first, then key order). Up to `max`.
 */
export function weakestMockTopics(byTopic: TopicTallies, max = 3): WeakTopic[] {
  return Object.entries(byTopic)
    .filter(([, t]) => t.total > 0 && t.correct < t.total)
    .map(([key, t]) => ({ key, correct: t.correct, total: t.total, pct: Math.round((t.correct / t.total) * 100) }))
    .sort((a, b) => a.pct - b.pct || (b.total - b.correct) - (a.total - a.correct) || a.key.localeCompare(b.key))
    .slice(0, max);
}

export interface MockOutcomeCopy {
  passed: boolean;
  /** Big verdict: "Passed" / "Not a pass yet". */
  verdict: string;
  /** Pip's line under the score. Supportive on a fail, never "FAIL". */
  pipLine: string;
  /** e.g. "38 / 50, pass mark 43" */
  scoreLine: string;
  /** How far from the pass mark: "5 more correct answers to pass" (fail), "3 above the pass mark" (pass). */
  gapLine: string;
}

export function mockOutcomeCopy(r: { correct: number; total: number; passMark: number }): MockOutcomeCopy {
  const passed = r.correct >= r.passMark;
  const scoreLine = `${r.correct} / ${r.total}, pass mark ${r.passMark}`;
  if (passed) {
    const over = r.correct - r.passMark;
    return {
      passed,
      verdict: 'Passed',
      pipLine: r.correct === r.total
        ? 'Full marks. That is test-ready.'
        : 'That is a pass. Keep it up and you will walk in ready.',
      scoreLine,
      gapLine: over === 0 ? 'Right on the pass mark' : `${over} above the pass mark`,
    };
  }
  const short = r.passMark - r.correct;
  const pct = r.total > 0 ? r.correct / r.total : 0;
  const pipLine =
    short <= 3
      ? 'So close. A little focused revision and you will be over the line.'
      : pct >= 0.6
        ? 'Not a pass yet, but you are on your way. Let’s close the gap together.'
        : 'Every mock shows you exactly what to work on. Let’s start with your weakest topics.';
  return {
    passed,
    verdict: 'Not a pass yet',
    pipLine,
    scoreLine,
    gapLine: `${short} more correct answer${short === 1 ? '' : 's'} to pass`,
  };
}

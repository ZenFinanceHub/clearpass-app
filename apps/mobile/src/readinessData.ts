/**
 * Shared readiness data (UX-R workstream A). PURE: no React Native, no
 * storage, no network and no runtime @clearpass/core import, so plain Node
 * tests it (scripts/lib/readinessData.test.mjs).
 *
 * Why this exists: the pass probability's "Practice Accuracy" and "Topic
 * Coverage" used to be computed ONLY from the spaced-repetition state
 * ('@clearpass/spaced_repetition_state'), which lives in device storage, is
 * never synced, and is wiped on sign-out (USER_SPECIFIC_KEYS). On a new
 * device, a new browser or after signing out and back in, both read 0% while
 * the synced progress (user_progress.progress) still showed hundreds of
 * answers and per-topic mastery, so Home and Progress disagreed with
 * themselves.
 *
 * Now a per-topic summary of the same data, `progress.practiceStats`, travels
 * with the synced progress blob, and the pass probability reads the MERGE of
 * that summary and the device's spaced-repetition state.
 *
 * D23/D24 (2026-11-26): the readiness estimate is Option A of
 * docs/clearpass-2.0/09-readiness-accuracy.md and is the ONE readiness
 * figure (learnerReadiness). The old @clearpass/core calculateReadiness score
 * is no longer shown or stored anywhere.
 */
import type { PracticeStats, TopicPracticeStat } from '@clearpass/core';

export type { PracticeStats, TopicPracticeStat };

/** The 14 DVSA topic keys (TopicCategory values; a string list so Node can test this file). */
export const TOPIC_KEYS = [
  'Alertness', 'Attitude', 'SafetyAndYourVehicle', 'SafetyMargins',
  'HazardAwareness', 'VulnerableRoadUsers', 'OtherTypes', 'VehicleHandling',
  'MotorwayRules', 'RulesOfTheRoad', 'RoadAndTrafficSigns',
  'DocumentsAndRegulations', 'AccidentsAndEmergencies', 'VehicleLoading',
] as const;

/** Bucket for reviewed questions that are no longer in the question bank (counted in totals, never in coverage). */
export const OTHER_TOPIC = '_other';

/**
 * Readiness estimate constants (D23, Option A, approved 2026-11-26). The
 * weights (0.4 / 0.3 / 0.2 / 0.1), the 95 maximum and the 80 Test Ready
 * threshold are unchanged from the original pass-probability formula.
 */
export const MOCK_PASS_PCT = 86;          // 43/50, the DVSA pass mark
const SCORE_BASELINE_PCT = 50;            // mock and accuracy score 0 at 50%, not 0%
const ACCURACY_TARGET_PCT = 75;
const ACCURACY_VOLUME_QUESTIONS = 50;
const COVERAGE_MIN_QUESTIONS = 10;
const COVERAGE_TOPICS = 14;
export const READINESS_MAX = 95;
/** No completed mock yet: at most this. */
export const READINESS_CAP_NO_MOCK = 60;
/** No pass in the last three completed mocks: at most this, just under Test Ready. */
export const READINESS_CAP_NO_RECENT_PASS = 79;
/** Test Ready achievement and "ready" wording: this or higher (unchanged). */
export const TEST_READY_THRESHOLD = 80;
const RECENT_MOCKS = 3;

export interface ReviewLike { questionId: string; totalReviews: number; correctReviews: number }

const emptyStat = (): TopicPracticeStat => ({ seen: 0, answered: 0, correct: 0 });

/** Summarises the spaced-repetition reviews per topic: distinct questions, answers, correct answers. */
export function practiceStatsFromReviews(
  reviews: Record<string, ReviewLike> | ReadonlyArray<ReviewLike> | null | undefined,
  topicOf: (questionId: string) => string | undefined,
): PracticeStats {
  const list = !reviews ? [] : Array.isArray(reviews) ? reviews : Object.values(reviews as Record<string, ReviewLike>);
  const byTopic: Record<string, TopicPracticeStat> = {};
  for (const r of list as ReadonlyArray<ReviewLike>) {
    const t = topicOf(r.questionId) ?? OTHER_TOPIC;
    const s = byTopic[t] ?? (byTopic[t] = emptyStat());
    s.seen += 1;
    s.answered += r.totalReviews;
    s.correct += r.correctReviews;
  }
  return { byTopic };
}

function cleanStat(s: Partial<TopicPracticeStat> | undefined): TopicPracticeStat {
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
  const answered = n(s?.answered);
  const correct = Math.min(n(s?.correct), answered);
  const seen = Math.min(n(s?.seen), answered);
  return { seen, answered, correct };
}

/**
 * Merges two summaries of the same learner's history (synced and on-device).
 * Per topic the source with more answers wins (both count the same answers,
 * one may just be missing some), and distinct questions seen is the larger
 * of the two. Never sums: that would double count.
 */
export function mergePracticeStats(a?: PracticeStats | null, b?: PracticeStats | null): PracticeStats {
  const byTopic: Record<string, TopicPracticeStat> = {};
  const keys = new Set([...Object.keys(a?.byTopic ?? {}), ...Object.keys(b?.byTopic ?? {})]);
  for (const k of keys) {
    const x = cleanStat(a?.byTopic?.[k]);
    const y = cleanStat(b?.byTopic?.[k]);
    const win = y.answered > x.answered || (y.answered === x.answered && y.correct > x.correct) ? y : x;
    byTopic[k] = { seen: Math.min(Math.max(x.seen, y.seen), win.answered), answered: win.answered, correct: win.correct };
  }
  return { byTopic };
}

/** Adds one finished session's answers (seen is left to the on-device merge). */
export function addSessionToPracticeStats(
  stats: PracticeStats | null | undefined,
  answers: ReadonlyArray<{ topic: string; correct: boolean }>,
): PracticeStats {
  const merged = mergePracticeStats(stats, null);
  for (const a of answers) {
    const s = merged.byTopic[a.topic] ?? (merged.byTopic[a.topic] = emptyStat());
    s.answered += 1;
    if (a.correct) s.correct += 1;
  }
  return merged;
}

export function practiceTotals(stats: PracticeStats | null | undefined): TopicPracticeStat {
  const t = emptyStat();
  for (const s of Object.values(stats?.byTopic ?? {})) {
    const c = cleanStat(s);
    t.seen += c.seen; t.answered += c.answered; t.correct += c.correct;
  }
  return t;
}

/** True when `next` holds information `prev` doesn't (so it's worth saving). */
export function practiceStatsChanged(prev: PracticeStats | null | undefined, next: PracticeStats): boolean {
  const keys = new Set([...Object.keys(prev?.byTopic ?? {}), ...Object.keys(next.byTopic)]);
  for (const k of keys) {
    const p = cleanStat(prev?.byTopic?.[k]);
    const n = cleanStat(next.byTopic[k]);
    if (p.seen !== n.seen || p.answered !== n.answered || p.correct !== n.correct) return true;
  }
  return false;
}

// ─── Pass probability ────────────────────────────────────────────────────────

export interface PassProbabilityBreakdown {
  mockScore: number;
  accuracyScore: number;
  coverageScore: number;
  consistencyScore: number;
}

/** Which cap, if any, limited the estimate (D23). */
export type ReadinessGate = 'none' | 'no-mock' | 'no-recent-pass';

export interface PassProbabilityCore {
  /** The readiness estimate, 0–95. Not a statistically validated probability of passing. */
  probability: number;
  breakdown: PassProbabilityBreakdown;
  weakestArea: string;
  recommendation: string;
  gate: ReadinessGate;
}

/** A mock history entry as stored (older entries lack total, passMark and sometimes passed). */
export interface MockLike {
  score: number;
  takenAt: string;
  passed?: boolean;
  total?: number;
  passMark?: number;
}

export interface PassProbabilityProgress {
  mockTestHistory?: ReadonlyArray<MockLike> | null;
  studyStreakDays?: number | null;
}

interface CompletedMock { pct: number; passed: boolean; at: number; order: number }

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * The learner's completed mocks, newest first. A mock is only recorded once
 * it is submitted (an abandoned test is never saved), so every valid entry is
 * a completed mock. Entries with no usable score are ignored. A missing total
 * means the original 50-question mock; a missing `passed` is derived from the
 * pass mark. Entries with an unreadable date sort as the oldest.
 */
export function completedMocks(history: ReadonlyArray<MockLike> | null | undefined): CompletedMock[] {
  const out: CompletedMock[] = [];
  (Array.isArray(history) ? history : []).forEach((m, order) => {
    if (!m || !finite(m.score)) return;
    const total = finite(m.total) && m.total > 0 ? m.total : 50;
    if (m.score < 0 || m.score > total) return;
    const pct = (m.score / total) * 100;
    const at = Date.parse(m.takenAt);
    out.push({ pct, passed: typeof m.passed === 'boolean' ? m.passed : pct >= MOCK_PASS_PCT, at: Number.isFinite(at) ? at : -Infinity, order });
  });
  return out.sort((a, b) => (b.at - a.at) || (b.order - a.order));
}

/**
 * THE readiness estimate (D23, Option A). Weights unchanged:
 *   0.4 × mock: last 3 completed mocks, newest counted twice, scored from 50%
 *         (0) to the 86% pass mark (100)
 *   0.3 × accuracy: correct/answered scored from 50% (0) to 75% (100),
 *         × distinct questions seen / 50 (max 1)
 *   0.2 × coverage: topics with 10+ distinct questions, of 14
 *   0.1 × streak: 7+ days 100, 3+ days 50
 * then capped: 60 with no completed mock, 79 with no pass in the last three
 * completed mocks, 95 always. Practice data comes from `stats`
 * (progress.practiceStats, merged with the device's reviews when present).
 * Missing or malformed values count as no data, never as NaN.
 */
export function passProbabilityFromStats(progress: PassProbabilityProgress | null | undefined, stats: PracticeStats | null | undefined): PassProbabilityCore {
  const recent = completedMocks(progress?.mockTestHistory).slice(0, RECENT_MOCKS);
  let mockScore = 0;
  if (recent.length > 0) {
    let weightedSum = 0;
    let totalWeight = 0;
    recent.forEach((r, i) => {
      const w = i === 0 ? 2 : 1;
      weightedSum += r.pct * w;
      totalWeight += w;
    });
    const avg = weightedSum / totalWeight;
    mockScore = Math.round(clamp(((avg - SCORE_BASELINE_PCT) / (MOCK_PASS_PCT - SCORE_BASELINE_PCT)) * 100, 0, 100));
  }

  const totals = practiceTotals(stats);
  let accuracyScore = 0;
  if (totals.seen > 0 && totals.answered > 0) {
    const accuracyPct = (totals.correct / totals.answered) * 100;
    const scaled = clamp(((accuracyPct - SCORE_BASELINE_PCT) / (ACCURACY_TARGET_PCT - SCORE_BASELINE_PCT)) * 100, 0, 100);
    const volumeFactor = Math.min(1, totals.seen / ACCURACY_VOLUME_QUESTIONS);
    accuracyScore = Math.round(scaled * volumeFactor);
  }

  const covered = TOPIC_KEYS.filter((t) => cleanStat(stats?.byTopic?.[t]).seen >= COVERAGE_MIN_QUESTIONS).length;
  const coverageScore = Math.round((covered / COVERAGE_TOPICS) * 100);

  const streak = finite(progress?.studyStreakDays) ? progress!.studyStreakDays! : 0;
  const consistencyScore = streak >= 7 ? 100 : streak >= 3 ? 50 : 0;

  const raw = Math.round(0.4 * mockScore + 0.3 * accuracyScore + 0.2 * coverageScore + 0.1 * consistencyScore);
  const gate: ReadinessGate = recent.length === 0 ? 'no-mock' : !recent.some((r) => r.passed) ? 'no-recent-pass' : 'none';
  const cap = gate === 'no-mock' ? READINESS_CAP_NO_MOCK : gate === 'no-recent-pass' ? READINESS_CAP_NO_RECENT_PASS : READINESS_MAX;
  const probability = clamp(Math.min(raw, cap), 0, READINESS_MAX);

  const breakdown = { mockScore, accuracyScore, coverageScore, consistencyScore };
  const keys = Object.keys(breakdown) as (keyof PassProbabilityBreakdown)[];
  const weakestKey = keys.reduce((a, b) => (breakdown[a] <= breakdown[b] ? a : b));
  const areaLabels: Record<keyof PassProbabilityBreakdown, string> = {
    mockScore: 'Mock Tests',
    accuracyScore: 'Practice Accuracy',
    coverageScore: 'Topic Coverage',
    consistencyScore: 'Study Streak',
  };
  const recommendations: Record<keyof PassProbabilityBreakdown, string> = {
    mockScore: 'Take a full mock test to improve your readiness estimate',
    accuracyScore: 'Review weak questions with spaced repetition sessions',
    coverageScore: 'Practice questions from untouched topic areas',
    consistencyScore: 'Study daily to build your streak and retention',
  };
  // A cap that is actually holding the estimate down is the thing to work on.
  if (gate !== 'none' && raw > cap) {
    return {
      probability, breakdown, gate,
      weakestArea: areaLabels.mockScore,
      recommendation: gate === 'no-mock'
        ? 'Take a full mock test to see how ready you are'
        : 'Pass a mock test to reach Test Ready',
    };
  }
  return { probability, breakdown, gate, weakestArea: areaLabels[weakestKey], recommendation: recommendations[weakestKey] };
}

/**
 * The readiness estimate every screen shows: the formula above over the merge
 * of the synced summary (progress.practiceStats) and this device's
 * spaced-repetition reviews.
 */
export function passProbabilityForLearner(
  progress: PassProbabilityProgress & { practiceStats?: PracticeStats | null },
  reviews: Record<string, ReviewLike> | ReadonlyArray<ReviewLike> | null | undefined,
  topicOf: (questionId: string) => string | undefined,
): PassProbabilityCore {
  return passProbabilityFromStats(progress, mergePracticeStats(progress.practiceStats, practiceStatsFromReviews(reviews, topicOf)));
}

/**
 * Clamps and rounds a readiness figure for display: the computed estimate
 * when there is one, else the fallback.
 */
export function headlineReadiness(passProbability: number | null | undefined, readinessScore: number): number {
  const v = finite(passProbability) ? passProbability : finite(readinessScore) ? readinessScore : 0;
  return Math.round(Math.max(0, Math.min(100, v)));
}

/**
 * THE readiness estimate for a learner (UX-R round 2 Task 2; D23/D24): the
 * single calculation every surface uses. Learner: Home, Road to Test Ready,
 * Progress (card, rank pill, goal bar). Instructor: dashboard card and pupil
 * detail. Plus the stored `readinessScore` (which the Test Ready achievement,
 * the countdown notification and the leaderboard view read) and, through the
 * mirrored server/lib/readinessEstimate.js (parity-tested), the server emails.
 *
 * It is passProbabilityFromStats over the synced per-topic summary
 * (progress.practiceStats), merged with this device's spaced-repetition
 * reviews when the caller has them (the learner's own device). The
 * instructor and the server have no device state: the learner's Home uploads
 * any device-only history into practiceStats (syncPracticeStatsFromDevice),
 * so all of them converge on the same value.
 */
export function learnerReadiness(
  progress: (PassProbabilityProgress & { practiceStats?: PracticeStats | null }) | null | undefined,
  reviews?: Record<string, ReviewLike> | ReadonlyArray<ReviewLike> | null,
  topicOf?: (questionId: string) => string | undefined,
): PassProbabilityCore & { value: number } {
  const p = progress ?? {};
  const core = reviews && topicOf
    ? passProbabilityForLearner(p, reviews, topicOf)
    : passProbabilityFromStats(p, p.practiceStats ?? null);
  return { ...core, value: headlineReadiness(core.probability, 0) };
}

/** True at or above the unchanged Test Ready threshold (80). */
export function isTestReady(value: number | null | undefined): boolean {
  return finite(value) && value >= TEST_READY_THRESHOLD;
}

/**
 * `progress` with `readinessScore` set to the current shared estimate (from
 * the synced data only, so every device and the server agree). Used wherever
 * progress is saved or loaded, so the stored figure is never left on the old
 * formula and the Test Ready achievement is judged on the shared estimate.
 * Returns the same object when the stored figure is already current.
 */
export function withCurrentReadiness<T extends PassProbabilityProgress & { practiceStats?: PracticeStats | null; readinessScore?: number }>(progress: T): T {
  const value = learnerReadiness(progress).value;
  return progress.readinessScore === value ? progress : { ...progress, readinessScore: value };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Progress "Target: Pass by" date: the learner's own test date when set and
 * not yet past (local day), else the previous default of eight weeks from
 * now. It used to ignore the test date entirely, so a learner testing in
 * 14 days read a target eight weeks out.
 */
export function goalDate(testDate: string | null | undefined, now: Date): string {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const set = testDate ? new Date(testDate) : null;
  const useSet = !!set && !Number.isNaN(set.getTime())
    && new Date(set.getFullYear(), set.getMonth(), set.getDate()).getTime() >= today.getTime();
  const d = useSet ? set! : new Date(today.getTime() + 56 * 86_400_000);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/**
 * Test countdown notification text (D24): the shared readiness estimate,
 * called an estimate, never a promise of passing.
 */
export function countdownBody(readinessPct: number): string {
  const pct = headlineReadiness(readinessPct, 0);
  return `Your readiness estimate is ${pct}%. Keep practising, you've got this!`;
}

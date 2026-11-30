import { describe, expect, test } from 'vitest';
import { calculateReadiness } from './calculateReadiness';
import { TopicCategory } from './types/TopicCategory';
import type { UserProgress } from './types/UserProgress';

// UX-R A: pins the readiness score (weights and thresholds unchanged) on
// realistic learners matching the local seed fixtures
// (apps/mobile/server/scripts/seed-local.js; the same values are pinned in
// apps/mobile/scripts/lib/seedFixtures.test.mjs).

const TOPICS = Object.values(TopicCategory);
const scores = (level: number, overrides: Partial<Record<TopicCategory, number>> = {}) =>
  ({ ...Object.fromEntries(TOPICS.map((t, i) => [t, Math.max(0, Math.min(100, level + ((i * 7) % 21) - 10))])), ...overrides }) as Record<TopicCategory, number>;
const mocks = (list: number[]) =>
  list.map((score, i) => ({ id: `m${i}`, score, passed: score >= 43, takenAt: new Date(2026, 10, 1 + i).toISOString(), timeTakenSeconds: 2400, topicBreakdown: {} as Record<TopicCategory, number> }));

function learner(topicScores: Record<TopicCategory, number>, answered: number, mockScores: number[]): UserProgress {
  return {
    userId: 'u', topicScores, totalQuestionsAnswered: answered, mockTestHistory: mocks(mockScores), readinessScore: 0,
    lastStudied: '', studyStreakDays: 0, xp: 0, achievements: [], dailyChallenge: null, testDate: null,
    battleModeHistory: [], isPro: false, proExpiresAt: null, dailyQuestionsAnswered: 0, hazardPerceptionHistory: [],
  };
}

describe('calculateReadiness on realistic learners', () => {
  test('established: weak in four topics, failing mocks -> 70, not ready to book', () => {
    const r = calculateReadiness(learner(scores(74, {
      [TopicCategory.MotorwayRules]: 38, [TopicCategory.VehicleLoading]: 45,
      [TopicCategory.DocumentsAndRegulations]: 52, [TopicCategory.RoadAndTrafficSigns]: 61,
    }), 410, [33, 37, 40, 38]));
    expect(r.score).toBe(70);
    expect(r.readyToBook).toBe(false);
    expect(r.weakTopics).toContain(TopicCategory.MotorwayRules);
    expect(r.estimatedDaysToReady).toBe(5);
  });

  test('pro: strong topics, passing mocks, 560 answers -> 84, ready to book', () => {
    const r = calculateReadiness(learner(scores(80), 560, [41, 44, 46]));
    expect(r.score).toBe(84);
    expect(r.readyToBook).toBe(true);
    expect(r.estimatedDaysToReady).toBe(0);
  });

  test('no test date: 160 answers, one failed mock -> 54', () => {
    expect(calculateReadiness(learner(scores(58), 160, [31])).score).toBe(54);
  });

  test('new learner: nothing answered -> 0, every topic weak', () => {
    const r = calculateReadiness(learner(scores(0, Object.fromEntries(TOPICS.map((t) => [t, 0]))), 0, []));
    expect(r.score).toBe(0);
    expect(r.weakTopics).toHaveLength(14);
  });
});

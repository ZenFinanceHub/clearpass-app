import { describe, expect, test } from 'vitest';
import { ACHIEVEMENTS, checkAchievements } from './achievements';
import { TopicCategory } from './types/TopicCategory';
import type { UserProgress } from './types/UserProgress';

// D24 (2026-11-26): Test Ready is judged on the shared readiness estimate,
// which the app writes into progress.readinessScore before every check
// (apps/mobile src/storage.ts reconcileAchievements, mock and practice).
// The estimate can now FALL (Option A caps it at 79 with no recent pass),
// so these pin that an earned achievement is never revoked and its XP is
// never paid twice, however the figure moves.

const TOPICS = Object.values(TopicCategory);
const base = (readinessScore: number, achievements: string[] = [], xp = 0): UserProgress => ({
  userId: 'u', topicScores: Object.fromEntries(TOPICS.map((t) => [t, 0])) as Record<TopicCategory, number>,
  totalQuestionsAnswered: 0, mockTestHistory: [], readinessScore, lastStudied: '', studyStreakDays: 0, xp,
  achievements, dailyChallenge: null, testDate: null, battleModeHistory: [], isPro: false, proExpiresAt: null,
  dailyQuestionsAnswered: 0, hazardPerceptionHistory: [],
});
const TEST_READY_XP = ACHIEVEMENTS.find((a) => a.id === 'test_ready')!.xpReward;

describe('Test Ready achievement under the shared readiness estimate', () => {
  test('threshold unchanged: 79 does not unlock it, 80 does', () => {
    expect(checkAchievements(base(79)).newAchievements.map((a) => a.id)).not.toContain('test_ready');
    expect(checkAchievements(base(80)).newAchievements.map((a) => a.id)).toContain('test_ready');
  });

  test('historical: earned earlier, the estimate falls to 62 - the achievement stays, nothing is awarded', () => {
    const r = checkAchievements(base(62, ['test_ready'], 500));
    expect(r.updatedProgress.achievements).toContain('test_ready');
    expect(r.newAchievements).toEqual([]);
    expect(r.updatedProgress.xp).toBe(500);
  });

  test('no duplicate XP: falling below 80 and rising back above it awards the XP once only', () => {
    let p = checkAchievements(base(85)).updatedProgress;
    expect(p.xp).toBe(TEST_READY_XP);
    p = checkAchievements({ ...p, readinessScore: 70 }).updatedProgress;
    const again = checkAchievements({ ...p, readinessScore: 90 });
    expect(again.newAchievements).toEqual([]);
    expect(again.updatedProgress.xp).toBe(TEST_READY_XP);
    expect(again.updatedProgress.achievements.filter((a) => a === 'test_ready')).toHaveLength(1);
  });

  test('checking the same progress repeatedly (every load) is idempotent', () => {
    const once = checkAchievements(base(88)).updatedProgress;
    const twice = checkAchievements(once);
    expect(twice.newAchievements).toEqual([]);
    expect(twice.updatedProgress).toEqual(once);
  });
});

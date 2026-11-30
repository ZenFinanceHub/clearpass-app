import { TopicCategory } from './TopicCategory';
import { MockTestResult } from './MockTestResult';
import { DailyChallenge } from './DailyChallenge';
import { HazardSessionResult } from './HazardClip';

/** Answers in one topic: distinct questions, answers given, answers correct. */
export interface TopicPracticeStat {
  seen: number;
  answered: number;
  correct: number;
}

/**
 * Synced per-topic practice summary (UX-R A). Mirrors the on-device
 * spaced-repetition state so pass-probability accuracy and coverage survive
 * a new device or sign-out. Keyed by TopicCategory, plus '_other' for
 * questions no longer in the bank. Optional: absent on older progress.
 */
export interface PracticeStats {
  byTopic: Record<string, TopicPracticeStat>;
}

export interface UserProgress {
  userId: string;
  topicScores: Record<TopicCategory, number>;
  totalQuestionsAnswered: number;
  mockTestHistory: MockTestResult[];
  readinessScore: number;
  lastStudied: string;
  studyStreakDays: number;
  xp: number;
  achievements: string[];
  dailyChallenge: DailyChallenge | null;
  testDate: string | null;
  battleModeHistory: { date: string; score: number; topicsUsed: string[] }[];
  isPro: boolean;
  proExpiresAt: string | null;
  dailyQuestionsAnswered: number;
  hazardPerceptionHistory: HazardSessionResult[];
  streakFreezeCount?: number;
  streakFreezeLastReplenished?: string;
  practiceStats?: PracticeStats;
  /**
   * Celebration modals already shown to this account (apps/mobile
   * src/celebrationPlan.ts). Synced with the rest of the progress so a reload,
   * new device or sign-out/in never replays them. Absent = no record yet.
   */
  celebratedEvents?: string[];
}

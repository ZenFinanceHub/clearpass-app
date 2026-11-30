import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import { QuestionState, TopicCategory, UserProgress, checkAchievements } from '@clearpass/core';
import { supabase } from './supabase';
import { ONBOARDING_KEY, ONBOARDING_READ_KEYS, hasSeenOnboardingFrom } from './onboardingState';
import { withCurrentReadiness } from './readinessData';

const KEYS = {
  USER_PROGRESS:    '@clearpass/user_progress',
  QUESTION_STATES:  '@clearpass/question_states',
  PENDING_USERNAME: '@clearpass/pending_username',
  SYNC_PENDING:     '@clearpass/sync_pending',
  BOOKMARKS:        '@clearpass/bookmarks',
  SESSION_HISTORY:  '@clearpass/session_history',
} as const;

// Every AsyncStorage key that holds data tied to one signed-in account.
// This is the single source of truth for handleSignOut() and
// doDeleteAccount() (settings.tsx) and the clear-storage button in
// screenshot-mode.tsx — all three used to maintain their own copy of this
// list, and the copies had already drifted out of sync with each other
// and with the actual set of keys in use, which is how state ended up
// bleeding between accounts signed into the same device.
//
// Any new user-specific AsyncStorage key MUST be added here, or it will
// silently survive a sign-out and leak into the next account that signs
// in on the same device.
//
// Deliberately NOT included — these are device-global and should survive
// a sign-out: hasSeenOnboarding, accessibility_settings, the offline
// content caches (cache_status / offline_questions / offline_highway_code
// / offline_road_signs), clearpass_support_dismissed, referral_code.
//
// Also not included: the dynamic per-day '@clearpass/qotd_' keys — they
// can't be enumerated by a fixed key name, so callers that need to clear
// them sweep AsyncStorage.getAllKeys() for that prefix separately.
export const USER_SPECIFIC_KEYS: string[] = [
  KEYS.USER_PROGRESS,
  KEYS.QUESTION_STATES,
  KEYS.PENDING_USERNAME,
  KEYS.SYNC_PENDING,
  KEYS.BOOKMARKS,
  KEYS.SESSION_HISTORY,
  '@clearpass/pending_test_date',
  '@clearpass/wrong_counts',
  '@clearpass/scheduled_mock_tests',
  '@clearpass/has_submitted_result',
  '@clearpass/test_result',
  '@clearpass/testday_checklist',
  '@clearpass/signs_quiz_passed',
  '@clearpass/tutor_nudges',
  '@clearpass/celebrated_events',
  '@clearpass/streak_toasts_shown',
  '@clearpass/spaced_repetition_state',
  '@clearpass/pass_probability',
  '@clearpass/study_plan',
  '@clearpass/notification_settings',
  '@clearpass/notif_study_reminder',
  '@clearpass/notif_streak_protection',
  '@clearpass/notif_streak_today',
  '@clearpass/notif_test_countdown',
  '@clearpass/notif_test_countdown_v2',
  '@clearpass/notif_weekly_progress',
];

export async function syncPendingUsername(): Promise<void> {
  try {
    const username = await AsyncStorage.getItem(KEYS.PENDING_USERNAME);
    if (!username) return;
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    const { error } = await supabase
      .from('profiles')
      .upsert({ id: user.id, username });
    if (!error || error.code === '23505') {
      await AsyncStorage.removeItem(KEYS.PENDING_USERNAME);
    }
  } catch {}
}

export async function syncProgressToCloud(progress: UserProgress): Promise<void> {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    const { error } = await supabase
      .from('user_progress')
      .upsert(
        {
          id: user.id,
          // D24: the stored readinessScore is always the shared estimate.
          progress: withCurrentReadiness(progress) as unknown as Record<string, unknown>,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'id' },
      );
    if (!error) await AsyncStorage.removeItem(KEYS.SYNC_PENDING);
  } catch {}
}

export async function loadProgressFromCloud(): Promise<UserProgress | null> {
  try {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return null;
    const { data } = await supabase
      .from('user_progress')
      .select('progress')
      .eq('id', user.id)
      .single();
    if (!data) return null;
    const loaded = data.progress as Partial<UserProgress>;
    return { ...createFreshUserProgress(), ...loaded } as UserProgress;
  } catch {
    return null;
  }
}

export async function saveUserProgress(input: UserProgress): Promise<void> {
  // D24: never store a readinessScore from the retired formula.
  const progress = withCurrentReadiness(input);
  await AsyncStorage.setItem(KEYS.USER_PROGRESS, JSON.stringify(progress));
  try {
    const state = await NetInfo.fetch();
    if (state.isConnected) {
      void syncProgressToCloud(progress);
    } else {
      await AsyncStorage.setItem(KEYS.SYNC_PENDING, 'true');
    }
  } catch {
    void syncProgressToCloud(progress);
  }
}

/**
 * Unlock (once, with their XP) any achievements this progress already
 * qualifies for but doesn't list. Achievements were only ever checked at the
 * end of a practice session or mock, so progress that reached a threshold
 * some other way (hazard sessions, streaks, the local seed, progress from
 * another device) showed them LOCKED while the matching celebration had
 * already played. checkAchievements skips ids already listed, so this never
 * awards anything twice.
 */
export function reconcileAchievements(progress: UserProgress): { progress: UserProgress; changed: boolean } {
  // D24: judge Test Ready on the shared readiness estimate, not whatever
  // readinessScore was stored (an older version stored a different formula).
  // Achievements already earned stay earned: checkAchievements only adds.
  const current = withCurrentReadiness(progress);
  const { newAchievements, updatedProgress } = checkAchievements(current);
  if (newAchievements.length > 0) return { progress: updatedProgress, changed: true };
  return current === progress ? { progress, changed: false } : { progress: current, changed: true };
}

export async function loadUserProgress(): Promise<UserProgress | null> {
  const cloud = await loadProgressFromCloud();
  let loaded: UserProgress;
  if (cloud) {
    loaded = cloud;
  } else {
    const raw = await AsyncStorage.getItem(KEYS.USER_PROGRESS);
    if (!raw) return null;
    loaded = { ...createFreshUserProgress(), ...(JSON.parse(raw) as Partial<UserProgress>) } as UserProgress;
  }
  const r = reconcileAchievements(loaded);
  if (r.changed) {
    await saveUserProgress(r.progress);
  } else if (cloud) {
    await AsyncStorage.setItem(KEYS.USER_PROGRESS, JSON.stringify(cloud));
  }
  return r.progress;
}

export async function saveQuestionStates(
  states: Record<string, QuestionState>,
): Promise<void> {
  await AsyncStorage.setItem(KEYS.QUESTION_STATES, JSON.stringify(states));
}

export async function loadQuestionStates(): Promise<Record<string, QuestionState>> {
  const raw = await AsyncStorage.getItem(KEYS.QUESTION_STATES);
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, QuestionState>;
}

export function createFreshUserProgress(): UserProgress {
  const topicScores = Object.values(TopicCategory).reduce(
    (acc, cat) => {
      acc[cat] = 0;
      return acc;
    },
    {} as Record<TopicCategory, number>,
  );

  return {
    userId: 'local_user',
    topicScores,
    totalQuestionsAnswered: 0,
    mockTestHistory: [],
    readinessScore: 0,
    lastStudied: new Date().toISOString(),
    studyStreakDays: 0,
    xp: 0,
    achievements: [],
    dailyChallenge: null,
    testDate: null,
    battleModeHistory: [],
    isPro: false,
    proExpiresAt: null,
    dailyQuestionsAnswered: 0,
    hazardPerceptionHistory: [],
    streakFreezeCount: 0,
    streakFreezeLastReplenished: '',
  };
}

// ─── Bookmarks ────────────────────────────────────────────────────────────────

export async function getBookmarkedQuestions(): Promise<string[]> {
  const raw = await AsyncStorage.getItem(KEYS.BOOKMARKS);
  return raw ? (JSON.parse(raw) as string[]) : [];
}

export async function toggleBookmark(questionId: string): Promise<boolean> {
  const current = await getBookmarkedQuestions();
  const exists = current.includes(questionId);
  const next = exists ? current.filter((id) => id !== questionId) : [...current, questionId];
  await AsyncStorage.setItem(KEYS.BOOKMARKS, JSON.stringify(next));
  return !exists;
}

export async function isBookmarked(questionId: string): Promise<boolean> {
  const current = await getBookmarkedQuestions();
  return current.includes(questionId);
}

// ─── Session History ──────────────────────────────────────────────────────────

export interface SessionHistoryEntry {
  date: string;
  score: number;
  total: number;
  topic: string;
  durationSeconds: number;
}

export async function saveSessionHistory(entry: SessionHistoryEntry): Promise<void> {
  const raw = await AsyncStorage.getItem(KEYS.SESSION_HISTORY);
  const history: SessionHistoryEntry[] = raw ? (JSON.parse(raw) as SessionHistoryEntry[]) : [];
  const next = [entry, ...history].slice(0, 50);
  await AsyncStorage.setItem(KEYS.SESSION_HISTORY, JSON.stringify(next));
}

export async function getSessionHistory(): Promise<SessionHistoryEntry[]> {
  const raw = await AsyncStorage.getItem(KEYS.SESSION_HISTORY);
  return raw ? (JSON.parse(raw) as SessionHistoryEntry[]) : [];
}

// ─── Onboarding ───────────────────────────────────────────────────────────────

const PENDING_TEST_DATE_KEY = '@clearpass/pending_test_date';

/** Reads the current key and the legacy one (see src/onboardingState.ts). */
export async function hasCompletedOnboarding(): Promise<boolean> {
  try {
    return hasSeenOnboardingFrom(await AsyncStorage.multiGet([...ONBOARDING_READ_KEYS]));
  } catch { return false; }
}

export async function setOnboardingComplete(): Promise<void> {
  await AsyncStorage.setItem(ONBOARDING_KEY, 'true');
}

export async function savePendingTestDate(iso: string): Promise<void> {
  await AsyncStorage.setItem(PENDING_TEST_DATE_KEY, iso);
}

export async function popPendingTestDate(): Promise<string | null> {
  try {
    const val = await AsyncStorage.getItem(PENDING_TEST_DATE_KEY);
    if (val) await AsyncStorage.removeItem(PENDING_TEST_DATE_KEY);
    return val;
  } catch { return null; }
}

// ─── Weak Spot Tracking ───────────────────────────────────────────────────────

const WEAK_SPOTS_KEY = '@clearpass/wrong_counts';

export async function recordWeakSpotResult(questionId: string, correct: boolean): Promise<void> {
  if (correct) return;
  try {
    const raw = await AsyncStorage.getItem(WEAK_SPOTS_KEY);
    const counts: Record<string, number> = raw ? (JSON.parse(raw) as Record<string, number>) : {};
    counts[questionId] = (counts[questionId] ?? 0) + 1;
    await AsyncStorage.setItem(WEAK_SPOTS_KEY, JSON.stringify(counts));
  } catch {}
}

export async function getWeakSpotQuestions(): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(WEAK_SPOTS_KEY);
    if (!raw) return [];
    const counts = JSON.parse(raw) as Record<string, number>;
    return Object.entries(counts)
      .filter(([, count]) => count >= 2)
      .map(([id]) => id);
  } catch { return []; }
}

export async function clearWeakSpot(questionId: string): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(WEAK_SPOTS_KEY);
    if (!raw) return;
    const counts = JSON.parse(raw) as Record<string, number>;
    delete counts[questionId];
    await AsyncStorage.setItem(WEAK_SPOTS_KEY, JSON.stringify(counts));
  } catch {}
}

// ─── Topic Accuracy ───────────────────────────────────────────────────────────

export async function getTopicAccuracy(): Promise<Record<string, { correct: number; total: number }>> {
  const history = await getSessionHistory();
  const acc: Record<string, { correct: number; total: number }> = {};
  for (const entry of history) {
    if (entry.topic === 'Mixed' || entry.topic === 'Speed Round') continue;
    if (!acc[entry.topic]) acc[entry.topic] = { correct: 0, total: 0 };
    acc[entry.topic].correct += entry.score;
    acc[entry.topic].total += entry.total;
  }
  return acc;
}

export async function getMasteredTopics(): Promise<string[]> {
  const acc = await getTopicAccuracy();
  return Object.entries(acc)
    .filter(([, { correct, total }]) => total >= 20 && correct / total >= 0.8)
    .map(([topic]) => topic);
}

export function updateStudyStreak(progress: UserProgress): UserProgress {
  const now = new Date();
  const last = new Date(progress.lastStudied);
  const nowDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const lastDay = new Date(last.getFullYear(), last.getMonth(), last.getDate());
  const diffDays = Math.round((nowDay.getTime() - lastDay.getTime()) / 86400000);

  let streak = progress.studyStreakDays;
  let freezeCount = progress.streakFreezeCount ?? 0;
  let freezeLastReplenished = progress.streakFreezeLastReplenished ?? '';

  // Pro users: replenish up to 2 freeze tokens once per week
  if (progress.isPro) {
    const lastRep = freezeLastReplenished ? new Date(freezeLastReplenished) : new Date(0);
    const daysSinceRep = Math.round((nowDay.getTime() - lastRep.getTime()) / 86400000);
    if (daysSinceRep >= 7) {
      freezeCount = 2;
      freezeLastReplenished = nowDay.toISOString();
    }
  }

  if (diffDays === 1) {
    streak = streak + 1;
  } else if (diffDays === 2 && progress.isPro && freezeCount > 0) {
    // Freeze absorbs one missed day — streak stays intact
    freezeCount -= 1;
  } else if (diffDays > 1) {
    streak = 1;
  }

  return { ...progress, studyStreakDays: streak, streakFreezeCount: freezeCount, streakFreezeLastReplenished: freezeLastReplenished };
}

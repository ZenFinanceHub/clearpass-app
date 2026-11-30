import AsyncStorage from '@react-native-async-storage/async-storage';
import type { PracticeStats, Question, UserProgress } from '@clearpass/core';
import type { SpacedRepetitionState } from './spacedRepetition';
import {
  mergePracticeStats, passProbabilityForLearner, practiceStatsChanged, practiceStatsFromReviews,
} from './readinessData';
import { saveUserProgress } from './storage';

const PP_KEY = '@clearpass/pass_probability';

export type PassProbabilityResult = {
  probability: number;
  trend: 'up' | 'down' | 'stable';
  breakdown: {
    mockScore: number;
    accuracyScore: number;
    coverageScore: number;
    consistencyScore: number;
  };
  weakestArea: string;
  recommendation: string;
};

type StoredPP = {
  probability: number;
  calculatedAt: string;
};

export async function getStoredPassProbability(): Promise<StoredPP | null> {
  try {
    const raw = await AsyncStorage.getItem(PP_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as StoredPP;
  } catch {
    return null;
  }
}

async function storePassProbability(probability: number): Promise<void> {
  await AsyncStorage.setItem(PP_KEY, JSON.stringify({ probability, calculatedAt: new Date().toISOString() }));
}

// One topic lookup per question bank (allQuestions is a module constant).
let topicIndex: { bank: Question[]; map: Map<string, string> } | null = null;
export function topicLookup(allQuestions: Question[]): (id: string) => string | undefined {
  if (!topicIndex || topicIndex.bank !== allQuestions) {
    const map = new Map<string, string>();
    for (const q of allQuestions) map.set(q.id, q.topicCategory);
    topicIndex = { bank: allQuestions, map };
  }
  const { map } = topicIndex;
  return (id) => map.get(id);
}

/**
 * Pass probability (formula, weights and cap unchanged: src/readinessData.ts).
 * Practice Accuracy and Topic Coverage come from the synced summary
 * (progress.practiceStats) merged with this device's spaced-repetition
 * state, so a new device or a sign-out no longer resets them to 0%.
 */
export function calculatePassProbability(
  progress: UserProgress,
  srState: SpacedRepetitionState,
  allQuestions: Question[],
): Omit<PassProbabilityResult, 'trend'> {
  return passProbabilityForLearner(progress, srState.reviews, topicLookup(allQuestions));
}

/**
 * The synced summary merged with this device's spaced-repetition state, or
 * null when the device adds nothing (no save needed). Callers that hold
 * cloud progress save it, so history recorded on this device before the
 * summary existed reaches the learner's other devices.
 */
export function mergedPracticeStats(
  progress: UserProgress,
  srState: SpacedRepetitionState,
  allQuestions: Question[],
): PracticeStats | null {
  const merged = mergePracticeStats(progress.practiceStats, practiceStatsFromReviews(srState.reviews, topicLookup(allQuestions)));
  return practiceStatsChanged(progress.practiceStats, merged) ? merged : null;
}

/**
 * Uploads this device's practice history into the synced summary when it
 * holds answers the summary doesn't (learners who practised before
 * practiceStats existed). Best effort; returns the progress to use.
 */
export async function syncPracticeStatsFromDevice(
  progress: UserProgress,
  srState: SpacedRepetitionState,
  allQuestions: Question[],
): Promise<UserProgress> {
  const merged = mergedPracticeStats(progress, srState, allQuestions);
  if (!merged) return progress;
  const next = { ...progress, practiceStats: merged };
  try { await saveUserProgress(next); } catch {}
  return next;
}

export async function computeAndSavePassProbability(
  progress: UserProgress,
  srState: SpacedRepetitionState,
  allQuestions: Question[],
): Promise<PassProbabilityResult> {
  const prev   = await getStoredPassProbability();
  const result = calculatePassProbability(progress, srState, allQuestions);

  let trend: 'up' | 'down' | 'stable' = 'stable';
  if (prev) {
    if (result.probability > prev.probability + 1) trend = 'up';
    else if (result.probability < prev.probability - 1) trend = 'down';
  }

  await storePassProbability(result.probability);
  return { ...result, trend };
}

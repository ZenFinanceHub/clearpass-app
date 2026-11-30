import AsyncStorage from '@react-native-async-storage/async-storage';
import { UserProgress, getXpLevel } from '@clearpass/core';
import { uiV2 } from './uiFlags';
import { pick, readinessCopy } from './readinessCopy';
import {
  CELEBRATION_CONFIGS as PLAN_CONFIGS,
  type CelebrationConfig,
  celebrationAlso,
  planCelebrations,
  type CelebrationEvent,
  type CelebrationItem,
} from './celebrationPlan';

export {
  type CelebrationConfig,
  type CelebrationEvent,
  type CelebrationItem,
} from './celebrationPlan';

const STORAGE_KEY = '@clearpass/celebrated_events';

/**
 * The celebration configs the app shows. celebrationPlan.ts stays pure (plain
 * Node tests load it), so the ui_v2 readiness wording (UX-R A: never promise a
 * pass) is applied here. Flag off: identical to the plan's strings.
 */
export const CELEBRATION_CONFIGS: Record<CelebrationEvent, CelebrationConfig> = {
  ...PLAN_CONFIGS,
  first_mock_pass: { ...PLAN_CONFIGS.first_mock_pass, subtitle: pick(readinessCopy.celebrations.firstMockPass, uiV2) },
  three_mocks_pass: { ...PLAN_CONFIGS.three_mocks_pass, subtitle: pick(readinessCopy.celebrations.threeMocksPass, uiV2) },
  test_ready: { ...PLAN_CONFIGS.test_ready, subtitle: pick(readinessCopy.celebrations.testReady, uiV2) },
};


/** One consolidated celebration: the lead event plus everything else reached with it. */
export type Celebration = {
  events: CelebrationEvent[];
  also: CelebrationItem[];
};

// ── Internal storage helpers ───────────────────────────────────────────────────

async function getCelebratedSet(): Promise<Set<string>> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return new Set();
    return new Set(JSON.parse(raw) as string[]);
  } catch {
    return new Set();
  }
}

async function saveCelebratedSet(set: Set<string>): Promise<void> {
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify([...set]));
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Work out what to celebrate for `progress` and record it as celebrated, on
 * the device and in the returned progress (`celebratedEvents`). The caller
 * MUST persist the returned progress when `changed` (or save it as part of
 * the save it is about to do), so the record follows the account.
 *
 * `before`: the progress before the session that just finished, if any (see
 * planCelebrations). `achievements`: unlocked by the same session; listed in
 * the same modal.
 */
export async function claimCelebrations(
  progress: UserProgress,
  opts: { before?: UserProgress | null; achievements?: { id: string; title: string }[] } = {},
): Promise<{ celebration: Celebration | null; progress: UserProgress; changed: boolean }> {
  const local = await getCelebratedSet();
  const plan = planCelebrations({
    after: progress,
    before: opts.before ?? null,
    local,
    levelOf: (xp) => getXpLevel(xp).level,
  });
  const merged = new Set([...local, ...plan.celebrated]);
  if (merged.size !== local.size) {
    try { await saveCelebratedSet(merged); } catch {}
  }
  const next = plan.changed ? { ...progress, celebratedEvents: plan.celebrated } : progress;
  const celebration = plan.events.length > 0
    ? { events: plan.events, also: celebrationAlso(plan.events, opts.achievements ?? []) }
    : null;
  return { celebration, progress: next, changed: plan.changed };
}

export async function markCelebrated(event: CelebrationEvent): Promise<void> {
  const set = await getCelebratedSet();
  set.add(event);
  await saveCelebratedSet(set);
}

export async function hasBeenCelebrated(event: CelebrationEvent): Promise<boolean> {
  const set = await getCelebratedSet();
  return set.has(event);
}

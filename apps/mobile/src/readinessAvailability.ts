/**
 * D28: instructor and parent views of a learner whose synced progress has
 * answers or mock results but NO practice summary (progress.practiceStats,
 * written only by newer app versions). The agreed D23 estimate would then
 * compute accuracy and coverage as 0 and show a misleadingly low number, so
 * those views say the learner's app needs to update instead of a figure.
 *
 * This changes ONLY whether a figure is shown. The calculation (D23/D24) is
 * untouched. The learner's own screens are unaffected (they merge device
 * history). Dependency-free; mirrored in server/lib/readinessAvailability.js
 * under a parity test.
 */
export const AWAITING_SYNC_TEXT = "Waiting for the learner's app to update";

interface AvailabilityInput {
  totalQuestionsAnswered?: number | null;
  mockTestHistory?: ReadonlyArray<unknown> | null;
  practiceStats?: { byTopic?: Record<string, { answered?: number | null } | undefined> | null } | null;
}

const positive = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && v > 0;

export function readinessAvailability(p: AvailabilityInput | null | undefined): 'available' | 'awaiting-sync' {
  if (!p) return 'available';
  const hasHistory = positive(p.totalQuestionsAnswered) || (Array.isArray(p.mockTestHistory) && p.mockTestHistory.length > 0);
  if (!hasHistory) return 'available'; // a learner with no history genuinely has nothing yet
  const byTopic = p.practiceStats?.byTopic ?? {};
  const hasStats = Object.keys(byTopic).some((k) => positive(byTopic[k]?.answered));
  return hasStats ? 'available' : 'awaiting-sync';
}

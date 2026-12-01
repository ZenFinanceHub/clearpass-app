'use strict';

// Mirror of apps/mobile/src/readinessAvailability.ts (D28). See that file.
// Parity: apps/mobile/scripts/lib/readinessAvailability.test.mjs.
const AWAITING_SYNC_TEXT = "Waiting for the learner's app to update";

const positive = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;

function readinessAvailability(p) {
  if (!p) return 'available';
  const hasHistory = positive(p.totalQuestionsAnswered) || (Array.isArray(p.mockTestHistory) && p.mockTestHistory.length > 0);
  if (!hasHistory) return 'available';
  const byTopic = (p.practiceStats && p.practiceStats.byTopic) || {};
  const hasStats = Object.keys(byTopic).some((k) => positive(byTopic[k] && byTopic[k].answered));
  return hasStats ? 'available' : 'awaiting-sync';
}

module.exports = { readinessAvailability, AWAITING_SYNC_TEXT };

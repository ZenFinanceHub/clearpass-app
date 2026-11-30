'use strict';

// The readiness estimate (D23, Option A; D24 one figure everywhere).
//
// Mirrors apps/mobile/src/readinessData.ts (completedMocks,
// passProbabilityFromStats, learnerReadiness), which is the spec. Duplicated
// here, not required, for the same reason as lib/entitlement.js: this server
// is plain CommonJS with no build step and is deployed without the app
// source, so it can't import TypeScript. It is NOT a second formula:
// apps/mobile/scripts/lib/readinessEstimate.test.mjs (PARITY) runs both over the same
// learners (every synthetic account, the decision scenarios and thousands of
// generated progress blobs) and fails on any difference. Change both together.
//
// The server always RECOMPUTES from the synced progress instead of trusting
// the stored progress.readinessScore, which an older app version still
// writes with the retired formula (@clearpass/core calculateReadiness).

const TOPIC_KEYS = [
  'Alertness', 'Attitude', 'SafetyAndYourVehicle', 'SafetyMargins',
  'HazardAwareness', 'VulnerableRoadUsers', 'OtherTypes', 'VehicleHandling',
  'MotorwayRules', 'RulesOfTheRoad', 'RoadAndTrafficSigns',
  'DocumentsAndRegulations', 'AccidentsAndEmergencies', 'VehicleLoading',
];

const MOCK_PASS_PCT = 86;
const SCORE_BASELINE_PCT = 50;
const ACCURACY_TARGET_PCT = 75;
const ACCURACY_VOLUME_QUESTIONS = 50;
const COVERAGE_MIN_QUESTIONS = 10;
const COVERAGE_TOPICS = 14;
const READINESS_MAX = 95;
const READINESS_CAP_NO_MOCK = 60;
const READINESS_CAP_NO_RECENT_PASS = 79;
const TEST_READY_THRESHOLD = 80;
const RECENT_MOCKS = 3;

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function cleanStat(s) {
  const n = (v) => (finite(v) && v > 0 ? Math.floor(v) : 0);
  const answered = n(s && s.answered);
  const correct = Math.min(n(s && s.correct), answered);
  const seen = Math.min(n(s && s.seen), answered);
  return { seen, answered, correct };
}

function practiceTotals(stats) {
  const t = { seen: 0, answered: 0, correct: 0 };
  const byTopic = (stats && stats.byTopic) || {};
  for (const k of Object.keys(byTopic)) {
    const c = cleanStat(byTopic[k]);
    t.seen += c.seen; t.answered += c.answered; t.correct += c.correct;
  }
  return t;
}

function completedMocks(history) {
  const out = [];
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

/** { value, gate, breakdown } for a synced progress blob (user_progress.progress). */
function readinessEstimate(progress) {
  const p = progress || {};
  const recent = completedMocks(p.mockTestHistory).slice(0, RECENT_MOCKS);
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

  const stats = p.practiceStats || null;
  const totals = practiceTotals(stats);
  let accuracyScore = 0;
  if (totals.seen > 0 && totals.answered > 0) {
    const accuracyPct = (totals.correct / totals.answered) * 100;
    const scaled = clamp(((accuracyPct - SCORE_BASELINE_PCT) / (ACCURACY_TARGET_PCT - SCORE_BASELINE_PCT)) * 100, 0, 100);
    accuracyScore = Math.round(scaled * Math.min(1, totals.seen / ACCURACY_VOLUME_QUESTIONS));
  }

  const byTopic = (stats && stats.byTopic) || {};
  const covered = TOPIC_KEYS.filter((t) => cleanStat(byTopic[t]).seen >= COVERAGE_MIN_QUESTIONS).length;
  const coverageScore = Math.round((covered / COVERAGE_TOPICS) * 100);

  const streak = finite(p.studyStreakDays) ? p.studyStreakDays : 0;
  const consistencyScore = streak >= 7 ? 100 : streak >= 3 ? 50 : 0;

  const raw = Math.round(0.4 * mockScore + 0.3 * accuracyScore + 0.2 * coverageScore + 0.1 * consistencyScore);
  const gate = recent.length === 0 ? 'no-mock' : !recent.some((r) => r.passed) ? 'no-recent-pass' : 'none';
  const cap = gate === 'no-mock' ? READINESS_CAP_NO_MOCK : gate === 'no-recent-pass' ? READINESS_CAP_NO_RECENT_PASS : READINESS_MAX;
  const value = Math.round(clamp(Math.min(raw, cap), 0, READINESS_MAX));
  return { value, gate, breakdown: { mockScore, accuracyScore, coverageScore, consistencyScore } };
}

module.exports = {
  readinessEstimate,
  completedMocks,
  TEST_READY_THRESHOLD,
  READINESS_MAX,
  READINESS_CAP_NO_MOCK,
  READINESS_CAP_NO_RECENT_PASS,
};

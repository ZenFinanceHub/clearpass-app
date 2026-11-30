/**
 * Readiness / pass-probability wording (UX-R A). The pass probability is an
 * unvalidated estimate (src/readinessData.ts), so ClearPass 2.0 (ui_v2)
 * never presents it as a prediction or a guarantee of passing. Flag off:
 * the existing strings, unchanged. PURE: no imports.
 *
 * Pending Craig's approval (listed before/after in the UX-R A report).
 */
export const readinessCopy = {
  progress: {
    readyToBook: { v1: "You're ready to book your test!", v2: 'Your scores suggest you could book your test soon.' },
    keepGoing: { v1: "Keep practising - you're getting there!", v2: "Keep practising - you're getting there!" },
    cardTitle: { v1: 'PASS PROBABILITY', v2: 'READINESS ESTIMATE' },
    gaugeLabel: { v1: 'probability', v2: 'estimate' },
    /** v2 only: shown under the gauge. */
    disclaimer: 'An estimate from your practice so far, not a guarantee of passing.',
  },
  celebrations: {
    firstMockPass: { v1: "You're on track to pass for real!", v2: 'A great sign. Keep the mocks coming!' },
    threeMocksPass: { v1: '3 mocks passed — you are test ready!', v2: '3 mocks passed — you are looking test ready!' },
    testReady: { v1: "You're ready to pass your theory test!", v2: "You've reached every milestone on the road to test ready!" },
  },
} as const;

export const pick = <T,>(s: { v1: T; v2: T }, v2: boolean): T => (v2 ? s.v2 : s.v1);

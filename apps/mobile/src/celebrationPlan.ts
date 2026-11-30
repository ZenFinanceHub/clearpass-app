/**
 * Which celebration modals to show, and how to remember that they were
 * shown. Pure (no React Native, no storage), so plain Node tests can load it
 * (scripts/lib/celebrationPlan.test.mjs); src/celebrations.ts does the
 * storage around it.
 *
 * Rules (UX-R item 2):
 *  - Each celebration (keyed per milestone / per level) is shown at most once
 *    per ACCOUNT. The record is kept on the device (@clearpass/celebrated_events,
 *    cleared on sign-out) AND in the synced progress blob
 *    (UserProgress.celebratedEvents), so a reload, a new device or signing out
 *    and back in never replays it.
 *  - An account with no record at all (progress from before this rule, or the
 *    local seed) takes what it had already reached as a silent baseline: only
 *    what it reaches from now on is celebrated. Without that, signing in on a
 *    new device queued one modal per past milestone (up to six in a row).
 *  - Everything reached at the same moment is ONE celebration: the most
 *    significant event leads, the rest (and any achievements unlocked by the
 *    same session) are listed in the same modal.
 */

export type CelebrationEvent =
  | 'first_practice_complete'
  | 'streak_7_days'
  | 'streak_30_days'
  | '100_questions'
  | '500_questions'
  | 'first_mock_pass'
  | 'three_mocks_pass'
  | 'hazard_pass'
  | 'milestone_reached'
  | 'level_up'
  | 'test_ready';

export type CelebrationConfig = {
  event: CelebrationEvent;
  title: string;
  subtitle: string;
  emoji: string;
  xpBonus: number;
  confettiColours: string[];
};

export const CELEBRATION_CONFIGS: Record<CelebrationEvent, CelebrationConfig> = {
  first_practice_complete: {
    event: 'first_practice_complete',
    title: 'First Session Done!',
    subtitle: "You've started your theory test journey!",
    emoji: '🎉',
    xpBonus: 20,
    confettiColours: ['#0D9488', '#14B8A6', '#2DD4BF', '#99F6E4', '#5EEAD4'],
  },
  streak_7_days: {
    event: 'streak_7_days',
    title: '7 Day Streak!',
    subtitle: "You're on fire! Keep it going!",
    emoji: '🔥',
    xpBonus: 50,
    confettiColours: ['#F97316', '#EF4444', '#FB923C', '#FCA5A5', '#FDBA74'],
  },
  streak_30_days: {
    event: 'streak_30_days',
    title: '30 Day Streak!',
    subtitle: 'Incredible dedication — you are unstoppable!',
    emoji: '🏆',
    xpBonus: 200,
    confettiColours: ['#EA580C', '#FB923C', '#FCD34D', '#F97316', '#EF4444'],
  },
  '100_questions': {
    event: '100_questions',
    title: '100 Questions!',
    subtitle: 'A century of practice — keep it up!',
    emoji: '💯',
    xpBonus: 50,
    confettiColours: ['#8B5CF6', '#6366F1', '#A78BFA', '#C4B5FD', '#818CF8'],
  },
  '500_questions': {
    event: '500_questions',
    title: '500 Questions!',
    subtitle: "You're a theory test machine!",
    emoji: '🚀',
    xpBonus: 150,
    confettiColours: ['#EF4444', '#F97316', '#EAB308', '#22C55E', '#3B82F6', '#8B5CF6', '#EC4899'],
  },
  first_mock_pass: {
    event: 'first_mock_pass',
    title: 'Mock Test Passed!',
    subtitle: "You're on track to pass for real!",
    emoji: '✅',
    xpBonus: 100,
    confettiColours: ['#10B981', '#34D399', '#6EE7B7', '#0D9488', '#A7F3D0'],
  },
  three_mocks_pass: {
    event: 'three_mocks_pass',
    title: 'Hat Trick!',
    subtitle: '3 mocks passed — you are test ready!',
    emoji: '🎯',
    xpBonus: 250,
    confettiColours: ['#EA580C', '#FB923C', '#FCD34D', '#F97316', '#EAB308'],
  },
  hazard_pass: {
    event: 'hazard_pass',
    title: 'Hazard Hero!',
    subtitle: 'Great hazard awareness out there!',
    emoji: '⚠️',
    xpBonus: 50,
    confettiColours: ['#0D9488', '#14B8A6', '#2DD4BF', '#0891B2', '#38BDF8'],
  },
  milestone_reached: {
    event: 'milestone_reached',
    title: 'Milestone Reached!',
    subtitle: 'Your journey continues — onwards!',
    emoji: '🗺️',
    xpBonus: 30,
    confettiColours: ['#6366F1', '#8B5CF6', '#A78BFA', '#4F46E5', '#818CF8'],
  },
  level_up: {
    event: 'level_up',
    title: 'Level Up!',
    subtitle: "You're improving fast — great work!",
    emoji: '⬆️',
    xpBonus: 0,
    confettiColours: ['#3B82F6', '#60A5FA', '#93C5FD', '#6366F1', '#818CF8'],
  },
  test_ready: {
    event: 'test_ready',
    title: 'TEST READY!',
    subtitle: "You're ready to pass your theory test!",
    emoji: '🏆',
    xpBonus: 500,
    confettiColours: ['#EF4444', '#F97316', '#EAB308', '#22C55E', '#3B82F6', '#8B5CF6', '#EC4899'],
  },
};

/** Most significant first: the lead of a consolidated celebration. */
export const CELEBRATION_PRIORITY: CelebrationEvent[] = [
  'test_ready',
  'three_mocks_pass',
  'first_mock_pass',
  'streak_30_days',
  '500_questions',
  'streak_7_days',
  '100_questions',
  'hazard_pass',
  'first_practice_complete',
  'milestone_reached',
  'level_up',
];

/** The parts of UserProgress the celebrations read. */
export interface CelebrationProgress {
  totalQuestionsAnswered: number;
  studyStreakDays: number;
  xp: number;
  topicScores: Record<string, number>;
  mockTestHistory: { passed: boolean; score: number }[];
  hazardPerceptionHistory: { passed: boolean }[];
  celebratedEvents?: string[];
}

export interface CelebrationCandidate {
  /** What is remembered once shown (one per milestone / per level). */
  key: string;
  event: CelebrationEvent;
}

// Mirrors home.tsx's Road to Test Ready logic.
export function computeMilestone(p: CelebrationProgress): number {
  if (p.totalQuestionsAnswered < 1) return 0;
  const totalTopics = Object.keys(p.topicScores).length || 14;
  const attempted = Object.values(p.topicScores).filter(s => s > 0).length;
  if (attempted < Math.ceil(totalTopics * 0.5)) return 1;
  if (!(p.hazardPerceptionHistory ?? []).some(h => h.passed)) return 2;
  if (p.totalQuestionsAnswered < 200) return 3;
  const mh = p.mockTestHistory ?? [];
  if (!mh.some(h => h.passed)) return 4;
  const twoConsec = mh.some((_, i) => i > 0 && mh[i].passed && mh[i - 1].passed);
  if (!twoConsec) return 5;
  const threeConsec = mh.some(
    (_, i) =>
      i >= 2 &&
      mh[i].passed     && mh[i].score     >= 43 &&
      mh[i - 1].passed && mh[i - 1].score >= 43 &&
      mh[i - 2].passed && mh[i - 2].score >= 43,
  );
  return threeConsec ? 7 : 6;
}

/** Every celebration this progress qualifies for (shown or not). */
export function celebrationCandidates(p: CelebrationProgress, level: number): CelebrationCandidate[] {
  const out: CelebrationCandidate[] = [];
  const add = (key: string, event: CelebrationEvent) => out.push({ key, event });
  const answered = p.totalQuestionsAnswered ?? 0;
  const streak = p.studyStreakDays ?? 0;
  const mocks = p.mockTestHistory ?? [];

  if (answered >= 10) add('first_practice_complete', 'first_practice_complete');

  if (streak >= 30) add('streak_30_days', 'streak_30_days');
  else if (streak >= 7) add('streak_7_days', 'streak_7_days');

  if (answered >= 500) add('500_questions', '500_questions');
  else if (answered >= 100) add('100_questions', '100_questions');

  if (mocks.filter(m => m.passed).length >= 3) add('three_mocks_pass', 'three_mocks_pass');
  else if (mocks.some(m => m.passed)) add('first_mock_pass', 'first_mock_pass');

  if ((p.hazardPerceptionHistory ?? []).some(h => h.passed)) add('hazard_pass', 'hazard_pass');

  const milestone = computeMilestone(p);
  if (milestone >= 7) add('test_ready', 'test_ready');
  else if (milestone >= 1) add(`milestone_reached_${milestone}`, 'milestone_reached');

  if (level >= 2) add(`level_up_${level}`, 'level_up');
  return out;
}

export interface CelebrationPlan {
  /** Distinct events to celebrate now, most significant first. Empty: none. */
  events: CelebrationEvent[];
  /** The full record to store (device and progress), sorted. */
  celebrated: string[];
  /** True when `celebrated` differs from what progress.celebratedEvents held. */
  changed: boolean;
}

export function planCelebrations(args: {
  /** Progress as it is now (after the session, or as loaded). */
  after: CelebrationProgress;
  /** Progress before the session that just finished; omit on a plain load. */
  before?: CelebrationProgress | null;
  /** The device record (@clearpass/celebrated_events). */
  local: Iterable<string>;
  /** XP level (getXpLevel from @clearpass/core). */
  levelOf: (xp: number) => number;
}): CelebrationPlan {
  const { after, levelOf } = args;
  const before = args.before ?? null;
  const local = [...args.local];
  const known = new Set<string>([
    ...local,
    ...(after.celebratedEvents ?? []),
    ...(before?.celebratedEvents ?? []),
  ]);

  const noRecord =
    after.celebratedEvents === undefined &&
    (before === null || before.celebratedEvents === undefined) &&
    local.length === 0;
  if (noRecord) {
    const base = before ?? after;
    for (const c of celebrationCandidates(base, levelOf(base.xp ?? 0))) known.add(c.key);
  }

  const fresh = celebrationCandidates(after, levelOf(after.xp ?? 0)).filter(c => !known.has(c.key));
  for (const c of fresh) known.add(c.key);

  const seen = new Set<CelebrationEvent>();
  const events: CelebrationEvent[] = [];
  for (const ev of CELEBRATION_PRIORITY) {
    if (fresh.some(c => c.event === ev) && !seen.has(ev)) {
      seen.add(ev);
      events.push(ev);
    }
  }

  const celebrated = [...known].sort();
  const prior = [...new Set(after.celebratedEvents ?? [])].sort();
  const changed = celebrated.length !== prior.length || celebrated.some((k, i) => k !== prior[i]);
  return { events, celebrated, changed };
}

export interface CelebrationItem {
  key: string;
  emoji: string;
  title: string;
}

/**
 * The extra lines of a consolidated celebration: every event after the lead,
 * then the achievements unlocked at the same time.
 */
export function celebrationAlso(
  events: CelebrationEvent[],
  achievements: { id: string; title: string }[] = [],
): CelebrationItem[] {
  return [
    ...events.slice(1).map(e => ({ key: e, emoji: CELEBRATION_CONFIGS[e].emoji, title: CELEBRATION_CONFIGS[e].title })),
    ...achievements
      .filter(a => !a.id.endsWith('_eligible'))
      .map(a => ({ key: `achievement_${a.id}`, emoji: '🏅', title: a.title })),
  ];
}

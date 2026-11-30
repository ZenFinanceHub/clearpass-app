import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { uiV2 } from '@/src/uiFlags';
import { Icon } from '@/src/ui/Icon';
import { PracticeHubV2 } from '@/src/practice/PracticeHubV2';
import { AskPipAboutThis } from '@/src/nav/AskPipAboutThis';
import { incorrectForAskPip } from '@/src/nav/askPip';
import {
  Achievement,
  applyCorrectAnswerToChallenge,
  DailyChallenge,
  didChallengeJustComplete,
  TopicCategory,
  Question,
  QuestionState,
  shouldShowChallengeBadge,
  UserProgress,
  XP_REWARDS,
  awardXp,
  checkAchievements,
  initQuestionState,
  updateQuestionState,
} from '@clearpass/core';
import { recordAnswer, selectPracticeQuestions, getDueQuestions, loadSRState } from '@/src/spacedRepetition';
import { addSessionToPracticeStats, learnerReadiness, mergePracticeStats, practiceStatsFromReviews } from '@/src/readinessData';
import { topicLookup } from '@/src/passProbability';
import { allQuestions, getQuestionById } from '@clearpass/content';
import {
  createFreshUserProgress,
  getBookmarkedQuestions,
  getWeakSpotQuestions,
  isBookmarked as checkIsBookmarked,
  loadQuestionStates,
  loadUserProgress,
  recordWeakSpotResult,
  clearWeakSpot,
  saveQuestionStates,
  saveSessionHistory,
  saveUserProgress,
  syncProgressToCloud,
  toggleBookmark,
  updateStudyStreak,
} from '@/src/storage';
import { submitSessionStats, getComparativeStats, type ComparativeStats } from '@/src/analytics';
import { playCorrect, playWrong } from '@/src/sounds';
import { cancelStreakProtectionNotification, rescheduleStudyNudges } from '@/src/notifications';
import { ReminderOffer, useReminderOffer } from '@/src/components/ReminderOffer';
import { FREE_QUESTION_LIMIT, isPremium } from '@/src/subscription';
import { afterAnswer, canStartSession } from '@/src/practiceFlow';
import { answeredTodayFrom, isLastFreeQuestion, practiceAllowanceLabel } from '@/src/freeAllowance';
import { paywallHref } from '@/src/paywallNav';
import { explainAnswer } from '@clearpass/ai';
import { getProxyUrl } from '@/src/proxyUrl';
import { getAccessToken } from '@/src/getAccessToken';
import { handleSessionExpired } from '@/src/handleSessionExpired';
import { TOPIC_LABELS } from '@/src/tutorNudges';
import { claimCelebrations, type Celebration } from '@/src/celebrations';
import { hasStreakMilestone, maybeRequestReview, ReviewTrigger } from '@/src/reviewPrompt';
import { Pip } from '@/src/components/Pip';
import { PaywallPrompt } from '@/src/components/PaywallPrompt';
import { testDateUrgencyLine } from '@/src/conversion';
import { logFunnelEvent, logFunnelEventOnce } from '@/src/funnel';
import { practicePhaseEvents } from '@/src/analyticsEvents';
import { CelebrationModal } from '@/src/components/CelebrationModal';
import { ShareCardModal } from '@/src/components/ShareableCard';
import { MarkdownText } from '@/src/components/MarkdownText';
import { OfflineBanner } from '@/src/components/OfflineBanner';
import * as Speech from 'expo-speech';
import * as Haptics from 'expo-haptics';
import { useAccessibility } from '@/src/AccessibilityContext';
import { useTheme } from '@/src/theme';
import { Colors } from '@/src/constants/theme';
import { AnswerOptions, LABELS } from '@/src/components/AnswerOptions';
import { quizColors } from '@/src/design/quizColors';

const SESSION_SIZE = 10;
const BATTLE_PER_TOPIC = 5;
const BATTLE_ADVANCE_MS = 1000;

const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY ?? '';

const TOPIC_EMOJI: Record<TopicCategory, string> = {
  [TopicCategory.Alertness]: '👁',
  [TopicCategory.Attitude]: '❤',
  [TopicCategory.SafetyAndYourVehicle]: '🔧',
  [TopicCategory.SafetyMargins]: '📏',
  [TopicCategory.HazardAwareness]: '⚠',
  [TopicCategory.VulnerableRoadUsers]: '🚶',
  [TopicCategory.OtherTypes]: '🚛',
  [TopicCategory.VehicleHandling]: '🚗',
  [TopicCategory.MotorwayRules]: '🛣',
  [TopicCategory.RulesOfTheRoad]: '📋',
  [TopicCategory.RoadAndTrafficSigns]: '🚦',
  [TopicCategory.DocumentsAndRegulations]: '📄',
  [TopicCategory.AccidentsAndEmergencies]: '🚨',
  [TopicCategory.VehicleLoading]: '📦',
};

/** UX-R item 3: theme-aware question card (was always white: Dark Mode question text vanished). */
function questionCardColors(theme: ReturnType<typeof useTheme>) {
  const q = quizColors(theme);
  return { backgroundColor: q.card, borderColor: q.cardBorder, borderLeftColor: q.cardAccent, borderWidth: q.hairline };
}

function questionNeedsImage(q: Question): boolean {
  const hay = (q.questionText + ' ' + q.options.join(' ')).toLowerCase();
  return /this lorry|this picture|this sign|this vehicle|this car|this road|\(arrowed [abcd]\)|shown (in|here)|in this (image|photo|picture)/.test(hay);
}

function DailyChallengeQuestionBadge({
  dailyChallenge,
  topicCategory,
  justCompleted,
}: {
  dailyChallenge: DailyChallenge | null;
  topicCategory: TopicCategory;
  justCompleted: boolean;
}) {
  if (justCompleted && dailyChallenge) {
    return (
      <View style={styles.challengeBadgeComplete}>
        <Text style={styles.challengeBadgeCompleteText}>
          {'🎉 Daily Challenge complete! +'}{dailyChallenge.xpReward}{' XP'}
        </Text>
      </View>
    );
  }
  if (!shouldShowChallengeBadge(dailyChallenge, topicCategory)) return null;
  const dc = dailyChallenge!;
  let message: React.ReactNode;
  if (dc.challengeType === 'anyQuestions') {
    message = "Counts toward today's challenge";
  } else if (dc.challengeType === 'practiceScore') {
    message = `Score ${dc.targetCount}+ this session for today's challenge`;
  } else {
    message = (
      <>
        {"Counts toward today's challenge ("}{dc.currentCount}{'/'}{dc.targetCount}{')'}
      </>
    );
  }
  return (
    <View style={styles.challengeBadge}>
      <Text style={styles.challengeBadgeText}>{message}</Text>
    </View>
  );
}

type Phase = 'start' | 'loading' | 'quiz' | 'results' | 'battle' | 'battleResults' | 'dailyLimit' | 'noBookmarks' | 'speedRound' | 'speedRoundResults' | 'weakSpot' | 'weakSpotResults';

/** A question answered incorrectly, for the ui_v2 "Ask Pip about this" review. */
type IncorrectAnswer = { question: Question; selectedIndex: number | null };

type SessionResult = {
  question: Question;
  selectedIndex: number;
  correct: boolean;
};

type BattleDisplay = {
  idx: number;
  selected: number | null;
  combo: number;
  maxCombo: number;
  score: number;
};

export default function PracticeScreen() {
  const { mode, topic, t: topicNonce } = useLocalSearchParams<{ mode?: string; topic?: string; t?: string }>();
  // ClearPass 2.0 (ui_v2 only): Home's "Practise <topic>" opens a session on
  // that topic directly (?topic=<TopicCategory>&t=<nonce>). With the flag off
  // the param is ignored, so behaviour is unchanged.
  const topicFilter: TopicCategory | null =
    uiV2 && topic && (Object.values(TopicCategory) as string[]).includes(topic) ? (topic as TopicCategory) : null;

  const [phase, setPhase] = useState<Phase>('start');
  // Set when this session ended because the free daily limit was reached:
  // the results screen then also shows the limit message + upgrade CTA.
  const [limitReached, setLimitReached] = useState(false);
  // "N of 10 free questions left today" on the start screen (null = Pro).
  const [allowanceLabel, setAllowanceLabel] = useState<string | null>(null);
  const reminderOffer = useReminderOffer(phase === 'dailyLimit' || (phase === 'results' && limitReached));

  const [questions, setQuestions] = useState<Question[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [sessionResults, setSessionResults] = useState<SessionResult[]>([]);
  const [aiExplanation, setAiExplanation] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiSessionExpired, setAiSessionExpired] = useState(false);
  const [aiRateLimited, setAiRateLimited] = useState<{ isPro: boolean } | null>(null);
  const [showSRButtons, setShowSRButtons] = useState(false);
  const srRecordedRef = useRef(false);

  const [xpGained, setXpGained] = useState(0);
  const [newAchievements, setNewAchievements] = useState<Achievement[]>([]);

  const [battleDisplay, setBattleDisplay] = useState<BattleDisplay>({
    idx: 0,
    selected: null,
    combo: 0,
    maxCombo: 0,
    score: 0,
  });
  const [battleXpEarned, setBattleXpEarned] = useState(0);
  const [battleNewAchievements, setBattleNewAchievements] = useState<Achievement[]>([]);

  const [speedDisplay, setSpeedDisplay] = useState<{ timeLeft: number; idx: number; selected: number | null }>({ timeLeft: 90, idx: 0, selected: null });
  const [speedFinalResults, setSpeedFinalResults] = useState<SessionResult[]>([]);
  const [speedXpGained, setSpeedXpGained] = useState(0);
  const [speedTimeUsed, setSpeedTimeUsed] = useState(0);

  const [weakSpotCount, setWeakSpotCount] = useState(0);
  const [dueCount, setDueCount] = useState(0);
  const [weakDisplay, setWeakDisplay] = useState<{
    selected: number | null;
    consecutive: number;
    clearedCount: number;
    totalCount: number;
    showCleared: boolean;
  }>({ selected: null, consecutive: 0, clearedCount: 0, totalCount: 0, showCleared: false });
  const [weakFinalCleared, setWeakFinalCleared] = useState<Question[]>([]);
  const [weakXpGained, setWeakXpGained] = useState(0);

  const [sessionTopic, setSessionTopic] = useState<string | null>(null);
  const [sessionPct, setSessionPct] = useState(0);

  const [sessionStreakDays, setSessionStreakDays] = useState(0);
  const [sessionTutorNudge, setSessionTutorNudge] = useState<{ topic: string; topicKey: string } | null>(null);
  const reviewTriggerRef = useRef<ReviewTrigger | null>(null);
  const [activeCelebration, setActiveCelebration] = useState<Celebration | null>(null);

  const [dailyChallengeDisplay, setDailyChallengeDisplay] = useState<DailyChallenge | null>(null);
  const [challengeJustCompletedFlash, setChallengeJustCompletedFlash] = useState(false);

  const { settings } = useAccessibility();
  const theme = useTheme();

  const [currentBookmarked, setCurrentBookmarked] = useState(false);
  const sessionStartTimeRef = useRef<number>(0);

  const questionStatesRef = useRef<Record<string, QuestionState>>({});
  const userProgressRef = useRef<UserProgress | null>(null);
  const resultsRef = useRef<SessionResult[]>([]);
  const dailyCountRef = useRef(0);

  const battleQsRef = useRef<Question[]>([]);
  const battleWeakTopicsRef = useRef<TopicCategory[]>([]);
  const battleIdxRef = useRef(0);
  const battleComboRef = useRef(0);
  const battleMaxComboRef = useRef(0);
  const battleScoreRef = useRef(0);
  const battleAnsweredRef = useRef(false);
  const battleCancelledRef = useRef(false);
  // Every Battle answer, for the ui_v2 "Ask Pip about this" review on the results screen.
  const battleAttemptsRef = useRef<SessionResult[]>([]);

  const speedQsRef = useRef<Question[]>([]);
  const speedIdxRef = useRef(0);
  const speedResultsRef2 = useRef<SessionResult[]>([]);
  const speedTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const speedTimeRef = useRef(90);
  const speedAnsweredRef2 = useRef(false);
  const speedEndedRef = useRef(false);
  const speedStartMsRef = useRef(0);

  type WeakItem = { question: Question; consecutive: number };
  const weakQueueRef   = useRef<WeakItem[]>([]);
  const weakOrigRef    = useRef<Question[]>([]);
  const weakClearedRef = useRef<Set<string>>(new Set());
  const weakAnsweredRef3 = useRef(false);
  const weakAttemptsRef  = useRef(0);
  // Every Weak Spots answer, for the ui_v2 "Ask Pip about this" review on the results screen.
  const weakAnswersRef = useRef<SessionResult[]>([]);

  // Clear the daily-challenge-complete flash once the next question loads
  useEffect(() => {
    setChallengeJustCompletedFlash(false);
  }, [currentIndex, battleDisplay.idx]);

  useEffect(() => {
    // Same count and reset rule startSession gates on (src/freeAllowance).
    void loadUserProgress().then((p) => {
      const today = new Date().toISOString().split('T')[0];
      setAllowanceLabel(practiceAllowanceLabel(p?.isPro ?? false, answeredTodayFrom(p, today)));
    }).catch(() => setAllowanceLabel(null));
    void getWeakSpotQuestions().then(ids => setWeakSpotCount(ids.length));
    void getDueQuestions(allQuestions.map(q => q.id), 100).then(ids => setDueCount(ids.length));
  }, [phase === 'start' ? phase : null]);

  // Auto-speak question + options when a new question loads (no answer yet)
  useEffect(() => {
    if (phase !== 'quiz' || !settings.textToSpeech || questions.length === 0 || selectedIndex !== null) return;
    const q = questions[currentIndex];
    if (!q) return;
    const opts = q.options.map((opt, i) => `Option ${LABELS[i]}: ${opt}`).join('. ');
    Speech.stop();
    Speech.speak(`${q.questionText}. ${opts}`, { language: 'en-GB' });
    return () => { Speech.stop(); };
  }, [phase, currentIndex, questions, settings.textToSpeech]); // selectedIndex intentionally omitted — stopping is handled in handleAnswer

  // Speak result when answer is revealed
  useEffect(() => {
    if (phase !== 'quiz' || !settings.textToSpeech || selectedIndex === null || questions.length === 0) return;
    const q = questions[currentIndex];
    if (!q) return;
    const verdict = selectedIndex === q.correctIndex ? 'Correct!' : 'Incorrect.';
    Speech.stop();
    Speech.speak(`${verdict} ${q.explanation}`, { language: 'en-GB' });
  }, [phase, currentIndex, questions, settings.textToSpeech, selectedIndex]);

  // Sync bookmark state when question changes
  useEffect(() => {
    if (phase !== 'quiz' || questions.length === 0) return;
    const q = questions[currentIndex];
    if (!q) return;
    void checkIsBookmarked(q.id).then(setCurrentBookmarked);
  }, [phase, currentIndex, questions]);

  async function handleToggleBookmark() {
    const q = questions[currentIndex];
    if (!q) return;
    const nowBookmarked = await toggleBookmark(q.id);
    setCurrentBookmarked(nowBookmarked);
  }

  // Analytics: mode entered (feature_used), results shown, session finished.
  // Derived from phase changes so the session flow itself is untouched.
  const prevPhaseRef = useRef<Phase>(phase);
  useEffect(() => {
    const prev = prevPhaseRef.current;
    prevPhaseRef.current = phase;
    const ev = practicePhaseEvents(prev, phase, {
      modeParam: mode,
      isPro: userProgressRef.current?.isPro ?? false,
      dailyCount: dailyCountRef.current,
      freeLimit: FREE_QUESTION_LIMIT,
    });
    if (ev.featureUsed) logFunnelEvent('feature_used', { feature: ev.featureUsed });
    if (ev.resultsViewed) logFunnelEvent('practice_results_viewed', ev.resultsViewed);
    if (ev.sessionCompleted) logFunnelEventOnce('first_session_completed', ev.sessionCompleted);
  }, [phase, mode]);

  // Routes to the paywall screen, which is the single place that decides
  // (via src/purchaseGate) whether that means Stripe Checkout or an iOS
  // coming-soon state.
  function handleProUpgrade() {
    router.push(paywallHref('practice', '/(tabs)/practice') as never);
  }

  async function startSession() {
    void cancelStreakProtectionNotification();
    setActiveCelebration(null); // never carry the last session's celebration into this one
    const [statesMap, loaded] = await Promise.all([
      loadQuestionStates(),
      loadUserProgress(),
    ]);

    questionStatesRef.current = statesMap;
    const today = new Date().toISOString().split('T')[0];
    const base = loaded ?? createFreshUserProgress();
    const isNewDay = base.lastStudied.split('T')[0] !== today;
    const progress = isNewDay ? { ...base, dailyQuestionsAnswered: 0 } : base;
    userProgressRef.current = progress;
    dailyCountRef.current = progress.dailyQuestionsAnswered ?? 0;
    setDailyChallengeDisplay(progress.dailyChallenge ?? null);
    setChallengeJustCompletedFlash(false);

    setLimitReached(false);
    if (!canStartSession({ answeredToday: dailyCountRef.current, limit: FREE_QUESTION_LIMIT, isPremium: progress.isPro ?? false })) {
      logFunnelEvent('daily_limit_hit', { at: 'session_start' });
      setPhase('dailyLimit');
      return;
    }

    let sessionQuestions: Question[];
    if (mode === 'bookmarked') {
      const bookmarkedIds = await getBookmarkedQuestions();
      const all = bookmarkedIds
        .map((id) => getQuestionById(id))
        .filter((q): q is Question => q !== undefined);
      sessionQuestions = all.sort(() => Math.random() - 0.5).slice(0, SESSION_SIZE);
      if (sessionQuestions.length === 0) {
        setPhase('noBookmarks');
        return;
      }
    } else if (mode === 'review') {
      const dueIds = await getDueQuestions(allQuestions.map(q => q.id), SESSION_SIZE);
      sessionQuestions = dueIds
        .map(id => getQuestionById(id))
        .filter((q): q is Question => q !== undefined);
      if (sessionQuestions.length === 0) {
        sessionQuestions = await selectPracticeQuestions(allQuestions, SESSION_SIZE);
      }
    } else if (topicFilter) {
      sessionQuestions = await selectPracticeQuestions(allQuestions.filter((q) => q.topicCategory === topicFilter), SESSION_SIZE);
    } else {
      sessionQuestions = await selectPracticeQuestions(allQuestions, SESSION_SIZE);
    }
    sessionStartTimeRef.current = Date.now();

    resultsRef.current = [];
    setSessionResults([]);
    setCurrentIndex(0);
    setSelectedIndex(null);
    setAiExplanation(null);
    setAiSessionExpired(false);
    setAiRateLimited(null);
    setAiLoading(false);
    setXpGained(0);
    setNewAchievements([]);
    setSessionTutorNudge(null);
    setQuestions(sessionQuestions);
    setPhase(sessionQuestions.length > 0 ? 'quiz' : 'results');
  }

  // ui_v2: auto-start a topic session once per Home tap (keyed on the nonce),
  // only from the start/results screens so an in-progress quiz is never discarded.
  const topicAutoStartRef = useRef<string | null>(null);
  useEffect(() => {
    if (!topicFilter) return;
    const key = `${topicFilter}:${topicNonce ?? ''}`;
    if (topicAutoStartRef.current === key) return;
    if (phase !== 'start' && phase !== 'results') return;
    topicAutoStartRef.current = key;
    setPhase('loading');
    void startSession(); // captures this render's topicFilter
    // Clear the params so a later plain "Start" isn't silently topic-filtered.
    router.setParams({ topic: undefined, t: undefined } as never);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topicFilter, topicNonce, phase]);

  // ui_v2: the Learn hub opens Battle Mode, Speed Round or Weak Spots directly
  // (?launch=battle|speed|weakspots&t=<nonce>), calling the same start
  // functions as the buttons on the start screen. Same once-per-tap and
  // start/results-only rules as the topic launcher. Ignored with the flag off.
  const { launch } = useLocalSearchParams<{ launch?: string }>();
  const launchAutoStartRef = useRef<string | null>(null);
  useEffect(() => {
    if (!uiV2 || (launch !== 'battle' && launch !== 'speed' && launch !== 'weakspots')) return;
    const key = `${launch}:${topicNonce ?? ''}`;
    if (launchAutoStartRef.current === key) return;
    if (phase !== 'start' && phase !== 'results') return;
    launchAutoStartRef.current = key;
    if (launch === 'battle') void startBattle();
    else if (launch === 'speed') startSpeedRound();
    else void startWeakSpotDrill(); // stays on the start screen if there are too few weak spots
    router.setParams({ launch: undefined, t: undefined } as never);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [launch, topicNonce, phase]);

  async function startBattle() {
    const progress = (await loadUserProgress()) ?? createFreshUserProgress();
    userProgressRef.current = progress;
    setDailyChallengeDisplay(progress.dailyChallenge ?? null);
    setChallengeJustCompletedFlash(false);

    const weakTopics = Object.values(TopicCategory)
      .sort((a, b) => (progress.topicScores[a] ?? 0) - (progress.topicScores[b] ?? 0))
      .slice(0, 3);

    battleWeakTopicsRef.current = weakTopics;

    const qs: Question[] = [];
    for (const topic of weakTopics) {
      const pool = allQuestions
        .filter((q) => q.topicCategory === topic)
        .sort(() => Math.random() - 0.5)
        .slice(0, BATTLE_PER_TOPIC);
      qs.push(...pool);
    }
    const shuffled = qs.sort(() => Math.random() - 0.5);

    battleQsRef.current = shuffled;
    battleIdxRef.current = 0;
    battleComboRef.current = 0;
    battleMaxComboRef.current = 0;
    battleScoreRef.current = 0;
    battleAnsweredRef.current = false;
    battleCancelledRef.current = false;
    battleAttemptsRef.current = [];

    setBattleDisplay({ idx: 0, selected: null, combo: 0, maxCombo: 0, score: 0 });
    setBattleXpEarned(0);
    setBattleNewAchievements([]);
    setPhase('battle');
  }

  function handleBattleAnswer(optionIndex: number) {
    if (battleAnsweredRef.current) return;
    battleAnsweredRef.current = true;
    logFunnelEventOnce('first_question_answered', { source: 'battle' });

    const capturedIdx = battleIdxRef.current;
    const q = battleQsRef.current[capturedIdx];
    if (!q) return;

    const isCorrect = optionIndex === q.correctIndex;
    battleAttemptsRef.current.push({ question: q, selectedIndex: optionIndex, correct: isCorrect });
    applyDailyChallengeProgress(q, isCorrect);
    void recordWeakSpotResult(q.id, isCorrect);
    void recordAnswer(q.id, isCorrect, false);
    const newCombo = isCorrect ? battleComboRef.current + 1 : 0;
    const multiplier = Math.min(Math.max(newCombo, 1), 5);
    const gained = isCorrect ? multiplier : 0;

    battleComboRef.current = newCombo;
    if (newCombo > battleMaxComboRef.current) {
      battleMaxComboRef.current = newCombo;
    }
    battleScoreRef.current += gained;

    setBattleDisplay({
      idx: capturedIdx,
      selected: optionIndex,
      combo: newCombo,
      maxCombo: battleMaxComboRef.current,
      score: battleScoreRef.current,
    });

    setTimeout(() => {
      if (battleCancelledRef.current) return;
      const nextIdx = capturedIdx + 1;
      if (nextIdx >= battleQsRef.current.length) {
        void finaliseBattle();
      } else {
        battleIdxRef.current = nextIdx;
        battleAnsweredRef.current = false;
        setBattleDisplay({
          idx: nextIdx,
          selected: null,
          combo: battleComboRef.current,
          maxCombo: battleMaxComboRef.current,
          score: battleScoreRef.current,
        });
      }
    }, BATTLE_ADVANCE_MS);
  }

  async function finaliseBattle() {
    const score = battleScoreRef.current;
    const xpEarned = score >= 10 ? XP_REWARDS.BATTLE_MODE_WIN : 0;

    let progress = userProgressRef.current ?? createFreshUserProgress();
    progress = updateStudyStreak(progress);

    if (xpEarned > 0) {
      progress = awardXp(progress, xpEarned);
    }

    const battleRecord = {
      date: new Date().toISOString(),
      score,
      topicsUsed: battleWeakTopicsRef.current.map((t) => String(t)),
    };
    progress = {
      ...progress,
      battleModeHistory: [...(progress.battleModeHistory ?? []), battleRecord],
    };

    const { newAchievements: unlocked, updatedProgress } = checkAchievements(progress);
    userProgressRef.current = updatedProgress;
    await saveUserProgress(updatedProgress);
    await syncProgressToCloud(updatedProgress);

    setBattleXpEarned(xpEarned);
    setBattleNewAchievements(unlocked);
    setPhase('battleResults');
  }

  function startSpeedRound() {
    void cancelStreakProtectionNotification();
    const qs = allQuestions.sort(() => Math.random() - 0.5).slice(0, 10);
    speedQsRef.current = qs;
    speedIdxRef.current = 0;
    speedResultsRef2.current = [];
    speedAnsweredRef2.current = false;
    speedEndedRef.current = false;
    speedTimeRef.current = 90;
    speedStartMsRef.current = Date.now();

    setSpeedDisplay({ timeLeft: 90, idx: 0, selected: null });
    setSpeedFinalResults([]);
    setSpeedXpGained(0);
    setSpeedTimeUsed(0);
    setPhase('speedRound');

    speedTimerRef.current = setInterval(() => {
      speedTimeRef.current -= 1;
      if (speedTimeRef.current <= 0) {
        if (speedTimerRef.current) { clearInterval(speedTimerRef.current); speedTimerRef.current = null; }
        void finaliseSpeedRound(true);
      } else {
        setSpeedDisplay(prev => ({ ...prev, timeLeft: speedTimeRef.current }));
      }
    }, 1000);
  }

  function handleSpeedAnswer(optionIndex: number) {
    if (speedAnsweredRef2.current || speedEndedRef.current) return;
    speedAnsweredRef2.current = true;
    logFunnelEventOnce('first_question_answered', { source: 'speed_round' });

    const q = speedQsRef.current[speedIdxRef.current];
    if (!q) return;
    const correct = optionIndex === q.correctIndex;
    void recordWeakSpotResult(q.id, correct);
    void recordAnswer(q.id, correct, false);

    if (settings.soundEffects) {
      if (correct) playCorrect(); else playWrong();
    }
    void (correct
      ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
      : Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error));

    speedResultsRef2.current = [...speedResultsRef2.current, { question: q, selectedIndex: optionIndex, correct }];
    setSpeedDisplay(prev => ({ ...prev, selected: optionIndex }));

    setTimeout(() => {
      if (speedEndedRef.current) return;
      const nextIdx = speedIdxRef.current + 1;
      if (nextIdx >= speedQsRef.current.length) {
        if (speedTimerRef.current) { clearInterval(speedTimerRef.current); speedTimerRef.current = null; }
        void finaliseSpeedRound(false);
      } else {
        speedIdxRef.current = nextIdx;
        speedAnsweredRef2.current = false;
        setSpeedDisplay(prev => ({ ...prev, idx: nextIdx, selected: null }));
      }
    }, 400);
  }

  async function finaliseSpeedRound(timerExpired: boolean) {
    if (speedEndedRef.current) return;
    speedEndedRef.current = true;

    const results = speedResultsRef2.current;
    const timeUsed = Math.round((Date.now() - speedStartMsRef.current) / 1000);
    const correctCount = results.filter(r => r.correct).length;
    const allCompleted = results.length === 10;

    let xp = correctCount * 5;
    if (allCompleted && timeUsed < 60) xp += 10;

    const progress = (await loadUserProgress()) ?? createFreshUserProgress();
    const streaked = updateStudyStreak(progress);
    const updated = awardXp(streaked, xp);
    await saveUserProgress(updated);
    await syncProgressToCloud(updated);

    void saveSessionHistory({
      date: new Date().toISOString(),
      score: correctCount,
      total: results.length,
      topic: 'Speed Round',
      durationSeconds: timeUsed,
    });

    setSpeedFinalResults(results);
    setSpeedXpGained(xp);
    setSpeedTimeUsed(timeUsed);
    setPhase('speedRoundResults');
  }

  async function startWeakSpotDrill() {
    void cancelStreakProtectionNotification();
    const ids = await getWeakSpotQuestions();
    const qs = ids.map(id => getQuestionById(id)).filter((q): q is Question => q !== undefined);
    if (qs.length < 5) { setPhase('start'); return; }

    const queue: WeakItem[] = qs.sort(() => Math.random() - 0.5).map(q => ({ question: q, consecutive: 0 }));
    weakQueueRef.current = queue;
    weakOrigRef.current = qs;
    weakClearedRef.current = new Set();
    weakAnsweredRef3.current = false;
    weakAttemptsRef.current = 0;
    weakAnswersRef.current = [];

    setWeakDisplay({ selected: null, consecutive: 0, clearedCount: 0, totalCount: qs.length, showCleared: false });
    setWeakFinalCleared([]);
    setWeakXpGained(0);
    setPhase('weakSpot');
  }

  function handleWeakAnswer(optionIndex: number) {
    if (weakAnsweredRef3.current) return;
    weakAnsweredRef3.current = true;
    logFunnelEventOnce('first_question_answered', { source: 'weak_spots' });
    weakAttemptsRef.current += 1;

    const item = weakQueueRef.current[0];
    if (!item) return;
    const correct = optionIndex === item.question.correctIndex;
    weakAnswersRef.current.push({ question: item.question, selectedIndex: optionIndex, correct });

    if (settings.soundEffects) { if (correct) playCorrect(); else playWrong(); }
    void (correct
      ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
      : Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error));
    void recordWeakSpotResult(item.question.id, correct);

    const newConsecutive = correct ? item.consecutive + 1 : 0;
    setWeakDisplay(prev => ({ ...prev, selected: optionIndex, consecutive: newConsecutive }));

    const maxAttempts = weakOrigRef.current.length * 6;
    if (weakAttemptsRef.current >= maxAttempts) {
      setTimeout(() => { void finaliseWeakSpot(); }, 400);
      return;
    }

    setTimeout(() => {
      weakQueueRef.current.shift();

      if (correct && newConsecutive >= 3) {
        weakClearedRef.current.add(item.question.id);
        void clearWeakSpot(item.question.id);
        setWeakDisplay(prev => ({
          ...prev,
          showCleared: true,
          clearedCount: weakClearedRef.current.size,
        }));
        setTimeout(() => {
          if (weakQueueRef.current.length === 0) {
            void finaliseWeakSpot();
          } else {
            const next = weakQueueRef.current[0]!;
            weakAnsweredRef3.current = false;
            setWeakDisplay(prev => ({
              ...prev,
              selected: null,
              showCleared: false,
              consecutive: next.consecutive,
              clearedCount: weakClearedRef.current.size,
            }));
          }
        }, 700);
      } else {
        weakQueueRef.current.push({ ...item, consecutive: newConsecutive });
        if (weakQueueRef.current.length === 0) {
          void finaliseWeakSpot();
        } else {
          const next = weakQueueRef.current[0]!;
          weakAnsweredRef3.current = false;
          setWeakDisplay(prev => ({
            ...prev,
            selected: null,
            showCleared: false,
            consecutive: next.consecutive,
          }));
        }
      }
    }, 400);
  }

  async function finaliseWeakSpot() {
    const clearedQuestions = weakOrigRef.current.filter(q => weakClearedRef.current.has(q.id));
    const xp = clearedQuestions.length * 15;
    const progress = (await loadUserProgress()) ?? createFreshUserProgress();
    const updated = awardXp(progress, xp);
    await saveUserProgress(updated);
    await syncProgressToCloud(updated);
    setWeakFinalCleared(clearedQuestions);
    setWeakXpGained(xp);
    setPhase('weakSpotResults');
  }

  async function handlePlayAgain() {
    setPhase('start');
  }

  function exitBattle() {
    battleCancelledRef.current = true;
    setPhase('start');
  }

  function applyDailyChallengeProgress(question: Question, correct: boolean) {
    if (!correct) return;
    const progress = userProgressRef.current;
    if (!progress) return;
    const dc = progress.dailyChallenge;
    const today = new Date().toISOString().split('T')[0];
    if (!dc || dc.date !== today) return;

    const updatedDc = applyCorrectAnswerToChallenge(dc, question.topicCategory);
    if (updatedDc === dc) return;

    const justCompleted = didChallengeJustComplete(dc, updatedDc);
    let updatedProgress: UserProgress = { ...progress, dailyChallenge: updatedDc };
    if (justCompleted) {
      updatedProgress = awardXp(updatedProgress, XP_REWARDS.DAILY_CHALLENGE);
    }
    userProgressRef.current = updatedProgress;
    setDailyChallengeDisplay(updatedDc);
    if (justCompleted) setChallengeJustCompletedFlash(true);
    void saveUserProgress(updatedProgress);
  }

  const handleAnswer = useCallback(
    async (optionIndex: number) => {
      if (selectedIndex !== null) return;
      logFunnelEventOnce('first_question_answered', { source: 'practice' });
      Speech.stop();

      const question = questions[currentIndex];
      const correct = optionIndex === question.correctIndex;
      applyDailyChallengeProgress(question, correct);

      const existing =
        questionStatesRef.current[question.id] ?? initQuestionState(question.id);
      const updated = updateQuestionState(existing, correct, correct ? 4 : 1);
      questionStatesRef.current = {
        ...questionStatesRef.current,
        [question.id]: updated,
      };

      const result: SessionResult = { question, selectedIndex: optionIndex, correct };
      resultsRef.current = [...resultsRef.current, result];

      if (settings.soundEffects) {
        if (correct) playCorrect(); else playWrong();
      }
      void (correct
        ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
        : Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error));

      void recordWeakSpotResult(question.id, correct);

      setSelectedIndex(optionIndex);
      setSessionResults(resultsRef.current);

      // SR: auto-record wrong answers; correct answers wait for Easy/Hard tap
      srRecordedRef.current = false;
      if (!correct) {
        void recordAnswer(question.id, false, false);
        srRecordedRef.current = true;
      } else {
        setShowSRButtons(true);
      }

      await saveQuestionStates(questionStatesRef.current);
    },
    [selectedIndex, questions, currentIndex],
  );

  function handleSRRecord(wasHard: boolean) {
    if (srRecordedRef.current) return;
    const question = questions[currentIndex];
    srRecordedRef.current = true;
    setShowSRButtons(false);
    void recordAnswer(question.id, true, wasHard);
  }

  const handleNext = useCallback(async () => {
    Speech.stop();
    // Auto-record easy if user skipped the SR rating on a correct answer
    if (!srRecordedRef.current && selectedIndex !== null) {
      const q = questions[currentIndex];
      if (q && selectedIndex === q.correctIndex) {
        void recordAnswer(q.id, true, false);
      }
    }
    srRecordedRef.current = false;
    setShowSRButtons(false);

    dailyCountRef.current += 1;
    // isPremium() only matters once the free limit is reached.
    const premium = dailyCountRef.current >= FREE_QUESTION_LIMIT ? await isPremium() : false;
    const next = afterAnswer({
      answeredToday: dailyCountRef.current,
      limit: FREE_QUESTION_LIMIT,
      isPremium: premium,
      isLastQuestion: currentIndex + 1 >= questions.length,
    });
    if (next.phase === 'results') {
      await finaliseSession();
      if (next.limitReached) {
        logFunnelEvent('daily_limit_hit', { at: 'mid_session' });
        setLimitReached(true);
      }
      setPhase('results');
    } else {
      setCurrentIndex((i) => i + 1);
      setSelectedIndex(null);
      setAiExplanation(null);
      setAiSessionExpired(false);
      setAiRateLimited(null);
      setAiLoading(false);
    }
  }, [currentIndex, questions, questions.length, selectedIndex]);

  const handleExplain = useCallback(async () => {
    if (aiLoading || aiExplanation !== null) return;
    const q = questions[currentIndex];
    if (selectedIndex === null) return;
    setAiLoading(true);
    const accessToken = await getAccessToken();
    const result = await explainAnswer(
      q.questionText,
      q.options,
      q.correctIndex,
      selectedIndex,
      ANTHROPIC_API_KEY,
      accessToken,
      getProxyUrl(),
    );
    if (result.status === 'unauthorized') {
      setAiSessionExpired(true);
    } else if (result.status === 'rate_limited') {
      setAiRateLimited({ isPro: result.isPro });
    } else {
      setAiExplanation(result.text);
    }
    setAiLoading(false);
  }, [aiLoading, aiExplanation, questions, currentIndex, selectedIndex]);

  async function finaliseSession() {
    const results = resultsRef.current;
    const progress = userProgressRef.current ?? createFreshUserProgress();
    // Hoisted from further down (where saveSessionHistory still uses it) so
    // the timeMinutes challenge below can use the real duration instead of a
    // flat per-session guess.
    const durationSeconds = Math.round((Date.now() - sessionStartTimeRef.current) / 1000);

    const topicData: Partial<Record<TopicCategory, { correct: number; total: number }>> = {};
    for (const { question, correct } of results) {
      const cat = question.topicCategory;
      if (!topicData[cat]) topicData[cat] = { correct: 0, total: 0 };
      topicData[cat]!.total += 1;
      if (correct) topicData[cat]!.correct += 1;
    }

    const updatedScores = { ...progress.topicScores };
    for (const [cat, data] of Object.entries(topicData) as [
      TopicCategory,
      { correct: number; total: number },
    ][]) {
      const sessionAccuracy = Math.round((data.correct / data.total) * 100);
      const existing = updatedScores[cat] ?? 0;
      updatedScores[cat] =
        existing === 0
          ? sessionAccuracy
          : Math.round(existing * 0.6 + sessionAccuracy * 0.4);
    }

    const streaked = updateStudyStreak(progress);
    const correctCount = results.filter((r) => r.correct).length;

    let updated: UserProgress = {
      ...streaked,
      topicScores: updatedScores,
      totalQuestionsAnswered: progress.totalQuestionsAnswered + results.length,
      lastStudied: new Date().toISOString(),
      dailyQuestionsAnswered: (progress.dailyQuestionsAnswered ?? 0) + results.length,
    };
    // Synced practice summary for the pass probability (src/readinessData.ts):
    // this session's answers, merged with the device's spaced-repetition
    // state for distinct questions (and any history from before the summary).
    try {
      const sr = await loadSRState();
      updated.practiceStats = mergePracticeStats(
        addSessionToPracticeStats(progress.practiceStats, results.map(({ question, correct }) => ({ topic: question.topicCategory, correct }))),
        practiceStatsFromReviews(sr.reviews, topicLookup(allQuestions)),
      );
    } catch {
      updated.practiceStats = addSessionToPracticeStats(progress.practiceStats, results.map(({ question, correct }) => ({ topic: question.topicCategory, correct })));
    }
    updated.readinessScore = learnerReadiness(updated).value; // D24: the shared readiness estimate

    let xpThisSession = XP_REWARDS.PRACTICE_COMPLETED;
    if (correctCount === SESSION_SIZE) {
      xpThisSession += XP_REWARDS.PRACTICE_PERFECT;
      if (!(updated.achievements ?? []).includes('perfect_ten_eligible')) {
        updated = {
          ...updated,
          achievements: [...(updated.achievements ?? []), 'perfect_ten_eligible'],
        };
      }
    }
    updated = awardXp(updated, xpThisSession);

    const today = new Date().toISOString().split('T')[0];
    const dc = updated.dailyChallenge;
    if (dc && dc.date === today && !dc.completed) {
      let newCount = dc.currentCount;

      if (dc.challengeType === 'anyQuestions') {
        newCount = Math.min(newCount + correctCount, dc.targetCount);
      } else if (dc.challengeType === 'practiceScore') {
        if (correctCount >= dc.targetCount) newCount = dc.targetCount;
      } else if (dc.challengeType === 'timeMinutes') {
        // Floored, not rounded to nearest — matches this app's existing
        // preference (see the hazard screen's "to pass" stat pill) for
        // never overstating progress. A session under 60s contributes 0
        // whole minutes; minutes still accumulate across sessions today
        // since currentCount persists between sessions.
        newCount = Math.min(newCount + Math.floor(durationSeconds / 60), dc.targetCount);
      }

      const justCompleted = newCount >= dc.targetCount;
      if (justCompleted) {
        updated = awardXp(updated, XP_REWARDS.DAILY_CHALLENGE);
        xpThisSession += XP_REWARDS.DAILY_CHALLENGE;
      }
      updated = {
        ...updated,
        dailyChallenge: { ...dc, currentCount: newCount, completed: justCompleted },
      };
    }

    const { newAchievements: unlocked, updatedProgress: achieved } = checkAchievements(updated);
    // Everything this session reached is one celebration, recorded on the
    // progress saved just below so it is never shown again (any device).
    let final = achieved;
    let celebration: Celebration | null = null;
    try {
      const claimed = await claimCelebrations(achieved, { before: progress, achievements: unlocked });
      final = claimed.progress;
      celebration = claimed.celebration;
    } catch {}
    userProgressRef.current = final;
    await saveUserProgress(final);
    await syncProgressToCloud(final);
    // Today's reminder is no longer needed; rebuild the plan from now.
    void rescheduleStudyNudges();

    const topicKeys = Object.keys(topicData) as TopicCategory[];
    const sessionTopic = topicKeys.length === 1 ? (TOPIC_LABELS[topicKeys[0]] ?? 'Mixed') : 'Mixed';
    void saveSessionHistory({ date: new Date().toISOString(), score: correctCount, total: results.length, topic: sessionTopic, durationSeconds });

    setXpGained(xpThisSession);
    setNewAchievements(unlocked);
    setSessionStreakDays(final.studyStreakDays ?? 0);

    const singleTopic = topicKeys.length === 1 ? (TOPIC_LABELS[topicKeys[0]] ?? null) : null;
    setSessionTopic(singleTopic);
    setSessionPct(results.length > 0 ? Math.round((correctCount / results.length) * 100) : 0);
    if (singleTopic) void submitSessionStats(singleTopic, correctCount, results.length);

    const strugglingEntry = Object.entries(topicData).find(
      ([, data]) => data.total >= 2 && data.correct / data.total < 0.5,
    );
    if (strugglingEntry) {
      const [topicKey] = strugglingEntry;
      setSessionTutorNudge({
        topic: TOPIC_LABELS[topicKey as TopicCategory] ?? topicKey,
        topicKey,
      });
    } else {
      setSessionTutorNudge(null);
    }

    if (celebration) {
      if (hasStreakMilestone(celebration.events)) reviewTriggerRef.current = 'streak_milestone';
      setActiveCelebration(celebration);
    }
  }

  function handleCelebDismiss() {
    setActiveCelebration(null);
    const trigger = reviewTriggerRef.current;
    reviewTriggerRef.current = null;
    if (trigger) void maybeRequestReview(trigger);
  }

  // ── Render ────────────────────────────────────────────────────────────────

  if (phase === 'start') {
    // UX-R item 11: ClearPass 2.0 Practice hub (same modes and handlers; it has its own OfflineBanner).
    if (uiV2) {
      return (
        <PracticeHubV2
          onStart={() => { setPhase('loading'); void startSession(); }}
          onBattle={() => void startBattle()}
          onSpeedRound={() => startSpeedRound()}
          onWeakSpot={() => void startWeakSpotDrill()}
          weakSpotCount={weakSpotCount}
          dueCount={dueCount}
          allowanceLabel={allowanceLabel}
        />
      );
    }
    return (
      <>
        <OfflineBanner />
        <StartView
          onStart={() => { setPhase('loading'); void startSession(); }}
          onBattle={() => void startBattle()}
          onSpeedRound={() => startSpeedRound()}
          onWeakSpot={() => void startWeakSpotDrill()}
          weakSpotCount={weakSpotCount}
          dueCount={dueCount}
          allowanceLabel={allowanceLabel}
        />
      </>
    );
  }

  if (phase === 'loading') {
    return (
      <View style={[styles.centered, { backgroundColor: theme.backgroundColor }]}>
        <ActivityIndicator size="large" color={Colors.indigo} />
        <Text style={styles.loadingText}>Loading questions...</Text>
      </View>
    );
  }

  if (phase === 'dailyLimit') {
    return (
      <View style={[styles.centered, { backgroundColor: theme.backgroundColor, gap: 16 }]} testID="practice-daily-limit">
        {reminderOffer.visible && <ReminderOffer context="daily_limit" onDone={reminderOffer.hide} />}
        <PaywallPrompt
          reason="daily_limit"
          urgencyLine={testDateUrgencyLine(userProgressRef.current)}
          onUpgrade={handleProUpgrade}
          onDismiss={() => setPhase('start')}
          dismissLabel="Back"
        />
        {/* The session that used up the allowance may have earned something:
            celebrate it here too (it was recorded but never shown, then
            replayed on another device). */}
        {activeCelebration && (
          <CelebrationModal event={activeCelebration.events[0]} also={activeCelebration.also} onDismiss={handleCelebDismiss} />
        )}
      </View>
    );
  }

  if (phase === 'noBookmarks') {
    return (
      <View style={[styles.centered, { backgroundColor: theme.backgroundColor }]}>
        <Pip size={90} mood="happy" />
        <Text style={styles.limitTitle}>No bookmarks yet</Text>
        <Text style={styles.limitBody}>
          {'Tap the 🔖 icon on any question to save it here for quick review later.'}
        </Text>
        <TouchableOpacity style={styles.limitBackBtn} onPress={() => setPhase('start')} activeOpacity={0.75}>
          <Text style={styles.limitBackText}>Back</Text>
        </TouchableOpacity>
      </View>
    );
  }

  if (phase === 'results') {
    return (
      <>
        <OfflineBanner />
        <ResultsScreen
          results={sessionResults}
          onPlayAgain={handlePlayAgain}
          xpGained={xpGained}
          newAchievements={newAchievements}
          tutorNudge={sessionTutorNudge}
          streakDays={sessionStreakDays}
          sessionTopic={sessionTopic}
          userAccuracyPct={sessionPct}
          limitNotice={limitReached ? (
            <View style={styles.limitNotice} testID="practice-limit-reached">
              <Text style={{ fontSize: 17, fontWeight: '700', color: theme.textColor, textAlign: 'center' }}>{"That's today's 10 free questions"}</Text>
              {reminderOffer.visible && <ReminderOffer context="daily_limit" onDone={reminderOffer.hide} />}
              <PaywallPrompt
                reason="daily_limit"
                urgencyLine={testDateUrgencyLine(userProgressRef.current)}
                onUpgrade={handleProUpgrade}
              />
            </View>
          ) : null}
        />
        {activeCelebration && (
          <CelebrationModal event={activeCelebration.events[0]} also={activeCelebration.also} onDismiss={handleCelebDismiss} />
        )}
      </>
    );
  }

  if (phase === 'battle') {
    const bq = battleQsRef.current[battleDisplay.idx];
    if (!bq) return null;
    return (
      <BattleView
        question={bq}
        questionIndex={battleDisplay.idx}
        totalQuestions={battleQsRef.current.length}
        selected={battleDisplay.selected}
        combo={battleDisplay.combo}
        score={battleDisplay.score}
        weakTopics={battleWeakTopicsRef.current}
        dailyChallenge={dailyChallengeDisplay}
        challengeJustCompleted={challengeJustCompletedFlash}
        onAnswer={handleBattleAnswer}
        onExit={exitBattle}
      />
    );
  }

  if (phase === 'speedRound') {
    const sq = speedQsRef.current[speedDisplay.idx];
    if (!sq) return null;
    return (
      <SpeedRoundView
        question={sq}
        questionIndex={speedDisplay.idx}
        totalQuestions={speedQsRef.current.length}
        selected={speedDisplay.selected}
        timeLeft={speedDisplay.timeLeft}
        onAnswer={handleSpeedAnswer}
        onExit={() => {
          speedEndedRef.current = true;
          if (speedTimerRef.current) { clearInterval(speedTimerRef.current); speedTimerRef.current = null; }
          setPhase('start');
        }}
      />
    );
  }

  if (phase === 'speedRoundResults') {
    return (
      <SpeedRoundResultsView
        results={speedFinalResults}
        timeUsed={speedTimeUsed}
        xpGained={speedXpGained}
        onPlayAgain={() => startSpeedRound()}
        onBack={handlePlayAgain}
      />
    );
  }

  if (phase === 'weakSpot') {
    const wq = weakQueueRef.current[0];
    if (!wq) return null;
    return (
      <WeakSpotView
        question={wq.question}
        selected={weakDisplay.selected}
        consecutive={weakDisplay.consecutive}
        clearedCount={weakDisplay.clearedCount}
        totalCount={weakDisplay.totalCount}
        showCleared={weakDisplay.showCleared}
        onAnswer={handleWeakAnswer}
        onExit={() => void finaliseWeakSpot()}
      />
    );
  }

  if (phase === 'weakSpotResults') {
    return (
      <WeakSpotResultsView
        clearedQuestions={weakFinalCleared}
        totalQuestions={weakOrigRef.current.length}
        xpGained={weakXpGained}
        incorrect={uiV2 ? incorrectForAskPip(weakAnswersRef.current) : []}
        onPlayAgain={() => void startWeakSpotDrill()}
        onBack={handlePlayAgain}
      />
    );
  }

  if (phase === 'battleResults') {
    return (
      <BattleResultsScreen
        score={battleDisplay.score}
        maxCombo={battleDisplay.maxCombo}
        totalQuestions={battleQsRef.current.length}
        xpEarned={battleXpEarned}
        newAchievements={battleNewAchievements}
        incorrect={uiV2 ? incorrectForAskPip(battleAttemptsRef.current) : []}
        onPlayAgain={() => void startBattle()}
        onBackToPractice={handlePlayAgain}
      />
    );
  }

  // quiz phase
  const question = questions[currentIndex];
  const isAnswered = selectedIndex !== null;
  const answeredCorrectly = isAnswered && selectedIndex === question.correctIndex;
  const progressPct = ((currentIndex + (isAnswered ? 1 : 0)) / questions.length) * 100;
  const topicEmoji = TOPIC_EMOJI[question.topicCategory];
  const qc = quizColors(theme);
  // UX-R 3/6: buttons hard-coded to indigo/white reached only 6.3:1 under High
  // Contrast (target 7:1) and stayed a white card in Dark Mode.
  const themedButtons = theme.isDark || theme.highContrast;
  const outlineBtn = themedButtons ? { backgroundColor: qc.card, borderColor: theme.colors.brand.primary } : null;
  const outlineBtnText = themedButtons ? { color: theme.colors.text.link } : null;
  const primaryBtn = theme.highContrast ? { backgroundColor: theme.colors.brand.primary } : null;
  const primaryBtnText = theme.highContrast ? { color: theme.colors.text.onPrimary } : null;

  const nextLabel = currentIndex + 1 >= questions.length || isLastFreeQuestion(userProgressRef.current?.isPro ?? false, dailyCountRef.current) ? 'See Results' : 'Next Question ->';
  const nextButton = (
    <TouchableOpacity
      style={[styles.primaryButton, primaryBtn, uiV2 && styles.primaryButtonFooter]}
      onPress={handleNext}
      activeOpacity={0.85}
      accessibilityRole="button"
      testID="practice-next"
    >
      <Text style={[styles.primaryButtonText, primaryBtnText]}>{nextLabel}</Text>
    </TouchableOpacity>
  );

  return (
    <View style={{ flex: 1, backgroundColor: theme.backgroundColor }}>
    <ScrollView style={[styles.scroll, { backgroundColor: theme.backgroundColor }]} contentContainerStyle={styles.content}>
      <View style={styles.progressRow}>
        <Text style={[styles.progressLabel, { color: qc.progressLabel }]}>
          {'Question '}{currentIndex + 1}{' of '}{questions.length}
        </Text>
        <Text style={[styles.progressPct, { color: qc.progressPct }]}>{Math.round(progressPct)}{'%'}</Text>
      </View>
      <View style={[styles.progressTrack, { backgroundColor: qc.progressTrack }]}>
        <View style={[styles.progressFill, { width: `${progressPct}%` as any, backgroundColor: qc.progressFill }]} />
      </View>

      <View style={[styles.questionCard, questionCardColors(theme)]}>
        <View style={[styles.topicBadge, { backgroundColor: qc.chipBg, borderColor: qc.cardBorder }]}>
          <Text style={styles.topicBadgeEmoji}>{topicEmoji}</Text>
        </View>
        <TouchableOpacity style={styles.bookmarkBtn} onPress={() => void handleToggleBookmark()} activeOpacity={0.7}>
          <Text style={styles.bookmarkBtnText}>{currentBookmarked ? '🔖' : '🏷️'}</Text>
        </TouchableOpacity>
        {settings.textToSpeech && (
          <TouchableOpacity
            style={styles.speakerBtn}
            onPress={() => { const opts = question.options.map((o, i) => `Option ${LABELS[i]}: ${o}`).join('. '); Speech.stop(); Speech.speak(`${question.questionText}. ${opts}`, { language: 'en-GB' }); }}
            activeOpacity={0.75}
            accessibilityRole="button"
            accessibilityLabel="Read the question aloud"
          >
            <Icon name="volume-high-outline" size={18} color={StyleSheet.flatten(styles.speakerBtnText).color as string} />
          </TouchableOpacity>
        )}
        {question.imageUrl ? (
          <Image source={{ uri: question.imageUrl }} style={styles.questionImage} resizeMode="contain" />
        ) : questionNeedsImage(question) ? (
          <View style={styles.imageMissing}>
            <Text style={[styles.imageMissingText, { color: quizColors(theme).mutedText }]}>📷  Image coming soon</Text>
          </View>
        ) : null}
        <Text
          style={[styles.questionText, { fontSize: theme.fontSize(17), fontFamily: theme.fontFamily, letterSpacing: theme.letterSpacing, lineHeight: theme.lineHeight(26), color: theme.textColor }]}
          onPress={settings.textToSpeech ? () => { Speech.stop(); Speech.speak(question.questionText, { language: 'en-GB' }); } : undefined}
          suppressHighlighting={!settings.textToSpeech}
        >
          {question.questionText}
        </Text>
      </View>

      <DailyChallengeQuestionBadge
        dailyChallenge={dailyChallengeDisplay}
        topicCategory={question.topicCategory}
        justCompleted={challengeJustCompletedFlash}
      />

      <View style={styles.optionList}>
        <AnswerOptions
          question={question}
          selectedIndex={selectedIndex}
          onSelect={(idx) => void handleAnswer(idx)}
          isAnswered={isAnswered}
          highContrast={settings.highContrast}
          ttsEnabled={settings.textToSpeech}
          animateOnPress
        />
      </View>

      {isAnswered && (
        <View
          style={[
            styles.explanation,
            answeredCorrectly
              ? { backgroundColor: qc.successBg, borderLeftColor: qc.successAccent }
              : { backgroundColor: qc.errorBg, borderLeftColor: qc.errorAccent },
          ]}
        >
          <Text
            style={[
              styles.explanationTitle,
              { color: answeredCorrectly ? qc.successTitle : qc.errorTitle },
            ]}
          >
            {answeredCorrectly ? 'Correct!' : 'Incorrect'}
          </Text>
          <LinkedExplanation
            text={question.explanation}
            bodyStyle={{ color: answeredCorrectly ? qc.successBody : qc.errorBody }}
          />
        </View>
      )}

      {isAnswered && answeredCorrectly && showSRButtons && (
        <View style={styles.srRow}>
          <Text style={styles.srRowLabel}>How well did you know this?</Text>
          <View style={styles.srBtns}>
            <TouchableOpacity style={styles.easyBtn} onPress={() => handleSRRecord(false)} activeOpacity={0.8}>
              <Text style={styles.easyBtnText}>{'Easy ✓'}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.hardBtn} onPress={() => handleSRRecord(true)} activeOpacity={0.8}>
              <Text style={styles.hardBtnText}>{'Hard ✓'}</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {isAnswered && !answeredCorrectly && (
        <>
          {aiSessionExpired ? (
            <View style={styles.aiCard}>
              <Text style={styles.aiCardTitle}>AI TUTOR</Text>
              <Text style={styles.aiCardBody}>{'Your session has expired. Sign in again to get an explanation.'}</Text>
              <TouchableOpacity style={styles.aiSignInBtn} onPress={() => void handleSessionExpired()} activeOpacity={0.85}>
                <Text style={styles.aiSignInBtnText}>{'Sign In'}</Text>
              </TouchableOpacity>
            </View>
          ) : aiRateLimited ? (
            <View style={styles.aiCard}>
              <Text style={styles.aiCardTitle}>AI TUTOR</Text>
              <Text style={styles.aiCardBody}>
                {aiRateLimited.isPro
                  ? "You've reached today's limit for explanations. It resets tomorrow."
                  : "You've used all 10 free explanations. Upgrade to Pro to get more."}
              </Text>
              {!aiRateLimited.isPro && (
                <TouchableOpacity style={styles.aiSignInBtn} onPress={() => router.push(paywallHref('ai', '/(tabs)/practice') as never)} activeOpacity={0.85}>
                  <Text style={styles.aiSignInBtnText}>{'Upgrade'}</Text>
                </TouchableOpacity>
              )}
            </View>
          ) : aiExplanation !== null ? (
            <View style={styles.aiCard}>
              <Text style={styles.aiCardTitle}>AI TUTOR</Text>
              <MarkdownText
                content={aiExplanation}
                color={Colors.textDark}
                fontSize={14}
                lineHeight={22}
              />
            </View>
          ) : aiLoading ? (
            <View style={styles.aiLoadingRow}>
              <ActivityIndicator size="small" color={Colors.indigo} />
              <Text style={styles.aiLoadingText}>Getting explanation...</Text>
            </View>
          ) : (
            <TouchableOpacity
              // UX-R 3/6: the light look is kept; Dark Mode and High Contrast
              // use theme tokens (was indigo on emerald tint: 5.5:1, below 7:1).
              style={[styles.explainButton, (theme.isDark || theme.highContrast) && { backgroundColor: qc.card, borderColor: theme.colors.border.strong, borderWidth: theme.highContrast ? theme.strokes.hairline : 1 }]}
              onPress={handleExplain}
              activeOpacity={0.85}
            >
              <Text style={[styles.explainButtonText, (theme.isDark || theme.highContrast) && { color: theme.colors.text.link }]}>Explain this answer</Text>
            </TouchableOpacity>
          )}
        </>
      )}

      {isAnswered && (
        <TouchableOpacity
          style={[styles.tutorButton, outlineBtn]}
          onPress={() => router.push({
            pathname: '/(tabs)/tutor',
            params: {
              questionText: question.questionText,
              userAnswerText: selectedIndex !== null ? question.options[selectedIndex] : '',
              correctAnswerText: question.options[question.correctIndex],
              explanation: question.explanation,
              from: '/(tabs)/practice',
            },
          })}
          activeOpacity={0.85}
        >
          <Text style={[styles.tutorButtonText, outlineBtnText]}>{'Ask Pip 🦔'}</Text>
        </TouchableOpacity>
      )}

      {/* Flag off: Next stays at the end of the content, unchanged. */}
      {isAnswered && !uiV2 && nextButton}
    </ScrollView>
    {/* UX-R item 12 (ui_v2): once answered, Next is pinned below the content, so long
        questions, explanations and small screens never hide it. */}
    {isAnswered && uiV2 && (
      <View style={[styles.nextFooter, { backgroundColor: theme.backgroundColor, borderTopColor: theme.borderColor, borderTopWidth: theme.highContrast ? theme.strokes.hairline : StyleSheet.hairlineWidth }]} testID="practice-next-footer">
        {nextButton}
      </View>
    )}
    </View>
  );
}

// ── LinkedExplanation ─────────────────────────────────────────────────────────

const RULE_PATTERN = /(?:Highway Code )?Rule (\d+)/g;

function LinkedExplanation({ text, bodyStyle }: { text: string; bodyStyle: object }) {
  const theme = useTheme();
  const segments: { text: string; ruleNumber?: number }[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  RULE_PATTERN.lastIndex = 0;
  while ((match = RULE_PATTERN.exec(text)) !== null) {
    if (match.index > last) segments.push({ text: text.slice(last, match.index) });
    segments.push({ text: match[0], ruleNumber: parseInt(match[1], 10) });
    last = match.index + match[0].length;
  }
  if (last < text.length) segments.push({ text: text.slice(last) });

  return (
    <Text style={[styles.explanationBody, bodyStyle]}>
      {segments.map((seg, i) =>
        seg.ruleNumber ? (
          <Text
            key={i}
            style={[styles.ruleLink, { color: theme.colors.text.link }]}
            onPress={() =>
              router.push({
                pathname: '/(tabs)/highwaycode',
                params: { ruleNumber: String(seg.ruleNumber) },
              })
            }
          >
            {seg.text}
          </Text>
        ) : (
          <Text key={i}>{seg.text}</Text>
        ),
      )}
    </Text>
  );
}

// ── Sub-screens ───────────────────────────────────────────────────────────────

function StartView({
  onStart,
  onBattle,
  onSpeedRound,
  onWeakSpot,
  weakSpotCount,
  dueCount,
  allowanceLabel,
}: {
  onStart: () => void;
  onBattle: () => void;
  onSpeedRound: () => void;
  onWeakSpot: () => void;
  weakSpotCount: number;
  dueCount: number;
  /** Free plan: "N of 10 free questions left today", shown before starting. Null for Pro. */
  allowanceLabel?: string | null;
}) {
  const theme = useTheme();
  const hasWeakSpots = weakSpotCount >= 5;
  // UX-R 3/6/11 (flag off): this screen was never themed. Red/amber titles were
  // 3.8:1 / 2.1:1 on white, the locked Weak Spots card faded its text to 1.2-2.7:1
  // with opacity, and Dark Mode kept white cards. Plain light keeps its look with
  // AA-safe title colours; Dark Mode / High Contrast use theme tokens.
  const plainLight = !theme.isDark && !theme.highContrast;
  const sv = {
    card: { backgroundColor: plainLight ? Colors.cardWhite : theme.cardColor },
    muted: { color: plainLight ? '#6B7280' : theme.subTextColor },
    red: plainLight ? '#B91C1C' : theme.colors.status.error,
    amber: plainLight ? '#B45309' : theme.colors.status.warning,
    disabledTitle: plainLight ? '#4B5563' : theme.subTextColor,
    hcBorder: theme.highContrast ? { borderColor: theme.borderColor, borderWidth: theme.strokes.hairline } : null,
  };
  return (
    <ScrollView style={[styles.scroll, { backgroundColor: theme.backgroundColor }]} contentContainerStyle={styles.startContent}>
      <Text style={[styles.startTitle, { color: theme.textColor }]}>Practice Mode</Text>
      <Text style={[styles.startSub, sv.muted]}>
        Adaptive questions based on your progress
      </Text>

      <TouchableOpacity style={[styles.primaryButton, theme.highContrast && { backgroundColor: theme.colors.brand.primary }]} onPress={onStart} activeOpacity={0.85} testID="practice-start">
        <Text style={[styles.primaryButtonText, theme.highContrast && { color: theme.colors.text.onPrimary }]}>Start Practice</Text>
        {dueCount > 0 && (
          <Text style={styles.dueBadge}>{dueCount}{' question'}{dueCount === 1 ? '' : 's'}{' due today'}</Text>
        )}
      </TouchableOpacity>
      {allowanceLabel ? (
        <Text style={[styles.allowanceText, { color: theme.subTextColor }]} testID="practice-allowance">
          {allowanceLabel.startsWith('0 ') ? `Locked: ${allowanceLabel}. Pro is unlimited.` : allowanceLabel}
        </Text>
      ) : null}

      <Text style={[styles.startOr, sv.muted]}>{'- or -'}</Text>

      <TouchableOpacity
        style={[styles.weakSpotButton, sv.card, !hasWeakSpots && styles.weakSpotButtonDisabled, sv.hcBorder]}
        onPress={hasWeakSpots ? onWeakSpot : undefined}
        activeOpacity={hasWeakSpots ? 0.85 : 1}
        testID="practice-mode-weak-spots"
      >
        <View style={styles.modeTitleRow}>
          <Icon name={hasWeakSpots ? 'alert-circle-outline' : 'lock-closed-outline'} size={20} color={hasWeakSpots ? sv.amber : sv.disabledTitle} />
          <Text style={[styles.weakSpotButtonTitle, styles.modeTitleText, { color: hasWeakSpots ? sv.amber : sv.disabledTitle }]}>
            {'Weak Spots'}
            {hasWeakSpots ? ` (${weakSpotCount})` : ''}
          </Text>
        </View>
        <Text style={[styles.weakSpotButtonSubtitle, sv.muted]}>
          {hasWeakSpots
            ? 'Questions you keep getting wrong - drill until cleared'
            : 'Keep practising -- we will identify your weak spots after a few sessions'}
        </Text>
        {hasWeakSpots && (
          <Text style={[styles.weakSpotButtonSub, sv.muted]}>{'15 XP per weak spot cleared'}</Text>
        )}
      </TouchableOpacity>

      <Text style={[styles.startOr, sv.muted]}>{'- or -'}</Text>

      <TouchableOpacity style={[styles.speedButton, sv.card, sv.hcBorder]} onPress={onSpeedRound} activeOpacity={0.85} testID="practice-mode-speed-round">
        <View style={styles.modeTitleRow}>
          <Icon name="timer-outline" size={20} color={sv.red} />
          <Text style={[styles.speedButtonTitle, styles.modeTitleText, { color: sv.red }]}>{'Speed Round'}</Text>
        </View>
        <Text style={[styles.speedButtonSubtitle, sv.muted]}>10 questions, 90-second countdown</Text>
        <Text style={[styles.speedButtonSub, sv.muted]}>
          {'5 XP per correct answer + 10 XP bonus if you finish all 10 under 60s'}
        </Text>
      </TouchableOpacity>

      <Text style={[styles.startOr, sv.muted]}>{'- or -'}</Text>

      <TouchableOpacity style={[styles.battleButton, sv.card, sv.hcBorder]} onPress={onBattle} activeOpacity={0.85} testID="practice-mode-battle">
        <View style={styles.modeTitleRow}>
          <Icon name="flash-outline" size={20} color={sv.red} />
          <Text style={[styles.battleButtonTitle, styles.modeTitleText, { color: sv.red }]}>{'Battle Mode'}</Text>
        </View>
        <Text style={[styles.battleButtonSubtitle, sv.muted]}>Race through your 3 weakest topics</Text>
        <Text style={[styles.battleButtonSub, sv.muted]}>
          Build combos for bonus points - how high can you score?
        </Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

function resultConfig(pct: number): {
  borderColor: string;
  accentColor: string;
  label: string;
  emoji: string;
} {
  if (pct === 100)
    return { borderColor: Colors.emerald, accentColor: Colors.emerald, label: 'PERFECT!', emoji: '🏆' };
  if (pct >= 80)
    return { borderColor: Colors.indigo, accentColor: Colors.indigo, label: 'GREAT JOB!', emoji: '⭐' };
  if (pct >= 60)
    return { borderColor: Colors.amber, accentColor: Colors.amber, label: 'NOT BAD!', emoji: '👍' };
  return { borderColor: Colors.red, accentColor: Colors.red, label: 'KEEP GOING!', emoji: '💪' };
}

function motivationalMessage(correct: number, total: number): string {
  if (correct === total) return "Perfect score! You're a theory test legend!";
  const pct = Math.round((correct / total) * 100);
  if (pct >= 80) return 'Almost perfect - keep it up!';
  if (pct >= 60) return "Good effort - a bit more practice and you'll nail it!";
  return "Keep going - every wrong answer is one you'll definitely know next time!";
}

function ResultsScreen({
  results,
  onPlayAgain,
  xpGained,
  newAchievements,
  tutorNudge,
  streakDays,
  sessionTopic,
  userAccuracyPct,
  limitNotice,
}: {
  results: SessionResult[];
  onPlayAgain: () => void;
  xpGained: number;
  newAchievements: Achievement[];
  tutorNudge?: { topic: string; topicKey: string } | null;
  streakDays?: number;
  sessionTopic?: string | null;
  userAccuracyPct?: number;
  /** Shown under the score when the free daily limit ended the session. */
  limitNotice?: React.ReactNode;
}) {
  const [nudgeDismissed, setNudgeDismissed] = useState(false);
  const [showShareCard, setShowShareCard] = useState(false);
  const [comparative, setComparative] = useState<ComparativeStats | null>(null);
  const correct = results.filter((r) => r.correct).length;
  const total = results.length;
  const pct = total > 0 ? Math.round((correct / total) * 100) : 0;
  const cfg = resultConfig(pct);
  const theme = useTheme();
  // UX-R 3/6 with item 4: the limit card follows Dark Mode / High Contrast (light look unchanged).
  const limitTheme = theme.isDark || theme.highContrast
    ? {
        card: { backgroundColor: theme.colors.bg.brandSubtle, borderColor: theme.colors.brand.primary },
        title: { color: theme.colors.text.primary },
        body: { color: theme.colors.text.secondary },
        btn: { backgroundColor: theme.colors.brand.primary },
        btnText: { color: theme.colors.text.onPrimary },
      }
    : null;
  const topicSet = new Set(results.map((r) => r.question.topicCategory));
  const dominantTopic = topicSet.size === 1 ? TOPIC_LABELS[Array.from(topicSet)[0] as TopicCategory] : undefined;

  useEffect(() => {
    if (!sessionTopic || userAccuracyPct === undefined) return;
    void getComparativeStats(sessionTopic, userAccuracyPct).then(setComparative);
  }, [sessionTopic, userAccuracyPct]);

  return (
  <>
    <ScrollView style={[styles.scroll, { backgroundColor: theme.backgroundColor }]} contentContainerStyle={styles.content}>
      {newAchievements.length > 0 && (
        <View style={styles.achievementBanner}>
          <Text style={styles.achievementBannerTitle}>ACHIEVEMENT UNLOCKED</Text>
          {newAchievements.map((a) => (
            <Text key={a.id} style={styles.achievementBannerItem}>
              {a.title}{'  +' + a.xpReward + ' XP'}
            </Text>
          ))}
        </View>
      )}

      <View style={[styles.scoreBanner, { borderColor: cfg.borderColor }]}>
        <Text style={styles.resultEmoji}>{cfg.emoji}</Text>
        <Text style={[styles.resultLabel, { color: cfg.accentColor }]}>{cfg.label}</Text>
        <Text style={styles.scoreValue}>
          {correct}{' / '}{total}
        </Text>
        <Text style={styles.scorePct}>{pct}{'%'}</Text>
        {xpGained > 0 && (
          <Text style={styles.xpNotif}>{'+'}{xpGained}{' XP earned!'}</Text>
        )}
        {(streakDays ?? 0) >= 2 && (
          <View style={styles.resultStreakPill}>
            <Text style={styles.resultStreakText}>{'🔥 '}{streakDays}{'-day streak'}</Text>
          </View>
        )}
      </View>

      {comparative && comparative.totalAnswers >= 50 && sessionTopic && (
        <View style={styles.comparativeCard}>
          <Text style={styles.comparativeText}>
            {'You scored better than '}
            <Text style={styles.comparativePct}>{comparative.betterThan}{'%'}</Text>
            {' of ClearPass users on '}{sessionTopic}
          </Text>
          <Text style={styles.comparativeAvg}>
            {'Platform average: '}{comparative.platformAvgPct}{'%'}
          </Text>
        </View>
      )}

      <Text style={[styles.motivationalMsg, { color: cfg.accentColor }]}>
        {motivationalMessage(correct, total)}
      </Text>

      {limitNotice}

      {tutorNudge && !nudgeDismissed && (
        <View style={styles.sessionNudgeCard}>
          <View style={styles.sessionNudgeHeader}>
            <Text style={styles.sessionNudgeTitle}>{'🤖 Struggling with '}{tutorNudge.topic}</Text>
            <TouchableOpacity
              onPress={() => setNudgeDismissed(true)}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Text style={styles.sessionNudgeDismiss}>{'x'}</Text>
            </TouchableOpacity>
          </View>
          <Text style={styles.sessionNudgeBody}>
            {'Our AI tutor can help you understand these questions better.'}
          </Text>
          <View style={styles.sessionNudgeBtns}>
            <TouchableOpacity
              style={styles.sessionNudgeAskBtn}
              onPress={() => router.push({
                pathname: '/(tabs)/tutor',
                params: { topic: tutorNudge.topicKey, from: '/(tabs)/practice' },
              })}
              activeOpacity={0.85}
            >
              <Text style={styles.sessionNudgeAskText}>{'Ask Tutor'}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.sessionNudgeLaterBtn}
              onPress={() => setNudgeDismissed(true)}
              activeOpacity={0.85}
            >
              <Text style={styles.sessionNudgeLaterText}>{'Maybe Later'}</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {(() => {
        const topicMap: Record<string, { correct: number; total: number }> = {};
        results.forEach(({ question, correct: isCorrect }) => {
          const label = TOPIC_LABELS[question.topicCategory as TopicCategory] ?? 'Other';
          if (!topicMap[label]) topicMap[label] = { correct: 0, total: 0 };
          topicMap[label].total++;
          if (isCorrect) topicMap[label].correct++;
        });
        const topics = Object.entries(topicMap);
        if (topics.length <= 1) return null;
        return (
          <>
            <Text style={styles.sectionLabel}>{'Topics Covered'}</Text>
            <View style={styles.topicSummaryList}>
              {topics.map(([label, { correct: c, total: t }]) => {
                const tpct = Math.round((c / t) * 100);
                return (
                  <View key={label} style={styles.topicSummaryRow}>
                    <Text style={styles.topicSummaryLabel} numberOfLines={1}>{label}</Text>
                    <View style={styles.topicSummaryBar}>
                      <View style={[styles.topicSummaryFill, { width: `${tpct}%` as any, backgroundColor: tpct >= 70 ? Colors.emerald : tpct >= 40 ? Colors.amber : Colors.red }]} />
                    </View>
                    <Text style={styles.topicSummaryPct}>{tpct}{'%'}</Text>
                  </View>
                );
              })}
            </View>
          </>
        );
      })()}

      <Text style={styles.sectionLabel}>Question Breakdown</Text>
      <View style={styles.breakdownList}>
        {results.map(({ question, correct: isCorrect, selectedIndex }, i) => (
          <React.Fragment key={question.id}>
          <View
            style={[
              styles.breakdownRow,
              isCorrect ? styles.breakdownRowCorrect : styles.breakdownRowWrong,
            ]}
          >
            <View style={[styles.breakdownDot, isCorrect ? styles.dotGreen : styles.dotRed]}>
              <Text style={styles.dotText}>{isCorrect ? '+' : 'x'}</Text>
            </View>
            <Text style={styles.breakdownText} numberOfLines={2}>
              {i + 1}.{'  '}{question.questionText}
            </Text>
          </View>
          {/* ClearPass 2.0: per incorrect question, open the existing tutor with it prefilled. */}
          {uiV2 && !isCorrect && (
            <AskPipAboutThis question={question} selectedIndex={selectedIndex} from="/(tabs)/practice" testID={`ask-pip-about-${question.id}`} />
          )}
          </React.Fragment>
        ))}
      </View>

      <TouchableOpacity style={styles.shareLink} onPress={() => setShowShareCard(true)} activeOpacity={0.75}>
        <Text style={styles.shareLinkText}>{'Share Result'}</Text>
      </TouchableOpacity>


      {/* Next-step recommendation */}
      {pct >= 75 ? (
        <>
          <TouchableOpacity
            style={styles.primaryButton}
            onPress={() => router.push('/(tabs)/mock')}
            activeOpacity={0.85}
          >
            <Text style={styles.primaryButtonText}>{'Take a Mock Test'}</Text>
            <Text style={styles.dueBadge}>{'Great score — test your readiness with a full mock'}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.outlineButton} onPress={onPlayAgain} activeOpacity={0.85}>
            <Text style={styles.outlineButtonText}>Practice Again</Text>
          </TouchableOpacity>
        </>
      ) : (
        <>
          <TouchableOpacity style={styles.primaryButton} onPress={onPlayAgain} activeOpacity={0.85}>
            <Text style={styles.primaryButtonText}>Practice Again</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.outlineButton}
            onPress={() => router.replace('/(tabs)/home')}
            activeOpacity={0.85}
          >
            <Text style={styles.outlineButtonText}>Back to Home</Text>
          </TouchableOpacity>
        </>
      )}
    </ScrollView>

    {showShareCard && (
      <ShareCardModal
        visible={showShareCard}
        onClose={() => setShowShareCard(false)}
        data={{ type: 'practice', correct, total, topic: dominantTopic, streakDays }}
      />
    )}
  </>
  );
}

function BattleView({
  question,
  questionIndex,
  totalQuestions,
  selected,
  combo,
  score,
  weakTopics,
  dailyChallenge,
  challengeJustCompleted,
  onAnswer,
  onExit,
}: {
  question: Question;
  questionIndex: number;
  totalQuestions: number;
  selected: number | null;
  combo: number;
  score: number;
  weakTopics: TopicCategory[];
  dailyChallenge: DailyChallenge | null;
  challengeJustCompleted: boolean;
  onAnswer: (idx: number) => void;
  onExit: () => void;
}) {
  const multiplier = Math.min(Math.max(combo, 1), 5);
  const comboColor =
    combo >= 5 ? Colors.red : combo >= 3 ? Colors.amber : combo >= 2 ? Colors.indigo : Colors.subtleText;
  const theme = useTheme();

  return (
    <ScrollView style={[styles.scroll, { backgroundColor: theme.backgroundColor }]} contentContainerStyle={styles.content}>
      <View style={styles.battleHeader}>
        <TouchableOpacity style={styles.battleExitButton} onPress={onExit} activeOpacity={0.85}>
          <Text style={styles.battleExitText}>Exit</Text>
        </TouchableOpacity>
        <View style={styles.battleHeaderLeft}>
          <Text style={styles.battleLabel}>{'BATTLE MODE'}</Text>
          <Text style={styles.battleProgress}>
            {'Q '}{questionIndex + 1}{' / '}{totalQuestions}
          </Text>
        </View>
        <View style={styles.battleHeaderRight}>
          <View style={[styles.comboBadge, { borderColor: comboColor }]}>
            <Text style={[styles.comboValue, { color: comboColor }]}>
              {'x'}{multiplier}
            </Text>
            <Text style={styles.comboLabel}>COMBO</Text>
          </View>
          <View style={styles.battleScoreBadge}>
            <Text style={styles.battleScoreValue}>{score}</Text>
            <Text style={styles.battleScoreLabel}>SCORE</Text>
          </View>
        </View>
      </View>

      <View style={styles.battleTopicsRow}>
        {weakTopics.map((t) => (
          <Text key={t} style={styles.battleTopicChip}>
            {TOPIC_EMOJI[t]}
          </Text>
        ))}
      </View>

      <View style={[styles.questionCard, questionCardColors(theme)]}>
        {question.imageUrl ? (
          <Image source={{ uri: question.imageUrl }} style={styles.questionImage} resizeMode="contain" />
        ) : questionNeedsImage(question) ? (
          <View style={styles.imageMissing}>
            <Text style={[styles.imageMissingText, { color: quizColors(theme).mutedText }]}>📷  Image coming soon</Text>
          </View>
        ) : null}
        <Text style={[styles.questionText, { fontSize: theme.fontSize(17), fontFamily: theme.fontFamily, letterSpacing: theme.letterSpacing, lineHeight: theme.lineHeight(26), color: theme.textColor }]}>{question.questionText}</Text>
      </View>

      <DailyChallengeQuestionBadge
        dailyChallenge={dailyChallenge}
        topicCategory={question.topicCategory}
        justCompleted={challengeJustCompleted}
      />

      <View style={styles.optionList}>
        <AnswerOptions
          question={question}
          selectedIndex={selected}
          onSelect={onAnswer}
          isAnswered={selected !== null}
          highContrast={theme.highContrast}
        />
      </View>

      {selected !== null && (
        <View style={styles.battleAutoAdvance}>
          <Text style={styles.battleAutoAdvanceText}>Next question in 1s...</Text>
        </View>
      )}
    </ScrollView>
  );
}

function BattleResultsScreen({
  score,
  maxCombo,
  totalQuestions,
  xpEarned,
  newAchievements,
  incorrect,
  onPlayAgain,
  onBackToPractice,
}: {
  score: number;
  maxCombo: number;
  totalQuestions: number;
  xpEarned: number;
  newAchievements: Achievement[];
  /** ui_v2 only (empty with the flag off): questions answered incorrectly. */
  incorrect: IncorrectAnswer[];
  onPlayAgain: () => void;
  onBackToPractice: () => void;
}) {
  const excellent = score >= 12;
  const good = score >= 8;
  const bannerColor = excellent ? Colors.emerald : good ? Colors.amber : Colors.red;
  const label = excellent ? 'EXCELLENT!' : good ? 'GOOD FIGHT!' : 'KEEP TRAINING!';
  const theme = useTheme();
  let maxPossibleScore = 0;
  for (let i = 1; i <= totalQuestions; i++) maxPossibleScore += Math.min(i, 5);

  return (
    <ScrollView style={[styles.scroll, { backgroundColor: theme.backgroundColor }]} contentContainerStyle={styles.content}>
      {newAchievements.length > 0 && (
        <View style={styles.achievementBanner}>
          <Text style={styles.achievementBannerTitle}>ACHIEVEMENT UNLOCKED</Text>
          {newAchievements.map((a) => (
            <Text key={a.id} style={styles.achievementBannerItem}>
              {a.title}{'  +' + a.xpReward + ' XP'}
            </Text>
          ))}
        </View>
      )}

      <View style={[styles.scoreBanner, { borderColor: bannerColor }]}>
        <Text style={styles.resultEmoji}>{'⚔'}</Text>
        <Text style={[styles.resultLabel, { color: bannerColor }]}>{label}</Text>
        <Text style={styles.battleResultScore}>{score}</Text>
        <Text style={styles.scorePct}>{'/ ' + maxPossibleScore + ' max'}</Text>
        {xpEarned > 0 && (
          <Text style={styles.xpNotif}>{'+'}{xpEarned}{' XP earned!'}</Text>
        )}
      </View>

      <View style={styles.battleStatRow}>
        <View style={styles.battleStat}>
          <Text style={styles.battleStatValue}>{maxCombo}{'x'}</Text>
          <Text style={styles.battleStatLabel}>Max Combo</Text>
        </View>
        <View style={styles.battleStat}>
          <Text style={styles.battleStatValue}>{score}</Text>
          <Text style={styles.battleStatLabel}>Score</Text>
        </View>
        <View style={styles.battleStat}>
          <Text style={[styles.battleStatValue, { color: xpEarned > 0 ? Colors.indigo : Colors.subtleText }]}>
            {xpEarned > 0 ? '+' + xpEarned : '0'}
          </Text>
          <Text style={styles.battleStatLabel}>XP</Text>
        </View>
      </View>

      {/* ClearPass 2.0: per incorrect question, open the existing tutor with it prefilled. */}
      {uiV2 && incorrect.length > 0 && (
        <View testID="ask-pip-review">
          <Text style={styles.sectionLabel}>Questions to review</Text>
          <View style={styles.breakdownList}>
            {incorrect.map(({ question, selectedIndex }) => (
              <React.Fragment key={question.id}>
                <View style={[styles.breakdownRow, styles.breakdownRowWrong]}>
                  <View style={[styles.breakdownDot, styles.dotRed]}>
                    <Text style={styles.dotText}>{'x'}</Text>
                  </View>
                  <Text style={styles.breakdownText} numberOfLines={2}>
                    {question.questionText}
                  </Text>
                </View>
                <AskPipAboutThis question={question} selectedIndex={selectedIndex} from="/(tabs)/practice" testID={`ask-pip-about-${question.id}`} />
              </React.Fragment>
            ))}
          </View>
        </View>
      )}

      {score < 10 && (
        <View style={styles.battleHint}>
          <Text style={styles.battleHintText}>
            Score 10+ to earn {XP_REWARDS.BATTLE_MODE_WIN} XP next time!
          </Text>
        </View>
      )}

      <TouchableOpacity style={styles.primaryButton} onPress={onPlayAgain} activeOpacity={0.85}>
        <Text style={styles.primaryButtonText}>Play Again</Text>
      </TouchableOpacity>

      <TouchableOpacity style={styles.outlineButton} onPress={onBackToPractice} activeOpacity={0.85}>
        <Text style={styles.outlineButtonText}>Back to Practice</Text>
      </TouchableOpacity>

      <TouchableOpacity
        style={styles.outlineButton}
        onPress={() => router.replace('/(tabs)/home')}
        activeOpacity={0.85}
      >
        <Text style={styles.outlineButtonText}>Back to Home</Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

function WeakSpotView({
  question,
  selected,
  consecutive,
  clearedCount,
  totalCount,
  showCleared,
  onAnswer,
  onExit,
}: {
  question: Question;
  selected: number | null;
  consecutive: number;
  clearedCount: number;
  totalCount: number;
  showCleared: boolean;
  onAnswer: (idx: number) => void;
  onExit: () => void;
}) {
  const theme = useTheme();
  const clearPct = totalCount > 0 ? (clearedCount / totalCount) * 100 : 0;
  const isAnswered = selected !== null;

  return (
    <ScrollView style={[styles.scroll, { backgroundColor: theme.backgroundColor }]} contentContainerStyle={styles.content}>
      <View style={styles.weakHeader}>
        <TouchableOpacity style={styles.battleExitButton} onPress={onExit} activeOpacity={0.85}>
          <Text style={styles.battleExitText}>Finish</Text>
        </TouchableOpacity>
        <View style={styles.weakHeaderCenter}>
          <Text style={styles.weakModeLabel}>{'WEAK SPOTS'}</Text>
          <Text style={[styles.weakProgress, { color: theme.subTextColor }]}>
            {clearedCount}{' / '}{totalCount}{' cleared'}
          </Text>
        </View>
        <View style={[styles.weakConsecBadge, consecutive > 0 ? { borderColor: Colors.emerald } : { borderColor: Colors.border }]}>
          <Text style={[styles.weakConsecValue, { color: consecutive > 0 ? Colors.emerald : Colors.subtleText }]}>
            {consecutive}{'/3'}
          </Text>
          <Text style={[styles.weakConsecLabel, { color: theme.subTextColor }]}>streak</Text>
        </View>
      </View>

      <View style={styles.weakBarTrack}>
        <View style={[styles.weakBarFill, { width: `${clearPct}%` as any }]} />
      </View>

      <View style={[styles.questionCard, questionCardColors(theme)]}>
        {question.imageUrl ? (
          <Image source={{ uri: question.imageUrl }} style={styles.questionImage} resizeMode="contain" />
        ) : questionNeedsImage(question) ? (
          <View style={styles.imageMissing}>
            <Text style={[styles.imageMissingText, { color: quizColors(theme).mutedText }]}>📷  Image coming soon</Text>
          </View>
        ) : null}
        <Text style={[styles.questionText, { fontSize: theme.fontSize(17), fontFamily: theme.fontFamily, letterSpacing: theme.letterSpacing, lineHeight: theme.lineHeight(26), color: theme.textColor }]}>
          {question.questionText}
        </Text>
      </View>

      {showCleared && (
        <View style={styles.weakClearedBanner}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Icon name="checkmark-circle" size={24} color={StyleSheet.flatten(styles.weakClearedText).color as string} />
            <Text style={styles.weakClearedText}>{'Cleared!'}</Text>
          </View>
        </View>
      )}

      {!showCleared && (
        <View style={styles.optionList}>
          <AnswerOptions
            question={question}
            selectedIndex={selected}
            onSelect={onAnswer}
            isAnswered={isAnswered}
          />
        </View>
      )}

      {isAnswered && !showCleared && (
        <View style={[styles.explanation, selected === question.correctIndex ? styles.explanationGreen : styles.explanationRed]}>
          <Text style={[styles.explanationTitle, selected === question.correctIndex ? styles.explanationTitleGreen : styles.explanationTitleRed]}>
            {selected === question.correctIndex ? `Correct! (${consecutive}/3 in a row)` : 'Incorrect - keep going!'}
          </Text>
          <Text style={[styles.explanationBody, selected === question.correctIndex ? styles.explanationBodyGreen : styles.explanationBodyRed]}>
            {question.explanation}
          </Text>
        </View>
      )}
    </ScrollView>
  );
}

function WeakSpotResultsView({
  clearedQuestions,
  totalQuestions,
  xpGained,
  incorrect,
  onPlayAgain,
  onBack,
}: {
  clearedQuestions: Question[];
  totalQuestions: number;
  xpGained: number;
  /** ui_v2 only (empty with the flag off): questions answered incorrectly during the drill. */
  incorrect: IncorrectAnswer[];
  onPlayAgain: () => void;
  onBack: () => void;
}) {
  const theme = useTheme();
  const cleared = clearedQuestions.length;
  const allCleared = cleared === totalQuestions;
  const bannerColor = allCleared ? Colors.emerald : cleared > 0 ? Colors.indigo : Colors.amber;
  const topicSet = new Set(clearedQuestions.map(q => TOPIC_LABELS[q.topicCategory]));

  return (
    <ScrollView style={[styles.scroll, { backgroundColor: theme.backgroundColor }]} contentContainerStyle={styles.content}>
      <View style={[styles.scoreBanner, { borderColor: bannerColor }]}>
        <Text style={[styles.weakResultBadgeLabel, { color: bannerColor }]}>{'WEAK SPOTS DRILL'}</Text>
        <Text style={[styles.resultLabel, { color: bannerColor }]}>
          {allCleared ? 'ALL CLEARED!' : cleared > 0 ? 'GOOD PROGRESS!' : 'KEEP DRILLING!'}
        </Text>
        <Text style={styles.scoreValue}>{cleared}{' / '}{totalQuestions}</Text>
        <Text style={styles.scorePct}>{'weak spots cleared'}</Text>
        {xpGained > 0 && (
          <Text style={styles.xpNotif}>{'+'}{xpGained}{' XP earned!'}</Text>
        )}
      </View>

      {topicSet.size > 0 && (
        <>
          <Text style={styles.sectionLabel}>Topics Cleared</Text>
          <View style={styles.weakTopicList}>
            {Array.from(topicSet).map(topic => (
              <View key={topic} style={styles.weakTopicChip}>
                <Text style={styles.weakTopicChipText}>{topic}</Text>
              </View>
            ))}
          </View>
        </>
      )}

      {/* ClearPass 2.0: per incorrect question, open the existing tutor with it prefilled. */}
      {uiV2 && incorrect.length > 0 && (
        <View testID="ask-pip-review">
          <Text style={styles.sectionLabel}>Questions to review</Text>
          <View style={styles.breakdownList}>
            {incorrect.map(({ question, selectedIndex }) => (
              <React.Fragment key={question.id}>
                <View style={[styles.breakdownRow, styles.breakdownRowWrong]}>
                  <View style={[styles.breakdownDot, styles.dotRed]}>
                    <Text style={styles.dotText}>{'x'}</Text>
                  </View>
                  <Text style={styles.breakdownText} numberOfLines={2}>
                    {question.questionText}
                  </Text>
                </View>
                <AskPipAboutThis question={question} selectedIndex={selectedIndex} from="/(tabs)/practice" testID={`ask-pip-about-${question.id}`} />
              </React.Fragment>
            ))}
          </View>
        </View>
      )}

      <TouchableOpacity style={styles.primaryButton} onPress={onPlayAgain} activeOpacity={0.85}>
        <Text style={styles.primaryButtonText}>Drill Again</Text>
      </TouchableOpacity>

      <TouchableOpacity style={styles.outlineButton} onPress={onBack} activeOpacity={0.85}>
        <Text style={styles.outlineButtonText}>Back to Practice</Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

function SpeedRoundView({
  question,
  questionIndex,
  totalQuestions,
  selected,
  timeLeft,
  onAnswer,
  onExit,
}: {
  question: Question;
  questionIndex: number;
  totalQuestions: number;
  selected: number | null;
  timeLeft: number;
  onAnswer: (idx: number) => void;
  onExit: () => void;
}) {
  const theme = useTheme();
  const isLow = timeLeft < 20;
  const timerColor = isLow ? Colors.red : Colors.indigo;

  return (
    <ScrollView style={[styles.scroll, { backgroundColor: theme.backgroundColor }]} contentContainerStyle={styles.content}>
      <View style={styles.speedHeader}>
        <TouchableOpacity style={styles.battleExitButton} onPress={onExit} activeOpacity={0.85}>
          <Text style={styles.battleExitText}>Exit</Text>
        </TouchableOpacity>
        <View style={[styles.speedTimerBox, { borderColor: timerColor }]}>
          <Text style={[styles.speedTimerValue, { color: timerColor }]}>{timeLeft}</Text>
          <Text style={[styles.speedTimerLabel, { color: timerColor }]}>{'sec'}</Text>
        </View>
        <View style={styles.speedProgressBox}>
          <Text style={styles.speedProgressText}>
            {'Q '}{questionIndex + 1}{' / '}{totalQuestions}
          </Text>
          <Text style={styles.speedModeLabel}>{'SPEED ROUND'}</Text>
        </View>
      </View>

      <View style={[styles.speedTimerBar, { backgroundColor: Colors.surfaceGray }]}>
        <View style={[styles.speedTimerFill, { width: `${(timeLeft / 90) * 100}%` as any, backgroundColor: timerColor }]} />
      </View>

      <View style={[styles.questionCard, questionCardColors(theme)]}>
        {question.imageUrl ? (
          <Image source={{ uri: question.imageUrl }} style={styles.questionImage} resizeMode="contain" />
        ) : questionNeedsImage(question) ? (
          <View style={styles.imageMissing}>
            <Text style={[styles.imageMissingText, { color: quizColors(theme).mutedText }]}>📷  Image coming soon</Text>
          </View>
        ) : null}
        <Text style={[styles.questionText, { fontSize: theme.fontSize(17), fontFamily: theme.fontFamily, letterSpacing: theme.letterSpacing, lineHeight: theme.lineHeight(26), color: theme.textColor }]}>
          {question.questionText}
        </Text>
      </View>

      <View style={styles.optionList}>
        <AnswerOptions
          question={question}
          selectedIndex={selected}
          onSelect={onAnswer}
          isAnswered={selected !== null}
        />
      </View>

      {selected !== null && (
        <View style={styles.battleAutoAdvance}>
          <Text style={styles.battleAutoAdvanceText}>Next question...</Text>
        </View>
      )}
    </ScrollView>
  );
}

function SpeedRoundResultsView({
  results,
  timeUsed,
  xpGained,
  onPlayAgain,
  onBack,
}: {
  results: SessionResult[];
  timeUsed: number;
  xpGained: number;
  onPlayAgain: () => void;
  onBack: () => void;
}) {
  const theme = useTheme();
  const correct = results.filter(r => r.correct).length;
  const total = results.length;
  const pct = total > 0 ? Math.round((correct / total) * 100) : 0;
  const cfg = resultConfig(pct);
  const allCompleted = total === 10;
  const speedBonus = allCompleted && timeUsed < 60;

  return (
    <ScrollView style={[styles.scroll, { backgroundColor: theme.backgroundColor }]} contentContainerStyle={styles.content}>
      <View style={[styles.scoreBanner, { borderColor: cfg.borderColor }]}>
        <Text style={[styles.speedRoundBadgeLabel, { color: Colors.red }]}>{'SPEED ROUND'}</Text>
        <Text style={[styles.resultLabel, { color: cfg.accentColor }]}>{cfg.label}</Text>
        <Text style={styles.scoreValue}>{correct}{' / '}{total}</Text>
        <Text style={styles.scorePct}>{pct}{'%'}</Text>
        <View style={styles.speedStatsRow}>
          <View style={styles.speedStat}>
            <Text style={[styles.speedStatValue, { color: theme.textColor }]}>{timeUsed}{'s'}</Text>
            <Text style={[styles.speedStatLabel, { color: theme.subTextColor }]}>Time used</Text>
          </View>
          <View style={styles.speedStat}>
            <Text style={[styles.speedStatValue, { color: theme.textColor }]}>{total}{' / 10'}</Text>
            <Text style={[styles.speedStatLabel, { color: theme.subTextColor }]}>Answered</Text>
          </View>
        </View>
        {speedBonus && (
          <View style={styles.speedBonusTag}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Icon name="star" size={14} color={StyleSheet.flatten(styles.speedBonusText).color as string} />
              <Text style={styles.speedBonusText}>{'Speed Bonus! +10 XP'}</Text>
            </View>
          </View>
        )}
        {xpGained > 0 && (
          <Text style={styles.xpNotif}>{'+'}{xpGained}{' XP earned!'}</Text>
        )}
      </View>

      <Text style={styles.sectionLabel}>Question Breakdown</Text>
      <View style={styles.breakdownList}>
        {results.map(({ question, correct: isCorrect, selectedIndex }, i) => (
          <React.Fragment key={question.id}>
          <View
            style={[styles.breakdownRow, isCorrect ? styles.breakdownRowCorrect : styles.breakdownRowWrong]}
          >
            <View style={[styles.breakdownDot, isCorrect ? styles.dotGreen : styles.dotRed]}>
              <Text style={styles.dotText}>{isCorrect ? '+' : 'x'}</Text>
            </View>
            <Text style={styles.breakdownText} numberOfLines={2}>
              {i + 1}.{'  '}{question.questionText}
            </Text>
          </View>
          {/* ClearPass 2.0: per incorrect question, open the existing tutor with it prefilled. */}
          {uiV2 && !isCorrect && (
            <AskPipAboutThis question={question} selectedIndex={selectedIndex} from="/(tabs)/practice" testID={`ask-pip-about-${question.id}`} />
          )}
          </React.Fragment>
        ))}
      </View>

      <TouchableOpacity style={styles.primaryButton} onPress={onPlayAgain} activeOpacity={0.85}>
        <Text style={styles.primaryButtonText}>Play Again</Text>
      </TouchableOpacity>

      <TouchableOpacity style={styles.outlineButton} onPress={onBack} activeOpacity={0.85}>
        <Text style={styles.outlineButtonText}>Back to Practice</Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  content: { padding: 16, paddingBottom: 48 },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  loadingText: { color: Colors.mutedText, fontSize: 15 },

  // Start screen
  startContent: { padding: 24, paddingTop: 24, paddingBottom: 48 },
  startTitle: { fontSize: 28, fontWeight: '800', marginBottom: 8 },
  startSub: { fontSize: 15, color: Colors.mutedText, marginBottom: 32, lineHeight: 22 },
  startOr: {
    textAlign: 'center',
    color: Colors.mutedText,
    fontSize: 13,
    fontWeight: '600',
    marginVertical: 16,
  },
  battleButton: {
    backgroundColor: Colors.cardWhite,
    borderRadius: 16,
    padding: 20,
    borderWidth: 1,
    borderColor: Colors.red,
  },
  battleButtonTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: Colors.red,
    marginBottom: 4,
  },
  battleButtonSubtitle: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.mutedText,
    marginBottom: 6,
  },
  battleButtonSub: { fontSize: 12, color: Colors.mutedText, lineHeight: 18 },

  // Progress bar
  // marginTop clears the floating Pip FAB (app/_layout.tsx, top-right,
  // 52x52), which otherwise sits directly over the "42%" progress percent
  // here — this is the first thing in the scroll content, right below the
  // tab header, in the same top-right corner the FAB occupies. Verified in
  // an isolated harness: "42%" was fully hidden behind the FAB without
  // this margin. Pip stays visible/usable on this screen — only pushed
  // down, matching the "don't hide Pip on Practice" requirement.
  progressRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6, marginTop: 44 },
  progressLabel: { fontSize: 13, color: Colors.mutedText, fontWeight: '500' },
  progressPct: { fontSize: 13, color: Colors.indigo, fontWeight: '700' },
  progressTrack: {
    height: 6,
    backgroundColor: Colors.surfaceGray,
    borderRadius: 3,
    marginBottom: 16,
    overflow: 'hidden',
  },
  progressFill: { height: 6, backgroundColor: Colors.indigo, borderRadius: 3 },

  // Question card
  questionCard: {
    backgroundColor: Colors.cardWhite,
    borderRadius: 20,
    padding: 20,
    marginBottom: 14,
    borderWidth: 0.5,
    borderColor: Colors.border,
    borderLeftWidth: 3,
    borderLeftColor: Colors.indigo,
  },
  topicBadge: {
    alignSelf: 'flex-end',
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 4,
    marginBottom: 10,
    backgroundColor: Colors.surfaceGray,
    borderWidth: 0.5,
    borderColor: Colors.border,
  },
  topicBadgeEmoji: { fontSize: 16 },
  questionImage: { width: '100%', height: 160, borderRadius: 8, marginBottom: 12 },
  imageMissing: { width: '100%', height: 72, borderRadius: 8, marginBottom: 12, backgroundColor: Colors.surfaceGray, borderWidth: 1, borderColor: Colors.border, justifyContent: 'center', alignItems: 'center' },
  imageMissingText: { fontSize: 13, color: Colors.subtleText },
  questionText: { fontSize: 17, fontWeight: '600', lineHeight: 26 },
  challengeBadge: {
    alignSelf: 'flex-start',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
    marginBottom: 12,
    backgroundColor: Colors.indigoBg,
  },
  challengeBadgeText: { fontSize: 12, fontWeight: '600', color: Colors.indigo },
  challengeBadgeComplete: {
    alignSelf: 'flex-start',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
    marginBottom: 12,
    backgroundColor: Colors.emeraldBg,
  },
  challengeBadgeCompleteText: { fontSize: 12, fontWeight: '700', color: Colors.emerald },

  // Options
  optionList: { gap: 10, marginBottom: 14 },

  // Explanation
  explanation: { borderRadius: 12, padding: 16, marginBottom: 14, borderLeftWidth: 3 },
  explanationGreen: { backgroundColor: Colors.emeraldBg, borderLeftColor: Colors.emerald },
  explanationRed:   { backgroundColor: Colors.redBg, borderLeftColor: Colors.red },
  explanationTitle: { fontSize: 15, fontWeight: '700', marginBottom: 4 },
  explanationTitleGreen: { color: Colors.emerald },
  explanationTitleRed:   { color: Colors.red },
  explanationBody: { fontSize: 14, lineHeight: 21 },
  explanationBodyGreen: { color: '#065F46' },
  explanationBodyRed:   { color: '#991B1B' },

  // Buttons
  primaryButton: {
    backgroundColor: Colors.indigo,
    borderRadius: 14,
    paddingVertical: 16,
    alignItems: 'center',
    marginTop: 4,
    marginBottom: 10,
  },
  primaryButtonText: { color: Colors.cardWhite, fontSize: 16, fontWeight: '700' },
  nextFooter: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 12, width: '100%', maxWidth: 720, alignSelf: 'center' },
  primaryButtonFooter: { marginTop: 0, marginBottom: 0, minHeight: 48, justifyContent: 'center' },
  dueBadge: { color: '#FFFFFF', fontSize: 12, fontWeight: '600', marginTop: 4 },
  outlineButton: {
    backgroundColor: Colors.cardWhite,
    borderRadius: 14,
    paddingVertical: 16,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: Colors.border,
    marginBottom: 10,
  },
  outlineButtonText: { color: Colors.indigo, fontSize: 16, fontWeight: '600' },

  // Results screen
  scoreBanner: {
    backgroundColor: Colors.cardWhite,
    borderRadius: 20,
    borderWidth: 1,
    paddingVertical: 32,
    alignItems: 'center',
    marginBottom: 16,
  },
  resultEmoji: { fontSize: 56, marginBottom: 8 },
  resultLabel: { fontSize: 22, fontWeight: '900', letterSpacing: 2, marginBottom: 8 },
  scoreValue: { fontSize: 72, fontWeight: '900', color: Colors.textPrimary, lineHeight: 80 },
  scorePct: { fontSize: 20, color: Colors.mutedText, fontWeight: '600', marginTop: 4 },
  xpNotif: {
    fontSize: 16,
    fontWeight: '700',
    color: Colors.indigo,
    marginTop: 10,
  },
  resultStreakPill: {
    marginTop: 10,
    backgroundColor: '#FFFBEB',
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderWidth: 0.5,
    borderColor: '#F59E0B',
  },
  resultStreakText: { fontSize: 14, fontWeight: '700', color: '#92400E' },
  topicSummaryList: { gap: 10, marginBottom: 20 },
  topicSummaryRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  topicSummaryLabel: { width: 120, fontSize: 12, fontWeight: '600', color: Colors.textPrimary },
  topicSummaryBar: { flex: 1, height: 8, borderRadius: 4, backgroundColor: '#E5E7EB', overflow: 'hidden' },
  topicSummaryFill: { height: '100%', borderRadius: 4 },
  topicSummaryPct: { width: 36, fontSize: 12, fontWeight: '700', color: Colors.mutedText, textAlign: 'right' },
  motivationalMsg: {
    fontSize: 16,
    textAlign: 'center',
    lineHeight: 24,
    paddingHorizontal: 8,
    marginBottom: 20,
    fontWeight: '600',
  },
  sectionLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: Colors.mutedText,
    letterSpacing: 1,
    textTransform: 'uppercase',
    marginBottom: 10,
  },
  breakdownList: { gap: 8, marginBottom: 24 },
  breakdownRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    borderRadius: 12,
    padding: 14,
    gap: 10,
    borderLeftWidth: 3,
  },
  breakdownRowCorrect: { backgroundColor: Colors.emeraldBg, borderLeftColor: Colors.emerald },
  breakdownRowWrong:   { backgroundColor: Colors.redBg, borderLeftColor: Colors.red },
  breakdownDot: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    marginTop: 1,
  },
  dotGreen: { backgroundColor: Colors.emerald },
  dotRed:   { backgroundColor: Colors.red },
  dotText: { color: Colors.cardWhite, fontSize: 12, fontWeight: '800' },
  breakdownText: { flex: 1, fontSize: 13, color: Colors.textPrimary, lineHeight: 20 },

  tutorButton: {
    borderRadius: 14,
    borderWidth: 1,
    borderColor: Colors.indigo,
    backgroundColor: Colors.cardWhite,
    paddingVertical: 14,
    alignItems: 'center',
    marginBottom: 8,
  },
  tutorButtonText: { color: Colors.indigo, fontSize: 15, fontWeight: '700' },

  // AI tutor
  explainButton: {
    backgroundColor: Colors.emeraldBg,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Colors.indigo,
    paddingVertical: 12,
    alignItems: 'center',
    marginBottom: 8,
  },
  explainButtonText: { color: Colors.indigo, fontSize: 14, fontWeight: '700' },
  aiLoadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 12,
    marginBottom: 8,
  },
  aiLoadingText: { color: Colors.mutedText, fontSize: 14 },
  aiCard: {
    backgroundColor: Colors.surfaceGray,
    borderRadius: 12,
    padding: 14,
    marginBottom: 8,
    borderLeftWidth: 3,
    borderLeftColor: Colors.indigo,
  },
  aiCardTitle: {
    fontSize: 11,
    fontWeight: '800',
    color: Colors.indigo,
    letterSpacing: 1,
    marginBottom: 6,
  },
  aiCardBody: { fontSize: 14, color: Colors.textDark, lineHeight: 22 },
  aiSignInBtn: {
    alignSelf: 'flex-start',
    backgroundColor: Colors.indigo,
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 8,
    marginTop: 10,
  },
  aiSignInBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },

  // Achievement banner
  achievementBanner: {
    backgroundColor: Colors.indigoBg,
    borderRadius: 14,
    padding: 14,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: Colors.indigo,
    borderLeftWidth: 4,
    borderLeftColor: Colors.indigo,
  },
  achievementBannerTitle: {
    fontSize: 11,
    fontWeight: '800',
    color: Colors.indigo,
    letterSpacing: 1,
    marginBottom: 6,
  },
  achievementBannerItem: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.textPrimary,
    marginBottom: 2,
  },

  // Battle header
  battleHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  battleHeaderLeft: { gap: 2 },
  battleHeaderRight: { flexDirection: 'row', gap: 10 },
  battleLabel: {
    fontSize: 11,
    fontWeight: '800',
    color: Colors.red,
    letterSpacing: 1,
  },
  battleProgress: { fontSize: 13, fontWeight: '600', color: Colors.mutedText },
  comboBadge: {
    backgroundColor: Colors.surfaceGray,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 6,
    alignItems: 'center',
    minWidth: 54,
  },
  comboValue: { fontSize: 18, fontWeight: '900', lineHeight: 22 },
  comboLabel: { fontSize: 9, fontWeight: '700', color: Colors.mutedText, letterSpacing: 0.5 },
  battleScoreBadge: {
    backgroundColor: Colors.surfaceGray,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: Colors.border,
    paddingHorizontal: 10,
    paddingVertical: 6,
    alignItems: 'center',
    minWidth: 54,
  },
  battleScoreValue: { fontSize: 18, fontWeight: '900', color: Colors.textPrimary, lineHeight: 22 },
  battleScoreLabel: { fontSize: 9, fontWeight: '700', color: Colors.mutedText, letterSpacing: 0.5 },
  battleTopicsRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 12,
  },
  battleTopicChip: {
    fontSize: 20,
    backgroundColor: Colors.surfaceGray,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 4,
    overflow: 'hidden',
  },
  battleAutoAdvance: {
    alignItems: 'center',
    paddingVertical: 12,
  },
  battleAutoAdvanceText: { fontSize: 13, color: Colors.mutedText, fontStyle: 'italic' },

  // Battle results
  battleResultScore: { fontSize: 72, fontWeight: '900', color: Colors.textPrimary, lineHeight: 80 },
  battleStatRow: {
    flexDirection: 'row',
    gap: 12,
    marginBottom: 16,
  },
  battleStat: {
    flex: 1,
    backgroundColor: Colors.cardWhite,
    borderRadius: 14,
    padding: 16,
    alignItems: 'center',
    borderWidth: 0.5,
    borderColor: Colors.border,
  },
  battleStatValue: {
    fontSize: 26,
    fontWeight: '800',
    color: Colors.textPrimary,
    marginBottom: 4,
  },
  battleStatLabel: { fontSize: 11, color: Colors.mutedText, fontWeight: '500' },
  battleHint: {
    backgroundColor: Colors.amberBg,
    borderRadius: 12,
    padding: 14,
    marginBottom: 16,
    borderLeftWidth: 3,
    borderLeftColor: Colors.amber,
  },
  battleHintText: { fontSize: 13, color: Colors.amber, fontWeight: '600' },
  battleExitButton: {
    backgroundColor: Colors.cardWhite,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: Colors.border,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  battleExitText: { fontSize: 12, fontWeight: '600', color: Colors.mutedText },

  speakerBtn: {
    alignSelf: 'flex-end',
    paddingHorizontal: 8,
    paddingVertical: 4,
    backgroundColor: Colors.surfaceGray,
    borderRadius: 6,
    marginBottom: 8,
  },
  speakerBtnText: { fontSize: 11, fontWeight: '700' as const, color: Colors.indigo },
  bookmarkBtn: {
    position: 'absolute',
    top: 12,
    right: 12,
    padding: 4,
  },
  bookmarkBtnText: { fontSize: 20 },

  // Daily limit gate (noBookmarks empty state)
  limitTitle: { fontSize: 22, fontWeight: '800', color: Colors.amber, textAlign: 'center' },
  limitBody: { fontSize: 15, color: Colors.mutedText, textAlign: 'center', lineHeight: 22 },
  limitBackBtn: { paddingVertical: 8 },
  limitNotice: { alignItems: 'center', gap: 16, marginBottom: 20 },
  limitBackText: { color: Colors.mutedText, fontSize: 14, fontWeight: '600' },
  allowanceText: { fontSize: 13, fontWeight: '600', textAlign: 'center', marginTop: -4 },
  // Daily limit reached, shown after the results (fixed colours: readable on light and dark backgrounds)
  limitCard: { backgroundColor: '#EEF2FF', borderRadius: 16, borderWidth: 1.5, borderColor: '#4F46E5', padding: 18, gap: 8, marginBottom: 16 },
  limitCardTitle: { fontSize: 17, fontWeight: '800', color: '#111827' },
  limitCardBody: { fontSize: 14, lineHeight: 20, color: '#374151' },
  limitCardBtn: { backgroundColor: '#4F46E5', borderRadius: 12, paddingVertical: 12, paddingHorizontal: 16, alignItems: 'center', minHeight: 44, justifyContent: 'center', marginTop: 4 },
  limitCardBtnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },

  // Weak Spot Drill
  weakSpotButton: {
    backgroundColor: Colors.cardWhite,
    borderRadius: 16,
    padding: 20,
    borderWidth: 1,
    borderColor: Colors.amber,
  },
  // No opacity: locked text must stay readable (UX-R 3/11); the lock icon marks it.
  weakSpotButtonDisabled: { borderColor: Colors.border, borderStyle: 'dashed' },
  // UX-R 5/11: mode titles carry a real icon (were [!] [>] [x] placeholders).
  modeTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 },
  modeTitleText: { marginBottom: 0 },
  weakSpotButtonTitle:    { fontSize: 18, fontWeight: '800', color: Colors.amber, marginBottom: 4 },
  weakSpotButtonSubtitle: { fontSize: 13, fontWeight: '600', color: Colors.mutedText, marginBottom: 6 },
  weakSpotButtonSub:      { fontSize: 12, color: Colors.mutedText, lineHeight: 18 },
  weakHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  weakHeaderCenter: { alignItems: 'center', gap: 2 },
  weakModeLabel: { fontSize: 11, fontWeight: '800', color: Colors.amber, letterSpacing: 1 },
  weakProgress:  { fontSize: 13, fontWeight: '600' },
  weakConsecBadge: {
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 6,
    alignItems: 'center',
    minWidth: 54,
  },
  weakConsecValue: { fontSize: 18, fontWeight: '900', lineHeight: 22 },
  weakConsecLabel: { fontSize: 9, fontWeight: '700', letterSpacing: 0.5 },
  weakBarTrack: {
    height: 6,
    backgroundColor: Colors.surfaceGray,
    borderRadius: 3,
    marginBottom: 14,
    overflow: 'hidden',
  },
  weakBarFill: { height: 6, backgroundColor: Colors.emerald, borderRadius: 3 },
  weakClearedBanner: {
    backgroundColor: Colors.emeraldBg,
    borderRadius: 12,
    padding: 20,
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: Colors.emerald,
    marginBottom: 14,
  },
  weakClearedText: { fontSize: 22, fontWeight: '900', color: Colors.emerald },
  weakResultBadgeLabel: { fontSize: 13, fontWeight: '800', letterSpacing: 1, marginBottom: 4 },
  weakTopicList: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 20 },
  weakTopicChip: {
    backgroundColor: Colors.emeraldBg,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderWidth: 0.5,
    borderColor: Colors.emerald,
  },
  weakTopicChipText: { fontSize: 13, fontWeight: '600', color: Colors.emerald },

  // Comparative stats
  comparativeCard: {
    backgroundColor: Colors.indigoBg,
    borderRadius: 12,
    padding: 14,
    marginBottom: 14,
    borderWidth: 0.5,
    borderColor: Colors.indigo,
  },
  comparativeText: { fontSize: 14, color: Colors.textDark, lineHeight: 20 },
  comparativePct:  { fontWeight: '800', color: Colors.indigo },
  comparativeAvg:  { fontSize: 12, color: Colors.mutedText, marginTop: 4 },

  // Speed Round
  speedButton: {
    backgroundColor: Colors.cardWhite,
    borderRadius: 16,
    padding: 20,
    borderWidth: 1,
    borderColor: Colors.red,
  },
  speedButtonTitle: { fontSize: 18, fontWeight: '800', color: Colors.red, marginBottom: 4 },
  speedButtonSubtitle: { fontSize: 13, fontWeight: '600', color: Colors.mutedText, marginBottom: 6 },
  speedButtonSub: { fontSize: 12, color: Colors.mutedText, lineHeight: 18 },
  speedHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  speedTimerBox: {
    borderRadius: 12,
    borderWidth: 2,
    paddingHorizontal: 16,
    paddingVertical: 8,
    alignItems: 'center',
    minWidth: 70,
  },
  speedTimerValue: { fontSize: 32, fontWeight: '900', lineHeight: 36 },
  speedTimerLabel: { fontSize: 10, fontWeight: '700', letterSpacing: 1 },
  speedProgressBox: { alignItems: 'flex-end', gap: 2 },
  speedProgressText: { fontSize: 13, fontWeight: '600', color: Colors.mutedText },
  speedModeLabel: { fontSize: 10, fontWeight: '800', color: Colors.red, letterSpacing: 1 },
  speedTimerBar: { height: 6, borderRadius: 3, marginBottom: 14, overflow: 'hidden' },
  speedTimerFill: { height: 6, borderRadius: 3 },
  speedRoundBadgeLabel: { fontSize: 13, fontWeight: '800', letterSpacing: 1, marginBottom: 4 },
  speedStatsRow: { flexDirection: 'row', gap: 24, marginTop: 8, marginBottom: 4 },
  speedStat: { alignItems: 'center', gap: 2 },
  speedStatValue: { fontSize: 20, fontWeight: '800' },
  speedStatLabel: { fontSize: 11, fontWeight: '500' },
  speedBonusTag: {
    backgroundColor: Colors.amberBg,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    marginTop: 8,
    borderWidth: 1,
    borderColor: Colors.amber,
  },
  speedBonusText: { fontSize: 13, fontWeight: '700', color: '#D97706' },

  ruleLink: { color: Colors.indigo, fontWeight: '700', textDecorationLine: 'underline' },

  shareLink: { alignSelf: 'center', paddingVertical: 8, paddingHorizontal: 16 },
  shareLinkText: { fontSize: 14, color: Colors.indigo, fontWeight: '600', textDecorationLine: 'underline' },

  // Session tutor nudge card
  sessionNudgeCard: {
    backgroundColor: Colors.amberBg,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: Colors.amber,
    borderLeftWidth: 3,
    borderLeftColor: Colors.amber,
    padding: 14,
    marginBottom: 16,
  },
  sessionNudgeHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  sessionNudgeTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#92400E',
    flex: 1,
    marginRight: 8,
  },
  sessionNudgeDismiss: { fontSize: 15, color: Colors.mutedText, fontWeight: '600' },
  sessionNudgeBody: { fontSize: 13, color: '#78350F', lineHeight: 18, marginBottom: 10 },
  sessionNudgeBtns: { flexDirection: 'row', gap: 8 },
  sessionNudgeAskBtn: {
    flex: 1,
    backgroundColor: Colors.amber,
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
  },
  sessionNudgeAskText: { color: Colors.cardWhite, fontSize: 13, fontWeight: '700' },
  sessionNudgeLaterBtn: {
    flex: 1,
    backgroundColor: Colors.cardWhite,
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: Colors.border,
  },
  sessionNudgeLaterText: { color: Colors.mutedText, fontSize: 13, fontWeight: '600' },

  // Spaced repetition rating
  srRow: {
    backgroundColor: Colors.cardWhite,
    borderRadius: 12,
    borderWidth: 0.5,
    borderColor: Colors.border,
    padding: 12,
    marginBottom: 10,
  },
  srRowLabel: { fontSize: 12, color: Colors.mutedText, fontWeight: '500', marginBottom: 8 },
  srBtns:     { flexDirection: 'row', gap: 8 },
  easyBtn: {
    flex: 1,
    backgroundColor: Colors.emeraldBg,
    borderRadius: 8,
    paddingVertical: 10,
    alignItems: 'center',
  },
  easyBtnText: { fontSize: 14, fontWeight: '700', color: '#065F46' },
  hardBtn: {
    flex: 1,
    backgroundColor: Colors.amberBg,
    borderRadius: 8,
    paddingVertical: 10,
    alignItems: 'center',
  },
  hardBtnText: { fontSize: 14, fontWeight: '700', color: '#92400E' },
});

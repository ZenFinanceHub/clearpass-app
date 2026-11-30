import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BackHandler,
  Image,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  ActivityIndicator,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useNavigation, useRoute, usePreventRemove } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { mockTestExitGuard } from '@/src/mockTestExitGuard';
import { uiV2 } from '@/src/uiFlags';
import { AskPipAboutThis } from '@/src/nav/AskPipAboutThis';
import { usePipVisibility } from '@/src/PipVisibilityContext';
import {
  Achievement,
  MockTestResult,
  Question,
  TopicCategory,
  XP_REWARDS,
  applyCorrectAnswerToChallenge,
  awardXp,
  checkAchievements,
  didChallengeJustComplete,
} from '@clearpass/core';
import { learnerReadiness } from '@/src/readinessData';
import { allQuestions, questionsByTopic } from '@clearpass/content';
import {
  createFreshUserProgress,
  loadUserProgress,
  recordWeakSpotResult,
  saveUserProgress,
} from '@/src/storage';
import { isPremium } from '@/src/subscription';
import { useTheme } from '@/src/theme';
import { claimCelebrations, type Celebration } from '@/src/celebrations';
import { maybeRequestReview, ReviewTrigger } from '@/src/reviewPrompt';
import * as Haptics from 'expo-haptics';
import { CelebrationModal } from '@/src/components/CelebrationModal';
import { ShareCardModal } from '@/src/components/ShareableCard';
import { OfflineBanner } from '@/src/components/OfflineBanner';
import { Pip } from '@/src/components/Pip';
import { AnswerOptions, LABELS } from '@/src/components/AnswerOptions';
import { Colors } from '@/src/constants/theme';
import { PaywallPrompt } from '@/src/components/PaywallPrompt';
import { hasFreeMockLeft, testDateUrgencyLine } from '@/src/conversion';
import { logFunnelEvent, logFunnelEventOnce } from '@/src/funnel';
import { useTrialDays } from '@/src/purchaseGate';
import { paywallHref } from '@/src/paywallNav';
import { mockOutcomeCopy, weakestMockTopics } from '@/src/mockResultCopy';
import { topicPracticeRoute } from '@/src/home/homeViewModel';
import { withTapNonce } from '@/src/nav/routeMap';
import { useDesignTheme } from '@/src/design';
import { Button, Card, Icon, Text as V2Text } from '@/src/ui';

const TOTAL_QUESTIONS = 50;
const TIME_LIMIT_SECONDS = 57 * 60;
const PASS_MARK = 43;
const QUICK_QUESTIONS = 25;
const QUICK_TIME_SECONDS = 28 * 60;
const QUICK_PASS_MARK = 22;

const TOPIC_LABELS: Record<TopicCategory, string> = {
  [TopicCategory.Alertness]: 'Alertness',
  [TopicCategory.Attitude]: 'Attitude',
  [TopicCategory.SafetyAndYourVehicle]: 'Safety & Vehicle',
  [TopicCategory.SafetyMargins]: 'Safety Margins',
  [TopicCategory.HazardAwareness]: 'Hazard Awareness',
  [TopicCategory.VulnerableRoadUsers]: 'Vulnerable Users',
  [TopicCategory.OtherTypes]: 'Other Vehicles',
  [TopicCategory.VehicleHandling]: 'Vehicle Handling',
  [TopicCategory.MotorwayRules]: 'Motorway Rules',
  [TopicCategory.RulesOfTheRoad]: 'Rules of Road',
  [TopicCategory.RoadAndTrafficSigns]: 'Road Signs',
  [TopicCategory.DocumentsAndRegulations]: 'Documents',
  [TopicCategory.AccidentsAndEmergencies]: 'Accidents',
  [TopicCategory.VehicleLoading]: 'Vehicle Loading',
};

function buildTestQuestions(count: number = TOTAL_QUESTIONS): Question[] {
  const selected: Question[] = [];
  const usedIds = new Set<string>();

  for (const cat of Object.values(TopicCategory)) {
    const pool = questionsByTopic[cat];
    if (!pool || pool.length === 0) continue;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    selected.push(pick);
    usedIds.add(pick.id);
  }

  const remaining = allQuestions.filter((q) => !usedIds.has(q.id));
  for (let i = remaining.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [remaining[i], remaining[j]] = [remaining[j], remaining[i]];
  }
  selected.push(...remaining.slice(0, count - selected.length));

  for (let i = selected.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [selected[i], selected[j]] = [selected[j], selected[i]];
  }

  return selected;
}

function formatTime(totalSeconds: number): string {
  const s = Math.max(0, totalSeconds);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

type TopicTally = { correct: number; total: number };
type ByTopic = Partial<Record<TopicCategory, TopicTally>>;

function scoreTest(questions: Question[], answers: (number | null)[]): { correct: number; byTopic: ByTopic } {
  let correct = 0;
  const byTopic: ByTopic = {};
  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    if (!byTopic[q.topicCategory]) byTopic[q.topicCategory] = { correct: 0, total: 0 };
    byTopic[q.topicCategory]!.total += 1;
    if (answers[i] === q.correctIndex) { correct += 1; byTopic[q.topicCategory]!.correct += 1; }
  }
  return { correct, byTopic };
}

type Phase = 'start' | 'test' | 'review' | 'results';
type ReviewFilter = 'all' | 'wrong' | 'flagged';
type ResultData = { correct: number; timeTaken: number; byTopic: ByTopic; xpEarned: number; newAchievements: Achievement[]; passed: boolean; streakDays: number; total: number; passMark: number; pauseCount?: number; pausedSeconds?: number; freeRun?: boolean };

export default function MockScreen() {
  const theme = useTheme();
  const styles = useMockStyles();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const route = useRoute();
  const { setHidden: setPipHidden } = usePipVisibility();
  const [phase, setPhase] = useState<Phase>('start');
  const [questions, setQuestions] = useState<Question[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [userAnswers, setUserAnswers] = useState<(number | null)[]>([]);
  const [flagged, setFlagged] = useState<Set<number>>(new Set());
  const [timeRemaining, setTimeRemaining] = useState(TIME_LIMIT_SECONDS);
  const [resultData, setResultData] = useState<ResultData | null>(null);
  const [showGrid, setShowGrid] = useState(false);
  const [expandedRows, setExpandedRows] = useState<Set<number>>(new Set());
  const [activeCelebration, setActiveCelebration] = useState<Celebration | null>(null);
  const reviewTriggerRef = useRef<ReviewTrigger | null>(null);
  const [isPaused, setIsPaused] = useState(false);
  const [mockMode, setMockMode] = useState<'standard' | 'quick'>('standard');
  const [locked, setLocked] = useState(false);
  // Free learners get one Quick Mock. freeRun marks the test in progress as
  // that free one, so its results screen carries the upgrade card.
  const [freeMockAvailable, setFreeMockAvailable] = useState(false);
  // Nothing startable is shown until the Pro / free-mock check has
  // finished: otherwise a free user could tap Standard during the read.
  const [gateReady, setGateReady] = useState(false);
  const freeRunRef = useRef(false);
  const [urgencyLine, setUrgencyLine] = useState<string | null>(null);

  const questionsRef = useRef<Question[]>([]);
  const answersRef = useRef<(number | null)[]>([]);
  const timeRemainingRef = useRef(TIME_LIMIT_SECONDS);
  const hasSubmittedRef = useRef(false);
  const activeLimitRef = useRef(TIME_LIMIT_SECONDS);
  const activePassMarkRef = useRef(PASS_MARK);
  const activeTotalRef = useRef(TOTAL_QUESTIONS);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Mirrors `phase` for the focus-effect below to read without being in its
  // useCallback deps — see that effect's comment for why.
  const phaseRef = useRef<Phase>('start');
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  // Set true immediately before navigating to Ask Pip from review, so the
  // focus-effect below can tell "returning from a deliberate Ask Pip detour"
  // apart from "some other reason this tab regained focus while stale" and
  // skip the reset for the former. Cleared wherever a fresh start is
  // guaranteed — see resetToStartScreen and handleStart — so a stale true
  // left behind by an abandoned/incomplete round trip can't go on
  // suppressing a legitimate reset for an unrelated, later test.
  const returningFromTutorRef = useRef(false);

  // Pause tracking for the result record — refs, not state, so a re-render
  // mid-pause can't drop a partial interval. pauseCountRef only increments
  // for a deliberate timerGroup tap; pausedSecondsRef accumulates every
  // stopped-clock interval regardless of what stopped it (tap or
  // requestExit), via pauseStartRef marking when the current interval began.
  const pauseCountRef = useRef(0);
  const pausedSecondsRef = useRef(0);
  const pauseStartRef = useRef<number | null>(null);

  function beginPauseInterval() {
    if (pauseStartRef.current === null) pauseStartRef.current = Date.now();
  }

  function endPauseInterval() {
    if (pauseStartRef.current !== null) {
      pausedSecondsRef.current += Math.round((Date.now() - pauseStartRef.current) / 1000);
      pauseStartRef.current = null;
    }
  }

  // Non-Pro users see an in-place locked state on this screen (below) rather
  // than being redirected away — a forced router.replace('/paywall') on
  // focus is exactly the kind of visible external-purchase-adjacent flow
  // Apple's 3.1.1 review would hit immediately on iOS.
  //
  // Also resets a stale results/review screen on refocus: mockTestExitGuard
  // (see app/(tabs)/_layout.tsx's tabPress listener) only blocks switching
  // tabs away during phase === 'test', so leaving via the tab bar while on
  // 'results' or 'review' isn't intercepted at all — this screen stays
  // mounted with its old phase/resultData and resurfaces the finished test
  // on return. Reads phaseRef, not `phase` directly, and keeps this
  // callback's deps empty: useFocusEffect re-invokes its callback the
  // moment the callback's identity changes AND the screen is already
  // focused, so putting `phase` in the deps here would fire the reset the
  // instant a test finishes while this tab is still focused, wiping the
  // results screen the moment it appears. A stable callback only runs on
  // genuine focus transitions (mount-while-focused, and later refocus
  // events), by which point phaseRef.current safely reflects the latest
  // phase. Never fires for phase === 'test' — that's not one of the two
  // checked values, so a mid-test focus regain (there is no tab-switch path
  // to get there without going through the guard anyway) is left alone.
  useFocusEffect(
    useCallback(() => {
      void (async () => {
        const [premium, progress] = await Promise.all([isPremium(), loadUserProgress()]);
        const freeLeft = !premium && hasFreeMockLeft(progress);
        setFreeMockAvailable(freeLeft);
        setLocked(!premium && !freeLeft);
        setUrgencyLine(premium ? null : testDateUrgencyLine(progress));
        setGateReady(true);
      })();
      if (phaseRef.current === 'results' || phaseRef.current === 'review') {
        if (returningFromTutorRef.current) {
          returningFromTutorRef.current = false;
        } else {
          resetToStartScreen();
        }
      }
    }, []),
  );

  useEffect(() => {
    if (phase !== 'test' || isPaused) {
      if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
      return;
    }
    timerRef.current = setInterval(() => {
      setTimeRemaining((prev) => {
        const next = prev - 1;
        timeRemainingRef.current = next;
        return next;
      });
    }, 1000);
    return () => { if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; } };
  }, [phase, isPaused]);

  useEffect(() => {
    if (phase === 'test' && timeRemaining <= 0) void doSubmit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeRemaining, phase]);

  // ── Exit confirmation ──
  // Leaving mid-test must never look like a completed mock test: the timer
  // stops, and (per the existing design — see the daily-challenge comment in
  // doSubmit) skipping doSubmit() already means zero credit, not partial.
  const [exitModalVisible, setExitModalVisible] = useState(false);
  const pendingExitRef = useRef<(() => void) | null>(null);
  // Whether the test was already manually paused (see the timerGroup tap
  // handler below) when the exit modal was requested — hardware back and the
  // tab-press guard can both fire requestExit() regardless of isPaused, and
  // cancelExit() must not un-pause a test the user paused on purpose.
  const wasPausedBeforeExitRef = useRef(false);

  function requestExit(onConfirmed?: () => void) {
    wasPausedBeforeExitRef.current = isPaused;
    if (!isPaused) {
      beginPauseInterval(); // counts toward pausedSeconds, but NOT pauseCount —
      setIsPaused(true);    // cancelling an exit isn't a pause the learner chose
    }
    pendingExitRef.current = onConfirmed ?? null;
    setExitModalVisible(true);
  }

  function confirmExit() {
    setExitModalVisible(false);
    endPauseInterval();
    setIsPaused(false);
    setPhase('start'); // triggers the timer effect's cleanup above
    const run = pendingExitRef.current;
    pendingExitRef.current = null;
    run?.();
  }

  function cancelExit() {
    setExitModalVisible(false);
    if (!wasPausedBeforeExitRef.current) {
      endPauseInterval();
      setIsPaused(false);
    }
    pendingExitRef.current = null;
  }

  // Covers a genuine stack/route removal (e.g. a forced redirect elsewhere
  // while mid-test). Tab-bar taps don't fire this — see mockTestExitGuard.
  usePreventRemove(phase === 'test', ({ data }) => {
    requestExit(() => navigation.dispatch(data.action));
  });

  // Android hardware back: with no push-based back stack on this tab-root
  // screen, the default action would silently switch to the first tab
  // rather than emit a removal event, so beforeRemove can't catch it either.
  // Also covers 'review' — falling through to the default action would send
  // the user to Home instead of back to their results, unlike 'results'
  // itself, where Home is genuinely where "leaving" should go (same
  // destination onDone already sends you to), so it's left unhandled here
  // and the focus-effect above cleans up if it's ever revisited stale.
  useEffect(() => {
    if (Platform.OS === 'web' || (phase !== 'test' && phase !== 'review')) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (phase === 'test') {
        requestExit();
      } else {
        setPhase('results');
      }
      return true;
    });
    return () => sub.remove();
  }, [phase]);

  // Registers this screen with the tab-bar tabPress guard in
  // app/(tabs)/_layout.tsx — see mockTestExitGuard for why switching tabs
  // needs to be intercepted there instead of here.
  useEffect(() => {
    mockTestExitGuard.active = phase === 'test';
    mockTestExitGuard.routeKey = route.key;
    mockTestExitGuard.requestExit = requestExit;
    return () => {
      mockTestExitGuard.active = false;
      mockTestExitGuard.requestExit = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, route.key]);

  // Hides the floating Pip FAB while a test is in progress — it sat over
  // the flag button in the top bar. Same PipVisibilityContext mechanism
  // hazard.tsx's VideoSurface already uses for the clip player/solution
  // screens; shared global flag, so only one screen needs to be hiding it
  // at a time in practice.
  useEffect(() => {
    setPipHidden(phase === 'test');
    return () => setPipHidden(false);
  }, [phase, setPipHidden]);

  function handleStart(mode: 'standard' | 'quick') {
    // The free mock is the Quick Mock only; Standard stays Pro.
    if (freeMockAvailable && mode === 'standard') {
      logFunnelEvent('paywall_prompt_tapped', { reason: 'mock_standard_locked' });
      router.push(paywallHref('mock', '/(tabs)/mock') as never);
      return;
    }
    freeRunRef.current = freeMockAvailable;
    if (freeRunRef.current) logFunnelEvent('free_mock_started', { mode });
    logFunnelEvent('feature_used', { feature: mode === 'quick' ? 'mock_quick' : 'mock_full' });
    const activeTotal = mode === 'quick' ? QUICK_QUESTIONS : TOTAL_QUESTIONS;
    const activeTime = mode === 'quick' ? QUICK_TIME_SECONDS : TIME_LIMIT_SECONDS;
    const activeMark = mode === 'quick' ? QUICK_PASS_MARK : PASS_MARK;
    setMockMode(mode);
    activeLimitRef.current = activeTime;
    activePassMarkRef.current = activeMark;
    activeTotalRef.current = activeTotal;
    hasSubmittedRef.current = false;
    setIsPaused(false);
    pauseCountRef.current = 0;
    pausedSecondsRef.current = 0;
    pauseStartRef.current = null;
    returningFromTutorRef.current = false;
    const qs = buildTestQuestions(activeTotal);
    const initialAnswers: (number | null)[] = Array(qs.length).fill(null);
    questionsRef.current = qs;
    answersRef.current = initialAnswers;
    timeRemainingRef.current = activeTime;
    setQuestions(qs);
    setUserAnswers(initialAnswers);
    setFlagged(new Set());
    setCurrentIndex(0);
    setTimeRemaining(activeTime);
    setResultData(null);
    setExpandedRows(new Set());
    setShowGrid(false);
    setPhase('test');
  }

  function handleSelect(optionIndex: number) {
    logFunnelEventOnce('first_question_answered', { source: 'mock' });
    const next = [...answersRef.current];
    next[currentIndex] = optionIndex;
    answersRef.current = next;
    setUserAnswers([...next]);
    void Haptics.selectionAsync();
  }

  function toggleFlag(idx: number) {
    setFlagged((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx); else next.add(idx);
      return next;
    });
  }

  function toggleExpand(idx: number) {
    setExpandedRows((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx); else next.add(idx);
      return next;
    });
  }

  async function doSubmit() {
    if (hasSubmittedRef.current) return;
    hasSubmittedRef.current = true;
    if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
    endPauseInterval(); // defensive: close out any pause interval still open

    const qs = questionsRef.current;
    const ans = answersRef.current;
    const timeTaken = activeLimitRef.current - Math.max(0, timeRemainingRef.current);
    const { correct, byTopic } = scoreTest(qs, ans);
    for (let i = 0; i < qs.length; i++) {
      await recordWeakSpotResult(qs[i].id, ans[i] === qs[i].correctIndex);
    }
    const passed = correct >= activePassMarkRef.current;

    const topicBreakdown = Object.values(TopicCategory).reduce((acc, cat) => {
      const t = byTopic[cat];
      acc[cat] = t && t.total > 0 ? Math.round((t.correct / t.total) * 100) : 0;
      return acc;
    }, {} as Record<TopicCategory, number>);

    const mockResult: MockTestResult = {
      id: String(Date.now()),
      score: correct,
      passed,
      takenAt: new Date().toISOString(),
      timeTakenSeconds: timeTaken,
      topicBreakdown,
      pauseCount: pauseCountRef.current,
      pausedSeconds: pausedSecondsRef.current,
      total: activeTotalRef.current,
      passMark: activePassMarkRef.current,
    };

    const existing = await loadUserProgress();
    let progress = existing ?? createFreshUserProgress();
    progress = { ...progress, mockTestHistory: [...progress.mockTestHistory, mockResult], lastStudied: new Date().toISOString() };
    progress.readinessScore = learnerReadiness(progress).value; // D24: the shared readiness estimate

    let xpEarned = XP_REWARDS.MOCK_COMPLETED;
    if (passed) xpEarned += XP_REWARDS.MOCK_PASSED;
    progress = awardXp(progress, xpEarned);

    const today = new Date().toISOString().split('T')[0];
    const dc = progress.dailyChallenge;
    if (dc && dc.date === today && !dc.completed) {
      if (dc.challengeType === 'mock') {
        progress = awardXp(progress, XP_REWARDS.DAILY_CHALLENGE);
        xpEarned += XP_REWARDS.DAILY_CHALLENGE;
        progress = { ...progress, dailyChallenge: { ...dc, currentCount: dc.targetCount, completed: true } };
      } else if (dc.challengeType === 'topic' && dc.topicCategory) {
        // Applied once, in bulk, at submit — mirroring the 'mock' handling
        // above rather than per-question like practice.tsx's handleAnswer.
        // Every exit from the 'test' phase (timeout, Submit, and the
        // "abandon" flow, which is itself just "Submit & End Test") reaches
        // this function, so an actually-abandoned test (app closed/
        // backgrounded) simply never runs it — zero credit, not partial or
        // inconsistent credit. No separate per-question wiring needed here.
        // DailyChallenge.topicCategory is a plain string (decoupled from the
        // enum for serialization), but it's always populated from a real
        // TopicCategory value in dailyChallenge.ts's templates.
        const topicCorrect = byTopic[dc.topicCategory as TopicCategory]?.correct ?? 0;
        let updatedDc = dc;
        for (let i = 0; i < topicCorrect; i++) {
          updatedDc = applyCorrectAnswerToChallenge(updatedDc, dc.topicCategory);
        }
        if (updatedDc !== dc) {
          const justCompleted = didChallengeJustComplete(dc, updatedDc);
          progress = { ...progress, dailyChallenge: updatedDc };
          if (justCompleted) {
            progress = awardXp(progress, XP_REWARDS.DAILY_CHALLENGE);
            xpEarned += XP_REWARDS.DAILY_CHALLENGE;
          }
        }
      }
    }

    const { newAchievements, updatedProgress: achieved } = checkAchievements(progress);
    // One celebration for everything this mock reached, recorded on the
    // progress saved just below (see src/celebrationPlan.ts).
    let updatedProgress = achieved;
    let celebration: Celebration | null = null;
    try {
      const claimed = await claimCelebrations(achieved, { before: existing ?? createFreshUserProgress(), achievements: newAchievements });
      updatedProgress = claimed.progress;
      celebration = claimed.celebration;
    } catch {}
    await saveUserProgress(updatedProgress);

    // Review prompt: passed mocks only (Standard 43/50, Quick 22/25 via the
    // same `passed` above). Held until any celebration modal is dismissed.
    const celebrating = celebration !== null;
    if (celebration) setActiveCelebration(celebration);
    if (passed) {
      if (celebrating) reviewTriggerRef.current = 'mock_passed';
      else void maybeRequestReview('mock_passed');
    }

    if (freeRunRef.current) {
      logFunnelEvent('free_mock_completed', { passed, correct, total: activeTotalRef.current });
      setFreeMockAvailable(false);
    }
    setResultData({ correct, timeTaken, byTopic, xpEarned, newAchievements, passed, streakDays: updatedProgress.studyStreakDays ?? 0, total: activeTotalRef.current, passMark: activePassMarkRef.current, pauseCount: pauseCountRef.current, pausedSeconds: pausedSecondsRef.current, freeRun: freeRunRef.current });
    void (passed
      ? Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      : Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning));
    setPhase('results');
  }

  // Leaving the finished-test screens for good (currently only "Done" from
  // results) must clear everything those branches render, or a tab that
  // stays mounted in the background (React Navigation tabs don't unmount on
  // blur) shows the just-finished test again on return instead of the start
  // screen. phase alone gates which branch renders, so this is the only
  // strictly required line — the rest just avoids holding onto a full
  // finished result/expanded-row state indefinitely, mirroring what
  // handleStart() already resets at the START of the next test.
  function resetToStartScreen() {
    setPhase('start');
    setResultData(null);
    setShowGrid(false);
    setExpandedRows(new Set());
    returningFromTutorRef.current = false;
  }

  function handleCelebDismiss() {
    setActiveCelebration(null);
    const trigger = reviewTriggerRef.current;
    reviewTriggerRef.current = null;
    if (trigger) void maybeRequestReview(trigger);
  }

  if (phase === 'start') return (
    <>
      <OfflineBanner />
      {!gateReady ? (
        <View style={[styles.lockedWrap, { backgroundColor: theme.backgroundColor }]}>
          <ActivityIndicator color={Colors.indigo} />
        </View>
      ) : locked ? (
        <View style={[styles.lockedWrap, { backgroundColor: theme.backgroundColor }]}>
          <PaywallPrompt
            reason="mock"
            urgencyLine={urgencyLine}
            onUpgrade={() => router.push(paywallHref('mock', '/(tabs)/mock') as never)}
            // ui_v2: a way out that isn't the purchase (free practice is still open).
            onDismiss={uiV2 ? () => router.push('/(tabs)/practice' as never) : undefined}
            dismissLabel="Practise for free instead"
            testID="mock-locked"
          />
        </View>
      ) : (
        <StartView
          onStart={handleStart}
          freeMockAvailable={freeMockAvailable}
        />
      )}
    </>
  );

  if (phase === 'results' && resultData) {
    return (
      <>
        <OfflineBanner />
        <ResultsView
          data={resultData}
          urgencyLine={urgencyLine}
          onReview={() => { setExpandedRows(new Set()); setPhase('review'); }}
          onDone={() => { resetToStartScreen(); router.replace('/(tabs)/home'); }}
          onRetest={resetToStartScreen}
        />
        {activeCelebration && (
          <CelebrationModal event={activeCelebration.events[0]} also={activeCelebration.also} onDismiss={handleCelebDismiss} />
        )}
      </>
    );
  }

  if (phase === 'review') {
    return (
      <ReviewView
        questions={questions}
        userAnswers={userAnswers}
        flagged={flagged}
        expandedRows={expandedRows}
        onToggleExpand={toggleExpand}
        onBack={() => setPhase('results')}
        onLeaveForTutor={() => { returningFromTutorRef.current = true; }}
      />
    );
  }

  // ── TEST PHASE ──
  const q = questions[currentIndex];
  if (!q) return null;

  const selectedOption = userAnswers[currentIndex];
  const answeredCount = userAnswers.filter((a) => a !== null).length;
  const isOnLast = currentIndex === questions.length - 1;
  const showSubmit = isOnLast || answeredCount === questions.length;
  const isWarning = timeRemaining < 5 * 60;
  const isFlagged = flagged.has(currentIndex);

  return (
    <View style={[styles.flex, { backgroundColor: theme.backgroundColor }]}>
      {/* Top bar — three zones: left/right fixed width so the centre timer
          is always exactly centred regardless of qCounter text length,
          instead of the previous two-flex:1-sides approach. */}
      <View style={styles.topBar}>
        <View style={styles.leftZone}>
          <TouchableOpacity
            style={styles.exitBtn}
            onPress={() => requestExit()}
            activeOpacity={0.7}
            accessibilityLabel="Exit mock test"
            hitSlop={{ top: 11, bottom: 11, left: 11, right: 11 }}
          >
            <Text style={styles.exitBtnText}>{'✕'}</Text>
          </TouchableOpacity>
          <Text style={[styles.qCounter, { fontFamily: theme.fontFamily, color: theme.subTextColor }]}>
            {'Q '}{currentIndex + 1}{' / '}{questions.length}
          </Text>
        </View>
        <TouchableOpacity
          style={styles.timerGroup}
          onPress={() => { pauseCountRef.current += 1; beginPauseInterval(); setIsPaused(true); }}
          activeOpacity={0.8}
        >
          <Text style={[styles.timerText, isWarning && styles.timerWarn]}>
            {formatTime(timeRemaining)}
          </Text>
          <Text style={styles.pauseHint}>{'tap to pause'}</Text>
        </TouchableOpacity>
        <View style={styles.rightZone}>
          <TouchableOpacity
            style={styles.flagBtn}
            onPress={() => toggleFlag(currentIndex)}
            activeOpacity={0.7}
            accessibilityLabel={isFlagged ? 'Unflag question' : 'Flag question'}
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          >
            <Icon name={isFlagged ? 'flag' : 'flag-outline'} size={20} color={StyleSheet.flatten([styles.flagIcon, isFlagged && styles.flagIconActive]).color as string} />
          </TouchableOpacity>
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        {/* Question */}
        <View style={styles.questionCard}>
          {isFlagged && (
            <View style={styles.flaggedPill}>
              <Text style={styles.flaggedPillText}>{'FLAGGED'}</Text>
            </View>
          )}
          {q.imageUrl && (
            <Image source={{ uri: q.imageUrl }} style={styles.questionImage} resizeMode="contain" />
          )}
          <Text style={[styles.questionText, { fontSize: theme.fontSize(17), fontFamily: theme.fontFamily, letterSpacing: theme.letterSpacing, lineHeight: theme.lineHeight(26), color: theme.textColor }]}>
            {q.questionText}
          </Text>
        </View>

        {/* Options */}
        <AnswerOptions
          question={q}
          selectedIndex={selectedOption}
          onSelect={handleSelect}
        />

        {/* Navigation */}
        <View style={styles.navRow}>
          <TouchableOpacity
            style={[styles.navBtn, currentIndex === 0 && styles.navBtnDisabled]}
            onPress={() => setCurrentIndex((i) => i - 1)}
            disabled={currentIndex === 0}
            activeOpacity={0.75}
          >
            <Text style={[styles.navBtnText, currentIndex === 0 && styles.navBtnTextDisabled]}>{'< Prev'}</Text>
          </TouchableOpacity>

          <TouchableOpacity style={styles.overviewBtn} onPress={() => setShowGrid(true)} activeOpacity={0.8}>
            <Text style={styles.overviewCount}>{answeredCount}{' / '}{questions.length}</Text>
            <Text style={styles.overviewHint}>{'tap for overview'}</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.navBtn, isOnLast && styles.navBtnDisabled]}
            onPress={() => setCurrentIndex((i) => i + 1)}
            disabled={isOnLast}
            activeOpacity={0.75}
          >
            <Text style={[styles.navBtnText, isOnLast && styles.navBtnTextDisabled]}>{'Next >'}</Text>
          </TouchableOpacity>
        </View>

        {showSubmit && (
          <TouchableOpacity style={styles.submitBtn} onPress={() => void doSubmit()} activeOpacity={0.85}>
            <Text style={styles.submitBtnText}>{'Submit Test'}</Text>
          </TouchableOpacity>
        )}
      </ScrollView>

      {/* Pause overlay */}
      {isPaused && (
        <View style={styles.pauseOverlay}>
          <View style={styles.pauseCard}>
            <Text style={styles.pauseTitle}>{'Test Paused'}</Text>
            <Text style={[styles.timerText, isWarning && styles.timerWarn, { marginVertical: 8 }]}>
              {formatTime(timeRemaining)}
            </Text>
            <Text style={styles.pauseNote}>
              {'Real DVSA tests cannot be paused — this is for practice only'}
            </Text>
            <TouchableOpacity style={styles.resumeBtn} onPress={() => { endPauseInterval(); setIsPaused(false); }} activeOpacity={0.85}>
              <Text style={styles.resumeBtnText}>{'Resume Test'}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.abandonBtn} onPress={() => { endPauseInterval(); setIsPaused(false); void doSubmit(); }} activeOpacity={0.85}>
              <Text style={styles.abandonBtnText}>{'Submit & End Test'}</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {/* Exit confirmation — Modal-based, not Alert.alert (a no-op on react-native-web) */}
      <Modal visible={exitModalVisible} transparent animationType="fade" onRequestClose={cancelExit}>
        <View style={styles.pauseOverlay}>
          <View style={styles.pauseCard}>
            <Text style={styles.pauseTitle}>{'Leave this mock test?'}</Text>
            <Text style={styles.pauseNote}>{"Your progress won't be saved."}</Text>
            <TouchableOpacity style={styles.resumeBtn} onPress={cancelExit} activeOpacity={0.85}>
              <Text style={styles.resumeBtnText}>{'Keep going'}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.abandonBtn} onPress={confirmExit} activeOpacity={0.85}>
              <Text style={styles.abandonBtnText}>{'Leave test'}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Grid overview modal */}
      <Modal visible={showGrid} transparent animationType="slide" onRequestClose={() => setShowGrid(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalBox, { paddingBottom: 20 + insets.bottom }]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{'Question Overview'}</Text>
              <TouchableOpacity onPress={() => setShowGrid(false)} activeOpacity={0.7}>
                <Text style={styles.modalClose}>{'Close'}</Text>
              </TouchableOpacity>
            </View>
            <View style={styles.legendRow}>
              <View style={styles.legendItem}><View style={[styles.legendDot, { backgroundColor: '#D1D5DB' }]} /><Text style={styles.legendLabel}>{'answered'}</Text></View>
              <View style={styles.legendItem}><View style={[styles.legendDot, { backgroundColor: '#F59E0B' }]} /><Text style={styles.legendLabel}>{'flagged'}</Text></View>
              <View style={styles.legendItem}><View style={[styles.legendDot, { backgroundColor: Colors.indigo }]} /><Text style={styles.legendLabel}>{'current'}</Text></View>
            </View>
            <ScrollView>
              <View style={styles.grid}>
                {questions.map((_, idx) => {
                  const answered = userAnswers[idx] !== null;
                  const isFlg = flagged.has(idx);
                  const isCur = idx === currentIndex;
                  return (
                    <TouchableOpacity
                      key={idx}
                      style={[
                        styles.gridCell,
                        answered && styles.gridCellAnswered,
                        isFlg && styles.gridCellFlagged,
                        isCur && styles.gridCellCurrent,
                      ]}
                      onPress={() => { setCurrentIndex(idx); setShowGrid(false); }}
                      activeOpacity={0.7}
                    >
                      <Text style={[styles.gridCellText, (answered || isFlg || isCur) && styles.gridCellTextBright]}>
                        {idx + 1}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

// ── START VIEW ──
function StartView({ onStart, freeMockAvailable }: { onStart: (mode: 'standard' | 'quick') => void; freeMockAvailable: boolean }) {
  const theme = useTheme();
  const styles = useMockStyles();
  return (
    <ScrollView style={[styles.scroll, { backgroundColor: theme.backgroundColor }]} contentContainerStyle={styles.content}>
      <Text style={[styles.screenTitle, { fontSize: theme.fontSize(28), fontFamily: theme.fontFamily, color: theme.textColor }]}>
        {'Mock Theory Test'}
      </Text>
      <Text style={[styles.screenSub, { fontSize: theme.fontSize(14), fontFamily: theme.fontFamily, color: theme.subTextColor }]}>
        {freeMockAvailable ? 'Your first Quick Mock is free — see where you stand today' : 'Choose your session length'}
      </Text>

      <TouchableOpacity style={[styles.modeCard, { backgroundColor: theme.cardColor, borderColor: Colors.indigo }]} onPress={() => onStart('standard')} activeOpacity={0.85}>
        <View style={styles.modeCardHeader}>
          <Text style={styles.modeCardTitle}>{'Standard Mock'}</Text>
          <View style={styles.modeCardBadge}><Text style={styles.modeCardBadgeText}>{freeMockAvailable ? 'Pro' : 'DVSA Format'}</Text></View>
        </View>
        <View style={styles.modeCardStats}>
          <View style={styles.modeStat}><Text style={styles.modeStatEmoji}>{'📝'}</Text><Text style={[styles.modeStatText, { color: theme.textColor }]}>{'50 questions'}</Text></View>
          <View style={styles.modeStat}><Text style={styles.modeStatEmoji}>{'⏱'}</Text><Text style={[styles.modeStatText, { color: theme.textColor }]}>{'57 minutes'}</Text></View>
          <View style={styles.modeStat}><Text style={styles.modeStatEmoji}>{'✅'}</Text><Text style={[styles.modeStatText, { color: theme.textColor }]}>{'Pass: 43/50'}</Text></View>
        </View>
        <View style={styles.modeCardBtn}>
          <Text style={styles.modeCardBtnText}>{freeMockAvailable ? 'Unlock with Pro' : 'Start Standard Test'}</Text>
        </View>
      </TouchableOpacity>

      <TouchableOpacity style={[styles.modeCard, styles.modeCardQuick, { backgroundColor: theme.cardColor }]} onPress={() => onStart('quick')} activeOpacity={0.85}>
        <View style={styles.modeCardHeader}>
          <Text style={styles.modeCardTitle}>{'Quick Mock'}</Text>
          <View style={[styles.modeCardBadge, styles.modeCardBadgeQuick]}><Text style={styles.modeCardBadgeText}>{freeMockAvailable ? 'Free' : '~28 min'}</Text></View>
        </View>
        <View style={styles.modeCardStats}>
          <View style={styles.modeStat}><Text style={styles.modeStatEmoji}>{'📝'}</Text><Text style={[styles.modeStatText, { color: theme.textColor }]}>{'25 questions'}</Text></View>
          <View style={styles.modeStat}><Text style={styles.modeStatEmoji}>{'⏱'}</Text><Text style={[styles.modeStatText, { color: theme.textColor }]}>{'28 minutes'}</Text></View>
          <View style={styles.modeStat}><Text style={styles.modeStatEmoji}>{'✅'}</Text><Text style={[styles.modeStatText, { color: theme.textColor }]}>{'Pass: 22/25'}</Text></View>
        </View>
        <View style={[styles.modeCardBtn, styles.modeCardBtnQuick]}>
          <Text style={styles.modeCardBtnText}>{freeMockAvailable ? 'Start Free Quick Mock' : 'Start Quick Mock'}</Text>
        </View>
      </TouchableOpacity>

      <View style={styles.warningBox}>
        <Text style={styles.warningText}>{'Tap the timer during the test to pause — real DVSA tests cannot be paused'}</Text>
      </View>
    </ScrollView>
  );
}

// ── RESULTS VIEW ──
function ResultsView({
  data,
  urgencyLine,
  onReview,
  onDone,
  onRetest,
}: {
  data: ResultData;
  urgencyLine: string | null;
  onReview: () => void;
  onDone: () => void;
  /** Back to the mock start screen for another attempt. */
  onRetest?: () => void;
}) {
  const theme = useTheme();
  const styles = useMockStyles();
  const trialDays = useTrialDays();
  const [showShareCard, setShowShareCard] = useState(false);
  const { correct, timeTaken, byTopic, xpEarned, newAchievements, passed, streakDays, total, passMark, pauseCount, pausedSeconds } = data;

  const topicRows = (Object.entries(byTopic) as [TopicCategory, TopicTally][])
    .filter(([, t]) => t.total > 0)
    .sort(([a], [b]) => TOPIC_LABELS[a].localeCompare(TOPIC_LABELS[b]));

  return (
  <>
    <ScrollView style={[styles.scroll, { backgroundColor: theme.backgroundColor }]} contentContainerStyle={styles.content}>
      {newAchievements.length > 0 && (
        <View style={styles.achievementBanner}>
          <Text style={styles.achievementTitle}>{'ACHIEVEMENT UNLOCKED'}</Text>
          {newAchievements.map((a) => (
            <Text key={a.id} style={styles.achievementItem}>{a.title}{'  +'}{a.xpReward}{' XP'}</Text>
          ))}
        </View>
      )}

      {uiV2 ? (
        <>
          <MockOutcomeV2 data={data} />
          {!passed && <MockFailNextSteps data={data} onRetest={onRetest} onReview={onReview} />}
        </>
      ) : (
      <View style={[styles.resultBadge, passed ? styles.resultBadgePass : styles.resultBadgeFail]}>
        <Pip size={80} mood={passed ? 'celebrate' : 'sympathetic'} />
        <Text style={[styles.verdictText, { color: theme.isDark || theme.highContrast ? (passed ? theme.colors.text.link : theme.colors.status.error) : passed ? Colors.indigo : '#EF4444' }]}>
          {passed ? 'PASS' : 'FAIL'}
        </Text>
        <Text style={styles.scoreText}>{correct}{' / '}{total}</Text>
        <Text style={styles.passMarkText}>{'Pass mark: '}{passMark}{'/'}{total}</Text>
        <Text style={styles.timeTakenText}>{'Completed in '}{formatTime(timeTaken)}</Text>
        {pauseCount !== undefined && pauseCount > 0 && (
          <Text style={styles.timeTakenText}>
            {'Paused '}{pauseCount}{' times · '}{formatTime(pausedSeconds ?? 0)}
          </Text>
        )}
        {xpEarned > 0 && (
          <View style={styles.xpBadge}>
            <Text style={styles.xpBadgeText}>{'+'}{xpEarned}{' XP earned'}</Text>
          </View>
        )}
      </View>
      )}

      {data.freeRun && (
        <View style={styles.upsellCard}>
          <Text style={styles.upsellTitle}>
            {data.passed
              ? 'That\u2019s a pass. Can you do it again?'
              : `${data.passMark - data.correct} more right and you\u2019d have passed`}
          </Text>
          <Text style={styles.upsellBody}>
            {data.passed
              ? 'One pass can be luck. Pro gives you unlimited mock tests and hazard perception, so you walk in knowing you\u2019re ready.'
              : 'Pro gives you unlimited mock tests, unlimited practice on your weak topics below, and hazard perception clips.'}
          </Text>
          {urgencyLine ? <Text style={styles.upsellUrgency}>{urgencyLine}</Text> : null}
          <TouchableOpacity
            style={styles.upsellBtn}
            onPress={() => { logFunnelEvent('paywall_prompt_tapped', { reason: 'mock_result', passed: data.passed }); router.push(paywallHref('mock', '/(tabs)/mock') as never); }}
            activeOpacity={0.85}
          >
            <Text style={styles.upsellBtnText}>{trialDays ? `Try Pro free for ${trialDays} days` : 'See Pro plans'}</Text>
          </TouchableOpacity>
        </View>
      )}

      <Text style={styles.sectionLabel}>{'TOPIC BREAKDOWN'}</Text>
      <View style={styles.topicTable}>
        {topicRows.map(([cat, tally]) => {
          const pct = Math.round((tally.correct / tally.total) * 100);
          return (
            <View key={cat} style={styles.topicRow}>
              <Text style={[styles.topicName, { fontSize: theme.fontSize(12), fontFamily: theme.fontFamily, color: theme.textColor }]} numberOfLines={1}>
                {TOPIC_LABELS[cat]}
              </Text>
              <View style={styles.topicBarTrack}>
                <View style={[styles.topicBarFill, { width: `${pct}%` as `${number}%` }, pct >= 80 ? styles.barStrong : styles.barWeak]} />
              </View>
              <Text style={styles.topicScore}>{tally.correct}{'/'}{tally.total}</Text>
            </View>
          );
        })}
      </View>

      <TouchableOpacity style={styles.secondaryBtn} onPress={onReview} activeOpacity={0.85}>
        <Text style={styles.secondaryBtnText}>{'Review Answers'}</Text>
      </TouchableOpacity>

      {passed && (
        <TouchableOpacity style={styles.secondaryBtn} onPress={() => setShowShareCard(true)} activeOpacity={0.85}>
          <Text style={styles.secondaryBtnText}>{'Share Result'}</Text>
        </TouchableOpacity>
      )}

      <TouchableOpacity style={styles.primaryBtn} onPress={onDone} activeOpacity={0.85}>
        <Text style={styles.primaryBtnText}>{'Done'}</Text>
      </TouchableOpacity>
    </ScrollView>

    {showShareCard && (
      <ShareCardModal
        visible={showShareCard}
        onClose={() => setShowShareCard(false)}
        data={{ type: 'mock', score: correct, total, passed, timeTakenSeconds: timeTaken, streakDays }}
      />
    )}
  </>
  );
}

// ── RESULT: ClearPass 2.0 pass / fail (UX-R item 9) ──

/** Score against the pass mark, with a clearly different pass and fail state. Never says "FAIL". */
function MockOutcomeV2({ data }: { data: ResultData }) {
  const { colors } = useDesignTheme();
  const copy = mockOutcomeCopy({ correct: data.correct, total: data.total, passMark: data.passMark });
  const tone = copy.passed ? colors.status.success : colors.status.warning;
  const pct = data.total > 0 ? Math.min(100, Math.round((data.correct / data.total) * 100)) : 0;
  const markPct = data.total > 0 ? Math.round((data.passMark / data.total) * 100) : 0;
  return (
    <Card
      elevation="raised"
      padding={20}
      style={{ alignItems: 'center', gap: 8, marginBottom: 16, borderColor: tone, borderWidth: 2 }}
      testID="mock-result"
    >
      <View testID={copy.passed ? 'mock-outcome-pass' : 'mock-outcome-fail'} style={{ alignItems: 'center', gap: 6, width: '100%' }}>
        <Pip size={80} mood={copy.passed ? 'celebrate' : 'teaching'} />
        <View
          style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: copy.passed ? colors.status.successBg : colors.status.warningBg, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 4 }}
        >
          <Icon name={copy.passed ? 'checkmark-circle' : 'trending-up'} size={18} color={tone} />
          <V2Text variant="bodyStrong" weight={700} style={{ color: tone }}>{copy.verdict}</V2Text>
        </View>
        <V2Text variant="display" weight={700} align="center">{`${data.correct} / ${data.total}`}</V2Text>
        <V2Text variant="body" color="secondary" align="center">{copy.scoreLine}</V2Text>
        {/* Score bar with the pass mark marked on it */}
        <View
          accessible
          accessibilityLabel={`${copy.scoreLine}. ${copy.gapLine}.`}
          style={{ width: '100%', maxWidth: 360, height: 12, borderRadius: 6, backgroundColor: colors.chart.track, marginVertical: 6 }}
        >
          <View style={{ width: `${pct}%` as `${number}%`, height: 12, borderRadius: 6, backgroundColor: tone }} />
          <View style={{ position: 'absolute', left: `${markPct}%` as `${number}%`, top: -4, width: 3, height: 20, borderRadius: 1, backgroundColor: colors.text.primary }} />
        </View>
        <V2Text variant="bodyStrong" weight={700} align="center" style={{ color: tone }}>{copy.gapLine}</V2Text>
        <V2Text variant="body" align="center">{copy.pipLine}</V2Text>
        <V2Text variant="bodySmall" color="secondary" align="center">{`Completed in ${formatTime(data.timeTaken)}`}</V2Text>
        {data.pauseCount !== undefined && data.pauseCount > 0 && (
          <V2Text variant="bodySmall" color="secondary" align="center">{`Paused ${data.pauseCount} times · ${formatTime(data.pausedSeconds ?? 0)}`}</V2Text>
        )}
        {data.xpEarned > 0 && (
          <V2Text variant="bodySmall" weight={700} color="brand" align="center">{`+${data.xpEarned} XP earned`}</V2Text>
        )}
      </View>
    </Card>
  );
}

/** After a fail: revise the weakest topics (existing topic launcher), review answers, retest. */
function MockFailNextSteps({ data, onRetest, onReview }: { data: ResultData; onRetest?: () => void; onReview: () => void }) {
  const weakest = weakestMockTopics(data.byTopic as Record<string, TopicTally>, 3);
  // A free learner has just used their one free mock: the retest is Pro, and says so before the tap.
  const retestLocked = !!data.freeRun;
  return (
    <Card padding={16} style={{ gap: 10, marginBottom: 20 }} testID="mock-fail-next-steps">
      <V2Text variant="heading" weight={700}>{'What to do next'}</V2Text>
      {weakest.length > 0 && (
        <>
          <V2Text variant="bodySmall" color="secondary">{'1. Revise your weakest topics from this mock'}</V2Text>
          {weakest.map((t) => (
            <Button
              key={t.key}
              label={`Practise ${TOPIC_LABELS[t.key as TopicCategory] ?? t.key} (${t.correct}/${t.total})`}
              variant="outline"
              icon="school-outline"
              iconPosition="left"
              fullWidth
              numberOfLines={2}
              onPress={() => router.push(withTapNonce(topicPracticeRoute(t.key), Date.now()) as never)}
              testID={`mock-revise-${t.key}`}
            />
          ))}
        </>
      )}
      <V2Text variant="bodySmall" color="secondary">{`${weakest.length > 0 ? '2' : '1'}. See why each answer was right or wrong`}</V2Text>
      <Button label="Review answers" variant="ghost" icon="list-outline" iconPosition="left" fullWidth onPress={onReview} testID="mock-review" />
      <V2Text variant="bodySmall" color="secondary">{`${weakest.length > 0 ? '3' : '2'}. Then try again`}</V2Text>
      <Button
        label={retestLocked ? 'Take another mock (Pro)' : 'Take another mock'}
        icon={retestLocked ? 'lock-closed' : 'refresh'}
        iconPosition="left"
        fullWidth
        accessibilityLabel={retestLocked ? 'Take another mock. Pro feature: your free mock is used' : 'Take another mock'}
        onPress={() => {
          if (retestLocked) router.push(paywallHref('mock', '/(tabs)/mock') as never);
          else onRetest?.();
        }}
        testID="mock-retest"
      />
    </Card>
  );
}

// ── REVIEW VIEW ──
function ReviewView({
  questions,
  userAnswers,
  flagged,
  expandedRows,
  onToggleExpand,
  onBack,
  onLeaveForTutor,
}: {
  questions: Question[];
  userAnswers: (number | null)[];
  flagged: Set<number>;
  expandedRows: Set<number>;
  onToggleExpand: (idx: number) => void;
  onBack: () => void;
  onLeaveForTutor: () => void;
}) {
  const theme = useTheme();
  const styles = useMockStyles();
  const [filter, setFilter] = useState<ReviewFilter>('all');

  const filteredIndices = questions.map((_, idx) => idx).filter((idx) => {
    if (filter === 'wrong') return userAnswers[idx] !== questions[idx].correctIndex;
    if (filter === 'flagged') return flagged.has(idx);
    return true;
  });

  return (
    <View style={[styles.flex, { backgroundColor: theme.backgroundColor }]}>
      <View style={styles.reviewHeader}>
        <TouchableOpacity onPress={onBack} activeOpacity={0.7}>
          <Text style={styles.reviewBackBtn}>{'< Back to Results'}</Text>
        </TouchableOpacity>
        <Text style={[styles.reviewHeaderTitle, { fontFamily: theme.fontFamily, color: theme.textColor }]}>{'Review Answers'}</Text>
      </View>

      <View style={styles.filterRow}>
        {(['all', 'wrong', 'flagged'] as ReviewFilter[]).map((f) => (
          <TouchableOpacity
            key={f}
            style={[styles.filterTab, filter === f && styles.filterTabActive]}
            onPress={() => setFilter(f)}
            activeOpacity={0.75}
          >
            <Text style={[styles.filterTabText, filter === f && styles.filterTabTextActive]}>
              {f === 'all' ? 'All' : f === 'wrong' ? 'Wrong' : 'Flagged'}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      <ScrollView contentContainerStyle={styles.reviewContent}>
        {filteredIndices.length === 0 && (
          <Text style={[styles.emptyText, { color: theme.subTextColor, fontFamily: theme.fontFamily }]}>
            {'Nothing to show here'}
          </Text>
        )}
        {filteredIndices.map((idx) => {
          const q = questions[idx];
          const userAnswer = userAnswers[idx];
          const isCorrect = userAnswer === q.correctIndex;
          const isFlg = flagged.has(idx);
          const isExpanded = expandedRows.has(idx);

          return (
            <View key={idx} style={styles.reviewRow}>
              <TouchableOpacity style={styles.reviewRowHeader} onPress={() => onToggleExpand(idx)} activeOpacity={0.75}>
                <Text style={styles.reviewQNum}>{'Q'}{idx + 1}</Text>
                <Text
                  style={[styles.reviewPreview, { fontSize: theme.fontSize(13), fontFamily: theme.fontFamily, color: theme.textColor }]}
                  numberOfLines={1}
                >
                  {q.questionText.length > 40 ? q.questionText.slice(0, 40) + '...' : q.questionText}
                </Text>
                <View style={styles.reviewIcons}>
                  {isFlg && <Icon name="flag" size={16} color={StyleSheet.flatten(styles.reviewFlagIcon).color as string} accessibilityLabel="Flagged" />}
                  <Icon
                    name={isCorrect ? 'checkmark-circle' : 'close-circle'}
                    size={18}
                    color={StyleSheet.flatten(isCorrect ? styles.correctIcon : styles.wrongIcon).color as string}
                    accessibilityLabel={isCorrect ? 'Correct' : 'Incorrect'}
                  />
                </View>
              </TouchableOpacity>

              {/* ClearPass 2.0: per incorrect question, open the existing tutor with it prefilled. */}
              {uiV2 && !isCorrect && (
                <AskPipAboutThis
                  question={q}
                  selectedIndex={userAnswer}
                  from="/(tabs)/mock"
                  onBeforeNavigate={onLeaveForTutor}
                  testID={`ask-pip-about-${q.id}`}
                />
              )}

              {isExpanded && (
                <View style={styles.reviewExpanded}>
                  <Text style={[styles.reviewFullQ, { fontSize: theme.fontSize(14), fontFamily: theme.fontFamily, letterSpacing: theme.letterSpacing, lineHeight: theme.lineHeight(21), color: theme.textColor }]}>
                    {q.questionText}
                  </Text>
                  <View style={styles.reviewOptions}>
                    {q.options.map((opt, optIdx) => {
                      const isUserPick = optIdx === userAnswer;
                      const isCorrectOpt = optIdx === q.correctIndex;
                      return (
                        <View
                          key={optIdx}
                          style={[
                            styles.reviewOpt,
                            isCorrectOpt && styles.reviewOptCorrect,
                            isUserPick && !isCorrect && styles.reviewOptWrong,
                          ]}
                        >
                          <Text style={styles.reviewOptLabel}>{LABELS[optIdx]}</Text>
                          <Text style={[
                            styles.reviewOptText,
                            isCorrectOpt && styles.reviewOptTextCorrect,
                            isUserPick && !isCorrect && styles.reviewOptTextWrong,
                            { fontSize: theme.fontSize(13), fontFamily: theme.fontFamily },
                          ]}>
                            {opt}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                  <View style={styles.explanationBox}>
                    <Text style={[styles.explanationText, { fontSize: theme.fontSize(13), fontFamily: theme.fontFamily, letterSpacing: theme.letterSpacing, lineHeight: theme.lineHeight(19) }]}>
                      {q.explanation}
                    </Text>
                  </View>
                  {/* ui_v2 shows "Ask Pip about this" above for incorrect rows instead. */}
                  {!(uiV2 && !isCorrect) && (
                  <TouchableOpacity
                    style={styles.tutorBtn}
                    onPress={() => {
                      onLeaveForTutor();
                      router.push({
                        pathname: '/(tabs)/tutor',
                        params: {
                          questionText: q.questionText,
                          userAnswerText: userAnswer !== null ? q.options[userAnswer] : 'No answer selected',
                          correctAnswerText: q.options[q.correctIndex],
                          explanation: q.explanation,
                          from: '/(tabs)/mock',
                        },
                      });
                    }}
                    activeOpacity={0.85}
                  >
                    <Text style={styles.tutorBtnText}>{'Ask Pip 🦔'}</Text>
                  </TouchableOpacity>
                  )}
                </View>
              )}
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}

// ── STYLES ──
/**
 * UX-R items 3 and 6: the stylesheet is built from the theme. Light mode keeps
 * the existing colours except the pairs that failed WCAG AA; Dark Mode and
 * High Contrast take ClearPass 2.0 tokens (the old white cards left Dark
 * Mode's white review text invisible).
 */
function mockPalette(theme: ReturnType<typeof useTheme>) {
  return { C: theme.colors, card: theme.cardColor, plain: !theme.isDark && !theme.highContrast };
}
type MockPalette = ReturnType<typeof mockPalette>;

function useMockStyles() {
  const theme = useTheme();
  return useMemo(() => makeStyles(mockPalette(theme)), [theme]);
}

function makeStyles(m: MockPalette) {
  return StyleSheet.create({
  upsellCard: { backgroundColor: (m.plain ? '#EEF2FF' : m.C.bg.brandSubtle), borderRadius: 16, padding: 20, marginBottom: 20, gap: 10, borderWidth: 1, borderColor: (m.plain ? Colors.indigo : m.C.brand.primary) },
  upsellTitle: { fontSize: 18, fontWeight: '800', color: (m.plain ? '#111827' : m.C.text.primary) },
  upsellBody: { fontSize: 14, color: (m.plain ? '#374151' : m.C.text.primary), lineHeight: 20 },
  upsellUrgency: { fontSize: 14, color: (m.plain ? Colors.indigo : m.C.text.link), fontWeight: '700', lineHeight: 20 },
  upsellBtn: { backgroundColor: (m.plain ? Colors.indigo : m.C.brand.primary), borderRadius: 12, paddingVertical: 14, alignItems: 'center', marginTop: 4 },
  upsellBtnText: { color: (m.plain ? '#FFFFFF' : m.C.text.onPrimary), fontSize: 16, fontWeight: '700' },
  flex: { flex: 1 },
  scroll: { flex: 1 },
  content: { padding: 16, paddingBottom: 48, gap: 12 },
  lockedWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },

  // Test top bar
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: (m.plain ? '#FFFFFF' : m.card),
    borderBottomWidth: 0.5,
    borderBottomColor: (m.plain ? '#E5E7EB' : m.C.border.default),
  },
  // Fixed-width left/right zones (equal width) so the timer in between is
  // always exactly centred, regardless of qCounter's text length — the
  // previous two-flex:1-sides approach depended on both sides' natural
  // content staying roughly balanced, which a longer/larger-scaled
  // qCounter string could throw off.
  leftZone: { width: 96, flexDirection: 'row', alignItems: 'center', gap: 6 },
  // Slightly larger + a visible border over the previous plain light-grey
  // fill: on a real device the old fill (#F3F4F6 circle, #6B7280 glyph) was
  // reported as not visible — low contrast against the white bar, not an
  // actual layout collapse (verified in an isolated harness: the button
  // was always present at its intended size, just hard to see).
  exitBtn: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: (m.plain ? '#F3F4F6' : m.C.bg.subtle), borderWidth: 1, borderColor: (m.plain ? '#D1D5DB' : m.C.border.strong) },
  exitBtnText: { fontSize: 13, fontWeight: '800', color: (m.plain ? '#374151' : m.C.text.primary) },
  qCounter: { fontSize: 14, fontWeight: '600' },
  timerGroup: { flex: 1, alignItems: 'center' },
  timerText: { fontSize: 22, fontWeight: '800', color: (m.plain ? '#111827' : m.C.text.primary), fontVariant: ['tabular-nums'], textAlign: 'center' },
  pauseHint: { fontSize: 9, color: (m.plain ? '#6B7280' : m.C.text.secondary), marginTop: 1, textAlign: 'center' },
  timerWarn: { color: m.C.status.error },
  rightZone: { width: 96, alignItems: 'flex-end' },
  // Visual tap area is icon-sized (32x32); hitSlop below brings the actual
  // hit target to ~56pt without widening the visible button.
  flagBtn: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  flagIcon: { fontSize: 18, fontWeight: '800', color: (m.plain ? '#6B7280' : m.C.text.secondary) },
  flagIconActive: { color: (m.plain ? '#B45309' : m.C.status.warning) },

  // Pause overlay
  pauseOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(15,23,42,0.92)',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 100,
  },
  pauseCard: {
    backgroundColor: (m.plain ? '#FFFFFF' : m.card),
    borderRadius: 24,
    padding: 28,
    width: '82%',
    alignItems: 'center',
    gap: 12,
  },
  pauseTitle: { fontSize: 22, fontWeight: '900', color: (m.plain ? '#111827' : m.C.text.primary) },
  pauseNote: { fontSize: 12, color: (m.plain ? '#6B7280' : m.C.text.secondary), textAlign: 'center', lineHeight: 18 },
  resumeBtn: { backgroundColor: (m.plain ? Colors.indigo : m.C.brand.primary), borderRadius: 14, paddingVertical: 15, width: '100%', alignItems: 'center', marginTop: 4 },
  resumeBtnText: { color: (m.plain ? '#FFFFFF' : m.C.text.onPrimary), fontSize: 16, fontWeight: '700' },
  abandonBtn: { borderRadius: 14, paddingVertical: 12, width: '100%', alignItems: 'center', borderWidth: 1, borderColor: (m.plain ? '#E5E7EB' : m.C.border.default) },
  abandonBtnText: { color: (m.plain ? '#6B7280' : m.C.text.secondary), fontSize: 14, fontWeight: '600' },

  // Question card
  questionCard: {
    backgroundColor: (m.plain ? '#FFFFFF' : m.card),
    borderRadius: 16,
    padding: 20,
    borderWidth: 0.5,
    borderColor: (m.plain ? '#E5E7EB' : m.C.border.default),
    borderLeftWidth: 3,
    borderLeftColor: (m.plain ? Colors.indigo : m.C.brand.primary),
    gap: 10,
  },
  flaggedPill: {
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(245,158,11,0.12)',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderWidth: 1,
    borderColor: '#F59E0B',
  },
  flaggedPillText: { fontSize: 10, fontWeight: '800', color: (m.plain ? '#B45309' : m.C.status.warning), letterSpacing: 1 },
  questionImage: { width: '100%', height: 160, borderRadius: 8, marginBottom: 12 },
  questionText: { fontSize: 17, fontWeight: '600', lineHeight: 26 },

  // Nav row
  navRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  navBtn: { backgroundColor: (m.plain ? '#FFFFFF' : m.card), borderRadius: 10, paddingHorizontal: 16, paddingVertical: 10, borderWidth: 1, borderColor: (m.plain ? '#E5E7EB' : m.C.border.default) },
  navBtnDisabled: { borderColor: (m.plain ? '#F3F4F6' : m.C.border.default), backgroundColor: (m.plain ? '#F3F4F6' : m.C.bg.subtle) },
  navBtnText: { fontSize: 14, fontWeight: '700', color: (m.plain ? Colors.indigo : m.C.text.link) },
  navBtnTextDisabled: { color: (m.plain ? '#6B7280' : m.C.text.secondary) },
  overviewBtn: { alignItems: 'center', paddingVertical: 4 },
  overviewCount: { fontSize: 15, fontWeight: '700', color: (m.plain ? '#111827' : m.C.text.primary) },
  overviewHint: { fontSize: 10, color: (m.plain ? '#6B7280' : m.C.text.secondary), marginTop: 1 },

  // Submit
  submitBtn: { backgroundColor: (m.plain ? Colors.indigo : m.C.brand.primary), borderRadius: 14, paddingVertical: 16, alignItems: 'center', marginTop: 4 },
  submitBtnText: { color: (m.plain ? '#FFFFFF' : m.C.text.onPrimary), fontSize: 17, fontWeight: '700' },

  // Grid modal
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  modalBox: { backgroundColor: (m.plain ? '#FFFFFF' : m.card), borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20, maxHeight: '75%' },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 },
  modalTitle: { fontSize: 17, fontWeight: '800', color: (m.plain ? '#111827' : m.C.text.primary) },
  modalClose: { fontSize: 15, fontWeight: '600', color: (m.plain ? Colors.indigo : m.C.text.link) },
  legendRow: { flexDirection: 'row', gap: 16, marginBottom: 16 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  legendDot: { width: 12, height: 12, borderRadius: 3 },
  legendLabel: { fontSize: 11, color: (m.plain ? '#6B7280' : m.C.text.secondary) },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  gridCell: { width: 36, height: 36, borderRadius: 8, borderWidth: 1, borderColor: (m.plain ? '#E5E7EB' : m.C.border.default), backgroundColor: (m.plain ? '#FFFFFF' : m.card), alignItems: 'center', justifyContent: 'center' },
  gridCellAnswered: { backgroundColor: (m.plain ? '#D1D5DB' : m.C.border.default), borderColor: (m.plain ? '#D1D5DB' : m.C.border.strong) },
  gridCellFlagged: { backgroundColor: '#F59E0B', borderColor: '#F59E0B' },
  gridCellCurrent: { backgroundColor: (m.plain ? Colors.indigo : m.C.brand.primary), borderColor: (m.plain ? Colors.indigo : m.C.brand.primary) },
  gridCellText: { fontSize: 11, fontWeight: '700', color: (m.plain ? '#6B7280' : m.C.text.secondary) },
  gridCellTextBright: { color: (m.plain ? '#FFFFFF' : m.C.text.onPrimary) },

  // Start view
  screenTitle: { fontSize: 28, fontWeight: '900' },
  screenSub: { fontSize: 14, marginTop: -4 },
  infoGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  infoCard: { flex: 1, minWidth: '45%', backgroundColor: (m.plain ? '#FFFFFF' : m.card), borderRadius: 14, padding: 16, alignItems: 'center', gap: 8, borderWidth: 0.5, borderColor: (m.plain ? '#E5E7EB' : m.C.border.default) },
  infoEmoji: { fontSize: 28 },
  infoCardText: { fontSize: 13, fontWeight: '600', textAlign: 'center' },
  // Mode selection cards
  modeCard: { borderRadius: 16, padding: 20, borderWidth: 2, borderColor: (m.plain ? Colors.indigo : m.C.brand.primary), gap: 14 },
  modeCardQuick: { borderColor: Colors.orange },
  modeCardHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  modeCardTitle: { fontSize: 19, fontWeight: '700', color: (m.plain ? Colors.textPrimary : m.C.text.primary) },
  modeCardBadge: { backgroundColor: (m.plain ? Colors.indigoBg : m.C.bg.brandSubtle), borderRadius: 20, paddingHorizontal: 10, paddingVertical: 3 },
  modeCardBadgeQuick: { backgroundColor: (m.plain ? Colors.orangeBg : m.C.status.warningBg) },
  modeCardBadgeText: { fontSize: 12, fontWeight: '600', color: (m.plain ? Colors.indigo : m.C.text.link) },
  modeCardStats: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  modeStat: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  modeStatEmoji: { fontSize: 16 },
  modeStatText: { fontSize: 13, fontWeight: '500' },
  modeCardBtn: { backgroundColor: (m.plain ? Colors.indigo : m.C.brand.primary), borderRadius: 12, paddingVertical: 13, alignItems: 'center' },
  modeCardBtnQuick: { backgroundColor: (m.plain ? '#C2410C' : m.C.status.warning) },
  modeCardBtnText: { color: (m.plain ? '#FFFFFF' : m.C.text.onPrimary), fontSize: 16, fontWeight: '700' },
  primaryBtn: { backgroundColor: (m.plain ? Colors.indigo : m.C.brand.primary), borderRadius: 14, paddingVertical: 16, alignItems: 'center' },
  primaryBtnText: { color: (m.plain ? '#FFFFFF' : m.C.text.onPrimary), fontSize: 17, fontWeight: '700' },
  warningBox: { backgroundColor: (m.plain ? '#FFFBEB' : m.C.status.warningBg), borderRadius: 10, padding: 14, borderWidth: 1, borderColor: '#F59E0B' },
  warningText: { fontSize: 13, color: m.C.status.warning, textAlign: 'center', fontWeight: '500' },

  // Results view
  achievementBanner: { backgroundColor: (m.plain ? Colors.indigoBg : m.C.bg.brandSubtle), borderRadius: 14, padding: 14, borderWidth: 1, borderColor: (m.plain ? Colors.indigo : m.C.brand.primary), borderLeftWidth: 4, borderLeftColor: (m.plain ? Colors.indigo : m.C.brand.primary) },
  achievementTitle: { fontSize: 11, fontWeight: '800', color: (m.plain ? Colors.indigo : m.C.text.link), letterSpacing: 1, marginBottom: 6 },
  achievementItem: { fontSize: 14, fontWeight: '700', color: (m.plain ? '#111827' : m.C.text.primary), marginBottom: 2 },
  resultBadge: { borderRadius: 20, borderWidth: 1.5, paddingVertical: 32, alignItems: 'center', gap: 6, backgroundColor: (m.plain ? '#FFFFFF' : m.card) },
  resultBadgePass: { borderColor: (m.plain ? Colors.emerald : m.C.status.success) },
  resultBadgeFail: { borderColor: (m.plain ? '#EF4444' : m.C.status.error) },
  verdictText: { fontSize: 40, fontWeight: '900', letterSpacing: 6 },
  scoreText: { fontSize: 52, fontWeight: '800', color: (m.plain ? '#111827' : m.C.text.primary), lineHeight: 60 },
  passMarkText: { fontSize: 13, color: (m.plain ? '#6B7280' : m.C.text.secondary) },
  timeTakenText: { fontSize: 13, color: (m.plain ? '#6B7280' : m.C.text.secondary) },
  xpBadge: { backgroundColor: (m.plain ? Colors.indigoBg : m.C.bg.brandSubtle), borderRadius: 20, paddingHorizontal: 16, paddingVertical: 6, borderWidth: 1, borderColor: (m.plain ? Colors.indigo : m.C.brand.primary), marginTop: 4 },
  xpBadgeText: { fontSize: 15, fontWeight: '700', color: (m.plain ? Colors.indigo : m.C.text.link) },
  sectionLabel: { fontSize: 11, fontWeight: '800', color: (m.plain ? '#6B7280' : m.C.text.secondary), letterSpacing: 1, textTransform: 'uppercase' },
  topicTable: { gap: 6 },
  topicRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: (m.plain ? '#FFFFFF' : m.card), borderRadius: 10, padding: 10, gap: 8, borderWidth: 0.5, borderColor: (m.plain ? '#E5E7EB' : m.C.border.default) },
  topicName: { width: 110, fontSize: 12, fontWeight: '600' },
  topicBarTrack: { flex: 1, height: 8, backgroundColor: (m.plain ? '#F3F4F6' : m.C.bg.subtle), borderRadius: 4, overflow: 'hidden' },
  topicBarFill: { height: 8, borderRadius: 4 },
  barStrong: { backgroundColor: (m.plain ? Colors.emerald : m.C.status.success) },
  barWeak: { backgroundColor: '#F59E0B' },
  topicScore: { width: 32, fontSize: 12, fontWeight: '700', color: (m.plain ? '#6B7280' : m.C.text.secondary), textAlign: 'right' },
  secondaryBtn: { backgroundColor: (m.plain ? '#FFFFFF' : m.card), borderRadius: 14, paddingVertical: 16, alignItems: 'center', borderWidth: 1, borderColor: (m.plain ? Colors.indigo : m.C.brand.primary) },
  secondaryBtnText: { color: (m.plain ? Colors.indigo : m.C.text.link), fontSize: 16, fontWeight: '700' },

  // Review view
  reviewHeader: { paddingHorizontal: 16, paddingVertical: 12, backgroundColor: (m.plain ? '#FFFFFF' : m.card), borderBottomWidth: 0.5, borderBottomColor: (m.plain ? '#E5E7EB' : m.C.border.default), gap: 4 },
  reviewBackBtn: { fontSize: 14, fontWeight: '600', color: (m.plain ? Colors.indigo : m.C.text.link) },
  reviewHeaderTitle: { fontSize: 20, fontWeight: '800' },
  filterRow: { flexDirection: 'row', padding: 12, gap: 8, backgroundColor: (m.plain ? '#F7F8FA' : m.C.bg.subtle), borderBottomWidth: 0.5, borderBottomColor: (m.plain ? '#E5E7EB' : m.C.border.default) },
  filterTab: { flex: 1, paddingVertical: 8, borderRadius: 10, alignItems: 'center', backgroundColor: (m.plain ? '#FFFFFF' : m.card), borderWidth: 1, borderColor: (m.plain ? '#E5E7EB' : m.C.border.default) },
  filterTabActive: { backgroundColor: (m.plain ? Colors.indigo : m.C.brand.primary), borderColor: (m.plain ? Colors.indigo : m.C.brand.primary) },
  filterTabText: { fontSize: 13, fontWeight: '600', color: (m.plain ? '#6B7280' : m.C.text.secondary) },
  filterTabTextActive: { color: (m.plain ? '#FFFFFF' : m.C.text.onPrimary) },
  reviewContent: { padding: 12, paddingBottom: 48, gap: 8 },
  emptyText: { textAlign: 'center', marginTop: 40, fontSize: 15 },
  reviewRow: { backgroundColor: (m.plain ? '#FFFFFF' : m.card), borderRadius: 14, overflow: 'hidden', borderWidth: 0.5, borderColor: (m.plain ? '#E5E7EB' : m.C.border.default) },
  reviewRowHeader: { flexDirection: 'row', alignItems: 'center', padding: 14, gap: 10 },
  reviewQNum: { fontSize: 12, fontWeight: '800', color: (m.plain ? Colors.indigo : m.C.text.link), width: 32 },
  reviewPreview: { flex: 1, fontSize: 13 },
  reviewIcons: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  reviewFlagIcon: { fontSize: 14, fontWeight: '700', color: (m.plain ? '#B45309' : m.C.status.warning) },
  correctIcon: { fontSize: 14, fontWeight: '900', color: m.C.status.success },
  wrongIcon: { fontSize: 14, fontWeight: '900', color: m.C.status.error },
  reviewExpanded: { paddingHorizontal: 14, paddingBottom: 14, gap: 12, borderTopWidth: 0.5, borderTopColor: (m.plain ? '#E5E7EB' : m.C.border.default) },
  reviewFullQ: { fontSize: 14, lineHeight: 21, paddingTop: 12 },
  reviewOptions: { gap: 6 },
  reviewOpt: { flexDirection: 'row', alignItems: 'flex-start', borderRadius: 10, padding: 10, gap: 10, backgroundColor: (m.plain ? '#F7F8FA' : m.C.bg.subtle), borderWidth: 1, borderColor: (m.plain ? '#E5E7EB' : m.C.border.default) },
  reviewOptCorrect: { backgroundColor: (m.plain ? '#F0FDFA' : m.C.status.successBg), borderColor: (m.plain ? Colors.emerald : m.C.status.success) },
  reviewOptWrong:   { backgroundColor: (m.plain ? '#FEF2F2' : m.C.status.errorBg), borderColor: (m.plain ? '#EF4444' : m.C.status.error) },
  reviewOptLabel: { fontSize: 12, fontWeight: '800', color: (m.plain ? '#6B7280' : m.C.text.secondary), width: 18 },
  reviewOptText: { flex: 1, fontSize: 13, color: (m.plain ? '#374151' : m.C.text.primary) },
  reviewOptTextCorrect: { color: m.C.status.success, fontWeight: '600' },
  reviewOptTextWrong:   { color: m.C.status.error, fontWeight: '600' },
  explanationBox: { backgroundColor: (m.plain ? '#F3F4F6' : m.C.bg.subtle), borderRadius: 10, padding: 12, borderLeftWidth: 3, borderLeftColor: (m.plain ? Colors.indigo : m.C.brand.primary) },
  explanationText: { fontSize: 13, color: (m.plain ? '#374151' : m.C.text.primary), lineHeight: 19 },

  tutorBtn: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: (m.plain ? Colors.indigo : m.C.brand.primary),
    backgroundColor: (m.plain ? '#FFFFFF' : m.card),
    paddingVertical: 12,
    alignItems: 'center',
  },
  tutorBtnText: { color: (m.plain ? Colors.indigo : m.C.text.link), fontSize: 14, fontWeight: '700' },

});
}

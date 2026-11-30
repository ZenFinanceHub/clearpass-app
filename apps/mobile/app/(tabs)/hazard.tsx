import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  BackHandler,
  Linking,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { paywallHref } from '@/src/paywallNav';
import { useNavigation, useRoute, usePreventRemove } from '@react-navigation/native';
import * as ScreenOrientation from 'expo-screen-orientation';
import { hazardExitGuard } from '@/src/hazardExitGuard';
import { APP_STORE_URL, PLAY_STORE_URL } from '@/lib/links';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DVSA_HAZARD_PASS_RATIO, HazardClip, HazardClipResult, HazardSessionResult, HazardWindow, UserProgress, calculateHazardTotal, scoreClip } from '@clearpass/core';
import { hazardClips } from '@clearpass/content';
import { loadUserProgress, saveUserProgress } from '@/src/storage';
import { getHazardVideoList, getVideoUrl, buildHazardClip, type HazardClipMeta } from '@/src/hazardVideos';
import { isPremium } from '@/src/subscription';
import { useTheme } from '@/src/theme';
import { Colors } from '@/src/constants/theme';
import { Icon } from '@/src/ui/Icon';
import { claimCelebrations, type Celebration } from '@/src/celebrations';
import { hasStreakMilestone, maybeRequestReview, ReviewTrigger } from '@/src/reviewPrompt';
import { CelebrationModal } from '@/src/components/CelebrationModal';
import { ShareCardModal } from '@/src/components/ShareableCard';
import { OfflineBanner } from '@/src/components/OfflineBanner';
import { Pip } from '@/src/components/Pip';
import { HazardTimeline } from '@/src/components/HazardTimeline';
import { PaywallPrompt } from '@/src/components/PaywallPrompt';
import { usePipVisibility } from '@/src/PipVisibilityContext';
import { useFeatureUsed } from '@/src/useFeatureUsed';

type Phase = 'info' | 'pre-clip' | 'player' | 'clip-result' | 'solution' | 'results';

// The real DVSA theory test's hazard perception format — a fixed, external
// fact about the actual exam, not derived from supabaseClips/hazardClips.
// This app's own practice clip library is a live count of whatever's active
// in the hazard_clips table (currently far more than 14, and not shaped like
// the real test), so deriving "how the real exam works" copy from it would
// produce numbers that don't match the exam at all. These describe the exam,
// not this screen's own clip count.
const DVSA_HAZARD_CLIP_COUNT = 14;
const DVSA_HAZARD_MAX_SCORE = 75;
const DVSA_HAZARD_PASS_SCORE = 44;

/** Fisher-Yates shuffle, then swap the first slot away from `excludeId` if it landed there. */
function shuffleClipsAvoidingRepeat<T extends { id: string }>(clips: T[], excludeId: string | null): T[] {
  if (clips.length <= 1) return clips;
  const shuffled = [...clips];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  if (excludeId && shuffled[0]?.id === excludeId) {
    [shuffled[0], shuffled[1]] = [shuffled[1], shuffled[0]];
  }
  return shuffled;
}

function makeVideoHtml(url: string): string {
  return `<!DOCTYPE html>
<html>
<head>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
* { margin: 0; padding: 0; box-sizing: border-box; }
html, body { background: #000; width: 100%; height: 100%; overflow: hidden; }
video { width: 100%; height: 100%; object-fit: contain; display: block; }
</style>
</head>
<body>
<video id="v" src="${url}" autoplay playsinline muted></video>
<script>
var v = document.getElementById('v');
// Sample real playback position on a fixed 50ms cadence instead of relying on
// the DOM 'timeupdate' event, whose firing rate the browser controls (not
// bounded below ~250ms in practice) — bounds worst-case staleness of the
// currentTime the RN side scores against to ~50ms, down from up to ~1s.
var tick = setInterval(function() {
  window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'timeupdate', currentTime: v.currentTime }));
}, 50);
v.addEventListener('ended', function() {
  clearInterval(tick);
  window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'ended' }));
});
v.play().catch(function() {});
</script>
</body>
</html>`;
}

interface WebVideoPlayerProps {
  youtubeId: string;
  durationSec: number;
  onEnded: () => void;
  onTimeUpdate: (t: number) => void;
}

function WebVideoPlayer({ youtubeId, durationSec, onEnded, onTimeUpdate }: WebVideoPlayerProps) {
  useEffect(() => {
    let elapsed = 0;
    const tick = setInterval(() => {
      elapsed += 1;
      onTimeUpdate(elapsed);
    }, 1000);
    return () => clearInterval(tick);
  }, [onTimeUpdate]);

  useEffect(() => {
    const timer = setTimeout(onEnded, durationSec * 1000);
    return () => clearTimeout(timer);
  }, [durationSec, onEnded]);

  const src = `https://www.youtube.com/embed/${youtubeId}?autoplay=1&mute=1&controls=0&modestbranding=1&playsinline=1`;

  return React.createElement('iframe' as any, {
    src,
    title: 'Hazard clip',
    allow: 'autoplay',
    frameBorder: '0',
    style: {
      position: 'absolute',
      top: 0,
      left: 0,
      width: '100%',
      height: '100%',
      border: 'none',
      pointerEvents: 'none',
    } as any,
  });
}

/**
 * Wraps any WebView/video element actually rendering hazard footage — the
 * scored clip AND the solution/reveal clip both use this. Hides the global
 * Pip FAB and follows the device's own sensor for orientation (portrait
 * shows the video letterboxed, landscape fills the screen — rather than
 * forcing landscape) for exactly as long as this is mounted, tied to real
 * video playback rather than a hand-maintained list of phase names. A
 * future phase that plays video is covered automatically just by wrapping
 * its video element in this, instead of needing a separate gate kept in
 * sync.
 *
 * The orientation lock is a runtime override of app.json's app-wide
 * "portrait" setting — expo-screen-orientation is designed for exactly
 * this, no change to that setting is needed. If lockAsync fails (seen
 * intermittently on Android independent of this app), we deliberately
 * swallow the error: the fallback is just today's existing letterboxed
 * portrait playback, not a crash.
 *
 * ALL (not the previous LANDSCAPE-only lock — this expo-screen-orientation
 * version's OrientationLock enum has no ALL_BUT_UPSIDE_DOWN value, checked
 * against node_modules before using it) is safe against remounting/
 * restarting the video mid-rotation: this app's generated AndroidManifest
 * declares android:configChanges="...|orientation|screenSize|screenLayout|..."
 * on MainActivity (verified via a local `expo prebuild`, not committed),
 * which means Android handles a rotation via onConfigurationChanged() in
 * place — it does not destroy/recreate the Activity, so the WebView, the
 * timer, and every recorded tap all survive a mid-clip rotation untouched.
 */
function VideoSurface({ children }: { children: React.ReactNode }) {
  const { setHidden } = usePipVisibility();
  useEffect(() => {
    setHidden(true);
    void ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.ALL).catch(() => {});
    return () => {
      setHidden(false);
      void ScreenOrientation.unlockAsync().catch(() => {});
    };
  }, [setHidden]);
  return <>{children}</>;
}

/**
 * Shared detail view for a single clip's result — used both by the live
 * clip-result phase right after a clip ends, and by the end-of-session
 * "revisit" modal, so both render identically (including the timeline and
 * the unscorable-clip state) from a single source rather than two UIs that
 * could drift apart.
 */
function ClipResultDetail({ clip, result }: { clip: HazardClip; result: HazardClipResult }) {
  const theme = useTheme();

  if (!result.scorable) {
    return (
      <View style={styles.resultCard}>
        <Text style={styles.resultScoreLabel}>{"This clip couldn't be scored"}</Text>
        <Text style={[styles.bodyText, { color: theme.subTextColor, textAlign: 'center' }]}>
          {"This clip is missing scoring data, so it won't count toward your total. Your other clips aren't affected."}
        </Text>
      </View>
    );
  }

  // No standalone tap-count line here: the timeline below already shows
  // every recorded tap per hazard (including too-early/too-late ones), and
  // a single clip-level count had no correct definition to give it — it
  // previously showed HazardClipResult.countedTaps, which deliberately
  // excludes out-of-window taps, so it could (and did) contradict the
  // timeline's "you tapped too early ×2" on the exact same screen.
  return (
    <View style={styles.resultCard}>
      <Text style={styles.resultScore}>
        {result.score}
        {' / '}
        {result.maxScore}
      </Text>
      <Text style={styles.resultScoreLabel}>{'Score for this clip'}</Text>
      {clip.hazards.map((hazard, i) => {
        const hazardResult = result.hazards[i];
        return (
          <View key={i} style={styles.hazardBlock}>
            <View style={styles.hazardRow}>
              <Text style={styles.hazardLabel}>
                {hazardResult.zeroed
                  ? 'Hazard ' + String(i + 1) + ': zeroed (too many taps this clip)'
                  : hazardResult.points > 0
                    ? 'Hazard ' + String(i + 1) + ': ' + String(hazardResult.points) + ' pts'
                    : 'Hazard ' + String(i + 1) + ': missed'}
              </Text>
            </View>
            <HazardTimeline hazard={hazard} clicks={result.clicks} result={hazardResult} />
          </View>
        );
      })}
    </View>
  );
}

export default function HazardScreen() {
  useFeatureUsed('hazard');
  const [phase, setPhase] = useState<Phase>('info');
  const [clipIndex, setClipIndex] = useState(0);
  const [clicks, setClicks] = useState<number[]>([]);
  const [currentTime, setCurrentTime] = useState(0);
  const [clipResults, setClipResults] = useState<HazardClipResult[]>([]);
  const flashAnim = useRef(new Animated.Value(0)).current;
  const pendingHomeRef = useRef(false);
  const lastTapAtRef = useRef<number>(0);
  const lastExitedClipIdRef = useRef<string | null>(null);
  // Mirrors `phase` for the focus-effect below to read without being in its
  // useCallback deps — see that effect's comment for why (mirrors mock.tsx).
  const phaseRef = useRef<Phase>('info');
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  // Drives STYLE-only changes to the player/solution chrome around the video
  // (flexDirection, which side panel shows) — never used to conditionally
  // mount/unmount or reparent the WebView itself, so it can't cause the
  // remount-on-rotation risk that useWindowDimensions normally carries.
  const { width: winWidth, height: winHeight } = useWindowDimensions();
  const isLandscape = winWidth > winHeight;

  const reviewTriggerRef = useRef<ReviewTrigger | null>(null);
  const [activeCelebration, setActiveCelebration] = useState<Celebration | null>(null);
  const [showShareCard, setShowShareCard] = useState(false);
  // Index into clipResults/activeClips of the clip currently open in the
  // end-of-session "revisit" modal; null when closed.
  const [reviewClipIndex, setReviewClipIndex] = useState<number | null>(null);

  // Supabase clip loading
  const [clipsLoading, setClipsLoading] = useState(true);
  const [supabaseClips, setSupabaseClips] = useState<HazardClipMeta[]>([]);
  const [activeClips, setActiveClips] = useState(hazardClips);
  const [solutionVideoUrl, setSolutionVideoUrl] = useState<string | null>(null);
  const [singleClipMode, setSingleClipMode] = useState(false);
  const [userProgress, setUserProgress] = useState<UserProgress | null>(null);
  const [showPaywall, setShowPaywall] = useState(false);
  const [warningAcked, setWarningAcked] = useState(false);
  // null = no manual toggle yet, so visibility defaults to "expanded for a
  // first-time visitor, collapsed once they've attempted something" — see
  // showExplainer below. Once the user taps it, that explicit choice wins
  // regardless of attempt count, for the rest of this screen's lifetime.
  const [explainerManuallyExpanded, setExplainerManuallyExpanded] = useState<boolean | null>(null);

  // ── Exit confirmation (player + solution phases — both landscape-locked,
  // actively-playing video) ──
  const navigation = useNavigation();
  const route = useRoute();
  const [exitModalVisible, setExitModalVisible] = useState(false);
  const pendingExitRef = useRef<(() => void) | null>(null);
  const inVideoPlayback = phase === 'player' || phase === 'solution';

  // Also resets a stale clip-result/results screen on refocus: hazardExitGuard
  // (see app/(tabs)/_layout.tsx's tabPress listener) only guards
  // inVideoPlayback (phase 'player'/'solution'), so leaving via the tab bar
  // while on 'clip-result' or 'results' isn't intercepted at all — this
  // screen stays mounted with its old phase/clipResults and resurfaces the
  // finished session on return, mirroring mock.tsx's equivalent fix. Reads
  // phaseRef, not `phase` directly, and keeps this callback's deps empty:
  // useFocusEffect re-invokes its callback the moment the callback's
  // identity changes AND the screen is already focused, so putting `phase`
  // in the deps here would fire the reset the instant a clip ends or a
  // session finishes while this tab is still focused, wiping the very
  // screen that just appeared. A stable callback only runs on genuine focus
  // transitions (mount-while-focused, and later refocus events), by which
  // point phaseRef.current safely reflects the latest phase. Never fires for
  // 'player'/'solution' — those aren't among the checked values, and there's
  // no tab-switch path back into this screen mid-playback anyway (the guard
  // above blocks that).
  useFocusEffect(
    useCallback(() => {
      void loadUserProgress().then(p => setUserProgress(p));
      void getHazardVideoList().then(clips => {
        setSupabaseClips(clips);
        setClipsLoading(false);
      });
      if (phaseRef.current === 'clip-result' || phaseRef.current === 'results') {
        resetToStartScreen();
      }
    }, []),
  );

  function getClipStats(clipId: string): { best: number; max: number; attempts: number } | null {
    const entries = (userProgress?.hazardPerceptionHistory ?? []).filter(h => h.clipId === clipId);
    if (entries.length === 0) return null;
    const best = Math.max(...entries.map(e => e.score));
    const maxScore = entries.find(e => e.score === best)!.maxScore;
    return { best, max: maxScore, attempts: entries.length };
  }

  const clip = activeClips[clipIndex] ?? hazardClips[0];

  // Once every hazard's scoring window has closed, the rest of the clip (including any
  // solution/reveal footage baked into the same file) must not accept taps at all.
  const scoringWindowClosed =
    clip.hazards.length > 0 &&
    currentTime > Math.max(...clip.hazards.map((h: HazardWindow) => h.endSec));

  function handleVideoTap() {
    if (scoringWindowClosed) return;

    // A single physical tap should only ever add one entry. If this handler is
    // invoked twice for the same gesture (duplicate native dispatch), the second
    // call arrives within a handful of milliseconds — well under the time a real
    // finger-lift-and-repress takes (mobile double-tap recognition windows are
    // ~300ms+). Collapse anything under that into a single registered tap.
    const now = Date.now();
    const gapMs = now - lastTapAtRef.current;
    if (gapMs < 150) return;
    lastTapAtRef.current = now;

    setClicks((prev) => [...prev, currentTime]);
    flashAnim.setValue(0.5);
    Animated.timing(flashAnim, { toValue: 0, duration: 200, useNativeDriver: true }).start();
  }

  function handleVideoEnded() {
    const result = scoreClip(clip, clicks);
    setClipResults((prev) => [...prev, result]);
    setPhase('clip-result');
  }

  function handleNextClip() {
    const totalClips = activeClips.length > 0 ? activeClips.length : hazardClips.length;
    if (!singleClipMode && clipIndex + 1 < totalClips) {
      setClipIndex((i) => i + 1);
      setClicks([]);
      setCurrentTime(0);
      setSolutionVideoUrl(null);
      setWarningAcked(false);
      setPhase('pre-clip');
    } else {
      setPhase('results');
    }
  }

  function handleWatchSolution() {
    const meta = supabaseClips[clipIndex];
    if (!meta?.has_solution_clip || !meta.solution_start_s) return;
    // The video URL is the same as the clip — we seek to solution_start_s in the solution phase
    const existingClip = activeClips[clipIndex];
    setSolutionVideoUrl(existingClip?.videoUrl ?? null);
    setPhase('solution');
  }

  // Leaving the finished-session screens for good (Done, or the celebration
  // dismiss that follows it) must clear everything those branches render, or
  // a tab that stays mounted in the background (React Navigation tabs don't
  // unmount on blur) shows the just-finished session again on return instead
  // of the start screen — mirrors mock.tsx's resetToStartScreen. Also used
  // by handleRestart so both leave-paths clear the same fields; phase is
  // overridden to 'pre-clip' right after this call in handleRestart's
  // singleClipMode branch, everything else applies to both.
  function resetToStartScreen() {
    setPhase('info');
    setClipIndex(0);
    setClicks([]);
    setCurrentTime(0);
    setClipResults([]);
    setReviewClipIndex(null);
    setShowShareCard(false);
    setActiveCelebration(null);
  }

  async function handleFinish(results: HazardClipResult[]) {
    const progress = await loadUserProgress();
    if (progress) {
      const total = calculateHazardTotal(results);
      const xp = 20 + (total.passed ? 50 : 0);
      const newEntries: HazardSessionResult[] = singleClipMode
        ? results.map(r => ({
            date: new Date().toISOString(),
            score: r.score,
            maxScore: r.maxScore,
            passed: r.maxScore > 0 && r.score / r.maxScore >= DVSA_HAZARD_PASS_RATIO,
            clipId: r.clipId,
          }))
        : [{ date: new Date().toISOString(), score: total.score, maxScore: total.maxScore, passed: total.passed }];
      let updated = {
        ...progress,
        xp: (progress.xp ?? 0) + xp,
        hazardPerceptionHistory: [...(progress.hazardPerceptionHistory ?? []), ...newEntries],
      };
      // One celebration for everything reached, recorded on the progress
      // saved just below (see src/celebrationPlan.ts).
      let celebration: Celebration | null = null;
      try {
        const claimed = await claimCelebrations(updated, { before: progress });
        updated = claimed.progress;
        celebration = claimed.celebration;
      } catch {}
      await saveUserProgress(updated);
      setUserProgress(updated);

      if (celebration) {
        // Streak review prompt only after a passed hazard session.
        if (hasStreakMilestone(celebration.events) && newEntries.every(e => e.passed)) {
          reviewTriggerRef.current = 'streak_milestone';
        }
        pendingHomeRef.current = true;
        setActiveCelebration(celebration);
        return;
      }
    }
    if (singleClipMode) {
      // Already clears the one field (phase) that causes stale-screen
      // resurfacing — see resetToStartScreen's comment. reviewClipIndex/
      // showShareCard/activeCelebration are never read once phase leaves
      // 'results' (they only feed that phase's render block), and no
      // celebration is pending here (the branch above returns early
      // whenever there is one). Nothing else to reset.
      setSingleClipMode(false);
      setPhase('info');
    } else {
      resetToStartScreen();
      router.replace('/(tabs)/home');
    }
  }

  function handleCelebDismiss() {
    setActiveCelebration(null);
    const trigger = reviewTriggerRef.current;
    reviewTriggerRef.current = null;
    if (trigger) void maybeRequestReview(trigger);
    if (pendingHomeRef.current) {
      pendingHomeRef.current = false;
      if (singleClipMode) {
        // Same reasoning as handleFinish's singleClipMode branch above.
        setSingleClipMode(false);
        setPhase('info');
      } else {
        resetToStartScreen();
        router.replace('/(tabs)/home');
      }
    }
  }

  function handleRestart() {
    resetToStartScreen();
    if (singleClipMode) {
      setWarningAcked(false);
      setPhase('pre-clip');
    }
  }

  async function handleStartSingleClip(meta: HazardClipMeta) {
    const premium = await isPremium();
    if (!premium) { setShowPaywall(true); return; }
    const url = await getVideoUrl(meta.storage_path);
    const built = buildHazardClip(meta, url ?? '');
    setActiveClips([built]);
    setSingleClipMode(true);
    setClipIndex(0);
    setClicks([]);
    setCurrentTime(0);
    setClipResults([]);
    setSolutionVideoUrl(null);
    setWarningAcked(false);
    setPhase('pre-clip');
  }

  async function handleStartPractice() {
    const premium = await isPremium();
    if (!premium) { setShowPaywall(true); return; }

    if (supabaseClips.length > 0) {
      const built = await Promise.all(
        supabaseClips.map(async (sc) => {
          const url = await getVideoUrl(sc.storage_path);
          return buildHazardClip(sc, url ?? '');
        }),
      );
      setActiveClips(shuffleClipsAvoidingRepeat(built, lastExitedClipIdRef.current));
    }
    setClipIndex(0);
    setClicks([]);
    setCurrentTime(0);
    setClipResults([]);
    setWarningAcked(false);
    setPhase('pre-clip');
  }

  /** Bail out of the current clip without recording a result or affecting stats/progress. */
  function handleExitClip() {
    lastExitedClipIdRef.current = clip?.id ?? null;
    setSingleClipMode(false);
    setClicks([]);
    setCurrentTime(0);
    setSolutionVideoUrl(null);
    setWarningAcked(false);
    setPhase('info');
  }

  /** Shows the exit-confirmation modal instead of leaving immediately. */
  function requestExit(onConfirmed?: () => void) {
    pendingExitRef.current = onConfirmed ?? null;
    setExitModalVisible(true);
  }

  function confirmExit() {
    setExitModalVisible(false);
    handleExitClip(); // phase change away from 'player'/'solution' unmounts
                       // VideoSurface, which is what actually stops/unloads
                       // the video and releases the landscape orientation
                       // lock (see VideoSurface's cleanup, above) — this
                       // must run regardless of what the pending action
                       // (e.g. a tab switch) does next, since tabs don't
                       // unmount on blur by default and would otherwise
                       // leave the screen stuck landscape-locked in the
                       // background.
    const run = pendingExitRef.current;
    pendingExitRef.current = null;
    run?.();
  }

  function cancelExit() {
    setExitModalVisible(false);
    pendingExitRef.current = null;
  }

  // Covers a genuine stack/route removal (e.g. a forced redirect elsewhere
  // mid-clip). Tab-bar taps don't fire this — see hazardExitGuard.
  usePreventRemove(inVideoPlayback, ({ data }) => {
    requestExit(() => navigation.dispatch(data.action));
  });

  // Android hardware back: same reasoning as mock.tsx's exit guard — this
  // is a tab-root screen with no push-based back stack, so the default
  // action would silently switch to the first tab rather than emit a
  // removal event, and beforeRemove/usePreventRemove can't catch it either.
  // Also covers 'clip-result' and 'results':
  //   - 'clip-result' sits between 'player' (the clip that was just watched
  //     and scored — clicks/currentTime are never reset on the way into
  //     'clip-result', so re-entering 'player' would let the same viewing
  //     re-tap into an already-scored clip) and whatever comes next
  //     ('solution', the next clip's 'pre-clip', or 'results'). Unlike
  //     mock's 'review' — a static drill-down of 'results' that's safe to
  //     step back into — there's no earlier screen here safe to return to,
  //     so back behaves like leaving the session: handleExitClip(), no
  //     confirmation, matching hazardExitGuard already leaving this phase
  //     unguarded for tab switches too (that condition is untouched here).
  //   - 'results': unlike mock (whose score is already saved by the time
  //     'results' renders), handleFinish() — which records xp/history and
  //     may trigger a celebration — only runs from the "Done" button today.
  //     Back must call it too, or leaving via hardware back would silently
  //     drop the session's xp/history instead of just skipping a screen.
  useEffect(() => {
    if (Platform.OS === 'web') return;
    if (!inVideoPlayback && phase !== 'clip-result' && phase !== 'results') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (inVideoPlayback) {
        requestExit();
      } else if (phase === 'clip-result') {
        handleExitClip();
      } else {
        void handleFinish(clipResults);
      }
      return true;
    });
    return () => sub.remove();
  }, [inVideoPlayback, phase, clipResults]);

  // Registers this screen with the tab-bar tabPress guard in
  // app/(tabs)/_layout.tsx — see hazardExitGuard for why switching tabs
  // needs to be intercepted there instead of here.
  useEffect(() => {
    hazardExitGuard.active = inVideoPlayback;
    hazardExitGuard.routeKey = route.key;
    hazardExitGuard.requestExit = requestExit;
    return () => {
      hazardExitGuard.active = false;
      hazardExitGuard.requestExit = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inVideoPlayback, route.key]);

  // Rendered from both the player and solution phases below — Modal-based,
  // not Alert.alert (a no-op on react-native-web).
  const exitConfirmModal = (
    <Modal visible={exitModalVisible} transparent animationType="fade" onRequestClose={cancelExit}>
      <View style={styles.exitConfirmOverlay}>
        <View style={styles.exitConfirmCard}>
          <Text style={styles.exitConfirmTitle}>{'Leave this clip?'}</Text>
          <Text style={styles.exitConfirmNote}>{"Your score won't be saved."}</Text>
          <TouchableOpacity style={styles.exitConfirmKeepBtn} onPress={cancelExit} activeOpacity={0.85}>
            <Text style={styles.exitConfirmKeepBtnText}>{'Keep going'}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.exitConfirmLeaveBtn} onPress={confirmExit} activeOpacity={0.85}>
            <Text style={styles.exitConfirmLeaveBtnText}>{'Leave clip'}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );

  // ── WEB GUARD ────────────────────────────────────────────────────────────
  // The web build has no ground-truth video clock (see WebVideoPlayer — its
  // `currentTime` is a setInterval stopwatch never synced to real playback),
  // so any score computed on web isn't trustworthy. Disable the feature
  // outright on web rather than present a score that may not reflect what
  // actually happened. Remove once the web player reads real position via
  // the YouTube IFrame API.

  if (Platform.OS === 'web') {
    return (
      <View style={[styles.bg, styles.centerFill, { backgroundColor: theme.backgroundColor }]}>
        <Text style={[styles.heading, { fontSize: theme.fontSize(24), fontFamily: theme.fontFamily, color: theme.textColor }]}>
          {'Mobile app only'}
        </Text>
        <Text style={[styles.bodyText, { fontSize: theme.fontSize(14), fontFamily: theme.fontFamily, color: theme.subTextColor }]}>
          {'Hazard Perception practice is only available in the ClearPass mobile app — open ClearPass on your phone to try it.'}
        </Text>
        <TouchableOpacity style={styles.primaryBtn} onPress={() => router.back()} activeOpacity={0.85}>
          <Text style={styles.primaryBtnText}>{'Go Back'}</Text>
        </TouchableOpacity>
        {/* Same store URLs as the existing "rate the app" flow in ipassed.tsx —
            not re-deciding them here. Both shown (not branched by platform)
            since a web visitor's device isn't known from Platform.OS === 'web'. */}
        <TouchableOpacity
          style={styles.secondaryBtn}
          onPress={() => { Linking.openURL(APP_STORE_URL).catch(() => {}); }}
          activeOpacity={0.85}
        >
          <Text style={styles.secondaryBtnText}>{'Get it on the App Store'}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.secondaryBtn}
          onPress={() => { Linking.openURL(PLAY_STORE_URL).catch(() => {}); }}
          activeOpacity={0.85}
        >
          <Text style={styles.secondaryBtnText}>{'Get it on Google Play'}</Text>
        </TouchableOpacity>
      </View>
    );
  }

  // ── INFO ─────────────────────────────────────────────────────────────────

  if (phase === 'info') {
    // Loading state
    if (clipsLoading) {
      return (
        <View style={[styles.bg, styles.centerFill, { backgroundColor: theme.backgroundColor }]}>
          <ActivityIndicator size="large" color={Colors.indigo} />
          <Text style={[styles.sub, { color: theme.subTextColor }]}>{'Loading...'}</Text>
        </View>
      );
    }

    // Coming soon — no clips in Supabase yet
    if (supabaseClips.length === 0) {
      return (
        <View style={[styles.bg, styles.centerFill, { backgroundColor: theme.backgroundColor }]}>
          <OfflineBanner />
          <View style={styles.comingSoonCard}>
            <View style={styles.comingSoonEmoji}><Icon name="videocam-outline" size={48} color={Colors.indigo} /></View>
            <Text style={[styles.heading, { fontSize: theme.fontSize(22), color: theme.textColor, textAlign: 'center' }]}>
              {'Hazard Perception'}
            </Text>
            <Text style={[styles.sub, { color: theme.subTextColor, textAlign: 'center' }]}>
              {'Videos coming soon -- check back before your test!'}
            </Text>
            <Text style={[styles.bodyText, { color: theme.subTextColor, textAlign: 'center' }]}>
              {'Real driving footage with hazard scoring, just like the actual DVSA test. We are uploading the clips now.'}
            </Text>
          </View>
          <TouchableOpacity style={styles.secondaryBtn} onPress={() => router.replace('/(tabs)/home')} activeOpacity={0.85}>
            <Text style={styles.secondaryBtnText}>{'Back to Home'}</Text>
          </TouchableOpacity>
        </View>
      );
    }

    const attempted = (userProgress?.hazardPerceptionHistory ?? []).filter(h => h.clipId).length;
    // Expanded by default only for a genuine first-time visitor (no attempts
    // yet, so the grid below is empty anyway and this is the moment the
    // explanation is actually useful); collapsed to a re-openable toggle once
    // there's history, so returning users get the clip grid sooner rather
    // than re-reading the same explainer every visit.
    const showExplainer = explainerManuallyExpanded ?? (attempted === 0);
    return (
      <View style={styles.bg}>
        <OfflineBanner />
        <ScrollView style={{ flex: 1, backgroundColor: theme.backgroundColor }} contentContainerStyle={styles.scrollContent}>
          <Text style={[styles.heading, { fontSize: theme.fontSize(26), fontFamily: theme.fontFamily, color: theme.textColor }]}>{'Hazard Perception'}</Text>
          <Text style={[styles.sub, { fontSize: theme.fontSize(14), fontFamily: theme.fontFamily, color: theme.subTextColor }]}>{'Tap a clip to practise it, or run the full test'}</Text>

          <TouchableOpacity
            style={styles.explainerToggle}
            onPress={() => setExplainerManuallyExpanded(!showExplainer)}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityState={{ expanded: showExplainer }}
          >
            <Text style={[styles.explainerToggleText, { color: theme.textColor }]}>{'How it works'}</Text>
            <Text style={[styles.explainerChevron, { color: theme.subTextColor }]}>{showExplainer ? '▾' : '▸'}</Text>
          </TouchableOpacity>
          {showExplainer && (
            <Text style={[styles.bodyText, { color: theme.subTextColor }]}>
              {`Hazard perception is the second half of your theory test. You watch ${DVSA_HAZARD_CLIP_COUNT} short clips filmed from a driver's view and click as soon as you spot a hazard starting to develop. The earlier you spot it, the more points you score. You need ${DVSA_HAZARD_PASS_SCORE} out of ${DVSA_HAZARD_MAX_SCORE} to pass.`}
            </Text>
          )}

          <View style={styles.statsRow}>
            {([
              [String(supabaseClips.length), 'clips'],
              [String(attempted), 'played'],
              // No concrete session chosen yet on this browse screen (Practice
              // All vs a single clip have different maxScores), so this stays
              // a percentage — but rounded DOWN, never up: rounding up would
              // display a bar higher than the real 44/75 ratio, which can
              // tell a learner who just passed that they fell short.
              [`${Math.floor(DVSA_HAZARD_PASS_RATIO * 100)}%`, 'to pass'],
            ] as [string, string][]).map(([num, lbl]) => (
              <View key={lbl} style={styles.statPill}>
                <Text style={styles.statNum}>{num}</Text>
                <Text style={styles.statLabel}>{lbl}</Text>
              </View>
            ))}
          </View>

          <TouchableOpacity style={styles.primaryBtn} onPress={() => void handleStartPractice()} activeOpacity={0.85}>
            <Text style={styles.primaryBtnText}>{'Practice All ({n} clips)'.replace('{n}', String(supabaseClips.length))}</Text>
          </TouchableOpacity>

          <View style={styles.grid}>
            {supabaseClips.map((meta, i) => {
              const stats = getClipStats(meta.id);
              const passed = stats && stats.best >= Math.ceil(stats.max * DVSA_HAZARD_PASS_RATIO);
              return (
                <TouchableOpacity
                  key={meta.id}
                  style={[styles.clipCard, stats ? (passed ? styles.clipCardPassed : styles.clipCardFailed) : null]}
                  onPress={() => void handleStartSingleClip(meta)}
                  activeOpacity={0.75}
                >
                  <Text style={styles.clipNum}>{'#' + String(i + 1).padStart(2, '0')}</Text>
                  <Text style={styles.clipCardTitle} numberOfLines={2}>{meta.title}</Text>
                  {stats ? (
                    <View style={styles.clipScoreRow}>
                      <Text style={[styles.clipScoreNum, passed ? styles.passText : styles.failText]}>
                        {stats.best + '/' + stats.max}
                      </Text>
                      <Text style={styles.clipAttempts}>{stats.attempts + '×'}</Text>
                    </View>
                  ) : (
                    <Text style={styles.clipNotAttempted}>{'Not played'}</Text>
                  )}
                </TouchableOpacity>
              );
            })}
          </View>
        </ScrollView>

        <Modal visible={showPaywall} transparent animationType="fade" onRequestClose={() => setShowPaywall(false)}>
          <View style={styles.paywallOverlay}>
            <PaywallPrompt
              reason="hazard"
              onUpgrade={() => { setShowPaywall(false); router.push(paywallHref('hazard', '/(tabs)/hazard') as never); }}
              onDismiss={() => setShowPaywall(false)}
            />
          </View>
        </Modal>
      </View>
    );
  }

  // ── PRE-CLIP ─────────────────────────────────────────────────────────────

  if (phase === 'pre-clip') {
    // activeClips is set (single clip or the full shuffled practice set)
    // before entering this phase, so this reflects the session actually
    // about to be played — not a hardcoded, possibly-wrong session size.
    const sessionMaxScore = activeClips.reduce((sum, c) => sum + c.hazards.length * 5, 0);
    const sessionPassScore = Math.ceil(sessionMaxScore * DVSA_HAZARD_PASS_RATIO);
    return (
      <View style={[styles.bg, styles.centerFill, { backgroundColor: theme.backgroundColor }]}>
        <TouchableOpacity style={styles.exitBtn} onPress={handleExitClip} activeOpacity={0.85}>
          <Text style={styles.exitBtnText}>{'← Exit'}</Text>
        </TouchableOpacity>
        <Text style={styles.clipCounter}>
          {'Clip '}
          {clipIndex + 1}
          {' of '}
          {hazardClips.length}
        </Text>
        <Text style={[styles.heading, { fontSize: theme.fontSize(26), fontFamily: theme.fontFamily, color: theme.textColor }]}>{clip.title}</Text>
        <Text style={[styles.bodyText, { fontSize: theme.fontSize(14), fontFamily: theme.fontFamily, letterSpacing: theme.letterSpacing, color: theme.subTextColor }]}>{clip.description}</Text>
        <View style={[styles.reminderBox, { flexDirection: 'row', alignItems: 'center', gap: 12 }]}>
          <Pip size={44} mood="teaching" />
          <Text style={[styles.reminderText, { flex: 1 }]}>
            {`Spot each developing hazard early — score up to 5 points based on how quickly you react. Click too early, too late, or spam the screen and you'll score 0. You need ${sessionPassScore}/${sessionMaxScore} to pass.`}
          </Text>
        </View>
        <TouchableOpacity
          style={styles.ackRow}
          onPress={() => setWarningAcked((v) => !v)}
          activeOpacity={0.7}
        >
          <View style={[styles.ackBox, warningAcked && styles.ackBoxChecked]}>
            {warningAcked && <Text style={styles.ackCheck}>{'✓'}</Text>}
          </View>
          <Text style={styles.ackText}>{'I understand — I will only tap when I spot a hazard'}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.primaryBtn, !warningAcked && styles.primaryBtnDisabled]}
          disabled={!warningAcked}
          onPress={() => {
            setClicks([]);
            setCurrentTime(0);
            setPhase('player');
          }}
          activeOpacity={0.85}
        >
          <Text style={styles.primaryBtnText}>{"I'm Ready"}</Text>
        </TouchableOpacity>
      </View>
    );
  }

  // ── PLAYER ───────────────────────────────────────────────────────────────
  // Player phase intentionally stays black (#000000)

  if (phase === 'player') {
    let videoContent: React.ReactElement;
    // Widened to `string` — the WEB GUARD above already returns before `phase`
    // can reach 'player' on web, which makes TS prove this branch is currently
    // unreachable for 'web' and flag the literal comparison as redundant. Kept
    // as a runtime check (not deleted) so the WebVideoPlayer branch is intact
    // and reachable again the moment the web guard is lifted.
    if ((Platform.OS as string) !== 'web') {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const WebView = (require('react-native-webview') as { default: React.ComponentType<any> }).default;
      videoContent = (
        <WebView
          key={clipIndex}
          source={{ html: makeVideoHtml(clip.videoUrl) }}
          style={StyleSheet.absoluteFillObject}
          scrollEnabled={false}
          allowsInlineMediaPlayback
          mediaPlaybackRequiresUserAction={false}
          onMessage={(e: any) => {
            const data = JSON.parse(e.nativeEvent.data) as { type: string; currentTime?: number };
            if (data.type === 'ended') handleVideoEnded();
            if (data.type === 'timeupdate' && data.currentTime !== undefined) {
              setCurrentTime(data.currentTime);
            }
          }}
        />
      );
    } else {
      videoContent = (
        <WebVideoPlayer
          youtubeId={clip.youtubeId ?? ''}
          durationSec={clip.durationSec}
          onEnded={handleVideoEnded}
          onTimeUpdate={setCurrentTime}
        />
      );
    }

    const clipPositionLabel = `${clipIndex + 1}/${activeClips.length > 0 ? activeClips.length : hazardClips.length}`;
    const tapHintLabel = scoringWindowClosed ? 'Scoring closed for this clip' : 'Tap anywhere to mark a hazard';

    return (
      <View style={[styles.playerScreen, isLandscape && styles.playerScreenRow]}>
        {/* Landscape only — exit button moves beside the video instead of
            overlaying it, in its own side panel. Conditional on isLandscape
            (a STYLE/layout decision), but this branch never touches
            videoWrap or the WebView below: it's a sibling element entirely
            outside videoWrap, added/removed as an extra sibling, so the
            WebView's parent, position and key are untouched by rotation. */}
        {isLandscape && (
          <View style={[styles.sidePanel, { paddingLeft: 12 + insets.left }]}>
            <TouchableOpacity
              style={styles.exitBtnSide}
              onPress={() => requestExit()}
              activeOpacity={0.6}
              accessibilityLabel="Exit clip"
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            >
              <Text style={styles.exitBtnPlayerText}>{'✕'}</Text>
            </TouchableOpacity>
          </View>
        )}

        <View style={styles.videoWrap}>
          <VideoSurface>{videoContent}</VideoSurface>

          {/* Tap overlay — disabled outright once scoring windows have closed, so
              taps during any reveal footage register nothing at all. Covers
              exactly videoWrap in both orientations: in landscape the exit
              button and info panel are outside videoWrap (siblings, see
              above/below), never inside it, so this never risks covering them. */}
          <TouchableOpacity
            style={[StyleSheet.absoluteFillObject, { zIndex: 10 }]}
            activeOpacity={1}
            disabled={scoringWindowClosed}
            onPress={handleVideoTap}
          />

          {/* Click flash */}
          <Animated.View
            style={[
              StyleSheet.absoluteFillObject,
              styles.flashOverlay,
              { opacity: flashAnim, zIndex: 11 },
            ]}
            pointerEvents="none"
          />

          {/* Exit — portrait only. Icon-only, transparent background:
              nothing may overlay the video area during playback, so this is
              deliberately not a filled shape or bar, just a glyph with a
              shadow for legibility against whatever footage is behind it.
              zIndex 12 keeps it above the zIndex:10 tap-catcher above, so a
              tap here is a genuine UI event, never forwarded to
              handleVideoTap as a hazard tap — the tap-catcher only ever
              receives touches outside this button's (hitSlop-expanded)
              bounds. In landscape this is replaced by the side-panel exit
              button above, which sits outside videoWrap entirely rather
              than overlaying it. */}
          {!isLandscape && (
            <TouchableOpacity
              style={[styles.exitBtnPlayer, { top: 16 + insets.top, left: 16 + insets.left }]}
              onPress={() => requestExit()}
              activeOpacity={0.6}
              accessibilityLabel="Exit clip"
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            >
              <Text style={styles.exitBtnPlayerText}>{'✕'}</Text>
            </TouchableOpacity>
          )}
        </View>

        {/* Clip position + time (+ tap hint in landscape) — moved out of the
            video area entirely (previously an absolutely-positioned bar
            overlaying the footage) so nothing overlays the video during
            playback. Deliberately shows no tap count or score-shaped number
            here: the clip position isn't tap-reactive, nothing in this bar
            changes in response to a tap, so it can't be used to infer
            scoring. Landscape stacks these in the side panel (full video
            height, no top/bottom bars); portrait keeps them as bars below
            the video. */}
        {isLandscape ? (
          <View style={[styles.sidePanel, { paddingRight: 12 + insets.right }]}>
            <Text style={styles.sideInfoText}>{clipPositionLabel}</Text>
            <Text style={styles.sideInfoText}>{formatTime(currentTime)}</Text>
            <Text style={[styles.sideInfoText, styles.sideHintText]}>{tapHintLabel}</Text>
          </View>
        ) : (
          <>
            <View style={styles.playerInfoBar}>
              <Text style={styles.playerInfoText}>{clipPositionLabel}</Text>
              <Text style={styles.playerInfoText}>{formatTime(currentTime)}</Text>
            </View>
            <View style={styles.tapHintBar}>
              <Text style={styles.tapHintText}>{tapHintLabel}</Text>
            </View>
          </>
        )}

        {exitConfirmModal}
      </View>
    );
  }

  // ── CLIP RESULT ──────────────────────────────────────────────────────────

  if (phase === 'clip-result') {
    const result = clipResults[clipResults.length - 1];
    const isLast = clipIndex + 1 === hazardClips.length;
    return (
      <ScrollView
        style={[styles.bg, { backgroundColor: theme.backgroundColor }]}
        contentContainerStyle={styles.scrollContent}
      >
        <Text style={styles.clipCounter}>
          {'Clip '}
          {clipIndex + 1}
          {' of '}
          {hazardClips.length}
        </Text>
        <Text style={[styles.heading, { fontSize: theme.fontSize(26), fontFamily: theme.fontFamily, color: theme.textColor }]}>{clip.title}</Text>

        <ClipResultDetail clip={clip} result={result} />

        {supabaseClips[clipIndex]?.has_solution_clip && (
          <TouchableOpacity style={styles.secondaryBtn} onPress={handleWatchSolution} activeOpacity={0.85}>
            <Text style={styles.secondaryBtnText}>{'Watch Solution'}</Text>
          </TouchableOpacity>
        )}

        <TouchableOpacity style={styles.primaryBtn} onPress={handleNextClip} activeOpacity={0.85}>
          <Text style={styles.primaryBtnText}>{isLast ? 'See Results' : 'Next Clip'}</Text>
        </TouchableOpacity>
      </ScrollView>
    );
  }

  // ── SOLUTION CLIP ─────────────────────────────────────────────────────────

  if (phase === 'solution') {
    const meta = supabaseClips[clipIndex];
    const seekTo = meta?.solution_start_s ?? 60;
    const solHtml = solutionVideoUrl ? `<!DOCTYPE html>
<html><head><meta name="viewport" content="width=device-width, initial-scale=1">
<style>* { margin:0; padding:0; box-sizing:border-box; } html, body { background:#000; width:100%; height:100%; overflow:hidden; } video { width:100%; height:100%; object-fit:contain; display:block; }</style>
</head><body>
<video id="v" src="${solutionVideoUrl}" autoplay playsinline muted></video>
<script>
var v = document.getElementById('v');
v.addEventListener('loadedmetadata', function() { v.currentTime = ${String(seekTo)}; v.play().catch(function(){}); });
v.addEventListener('ended', function() { window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'ended' })); });
</script></body></html>` : '';

    const isLast = clipIndex + 1 === (activeClips.length > 0 ? activeClips.length : hazardClips.length);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const WebView = (require('react-native-webview') as { default: React.ComponentType<any> }).default;

    const nextLabel = isLast ? 'See Results →' : 'Next Clip →';

    return (
      <View style={[styles.playerScreen, isLandscape && styles.playerScreenRow]}>
        {/* Landscape only — see the matching side-panel comment on the
            player phase above; same reasoning (a sibling of videoWrap, not
            a wrapper around it, so the WebView's parent/position/key are
            untouched by rotation). */}
        {isLandscape && (
          <View style={[styles.sidePanel, { paddingLeft: 12 + insets.left }]}>
            <TouchableOpacity
              style={styles.exitBtnSide}
              onPress={() => requestExit()}
              activeOpacity={0.6}
              accessibilityLabel="Exit clip"
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            >
              <Text style={styles.exitBtnPlayerText}>{'✕'}</Text>
            </TouchableOpacity>
          </View>
        )}

        <View style={styles.videoWrap}>
          {solutionVideoUrl ? (
            <VideoSurface>
              <WebView
                key={`solution-${clipIndex}`}
                source={{ html: solHtml }}
                style={StyleSheet.absoluteFillObject}
                scrollEnabled={false}
                allowsInlineMediaPlayback
                mediaPlaybackRequiresUserAction={false}
                onMessage={() => handleNextClip()}
              />
            </VideoSurface>
          ) : null}

          {/* Exit — portrait only. Icon-only, transparent background — see
              the matching comment on the player phase's exit button above;
              same reasoning applies here (nothing may overlay the video).
              In landscape this is replaced by the side-panel exit button
              above. */}
          {!isLandscape && (
            <TouchableOpacity
              style={[styles.exitBtnPlayer, { top: 16 + insets.top, left: 16 + insets.left }]}
              onPress={() => requestExit()}
              activeOpacity={0.6}
              accessibilityLabel="Exit clip"
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            >
              <Text style={styles.exitBtnPlayerText}>{'✕'}</Text>
            </TouchableOpacity>
          )}
        </View>

        {/* "Solution clip" / hazard-marker labels (+ Next Clip link in
            landscape) — moved out of the video area entirely (previously an
            absolutely-positioned bar overlaying the footage), same
            reasoning as the player phase's clip position/time bar above. */}
        {isLandscape ? (
          <View style={[styles.sidePanel, { paddingRight: 12 + insets.right }]}>
            <Text style={styles.sideInfoText}>{'Solution clip'}</Text>
            <Text style={styles.sideInfoText}>{'Hazard shown with red circle'}</Text>
            <TouchableOpacity onPress={handleNextClip} activeOpacity={0.85} style={{ marginTop: 8 }}>
              <Text style={[styles.sideInfoText, { color: Colors.indigoDark, fontWeight: '800' }]}>{nextLabel}</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <>
            <View style={styles.playerInfoBar}>
              <Text style={styles.playerInfoText}>{'Solution clip'}</Text>
              <Text style={styles.playerInfoText}>{'Hazard shown with red circle'}</Text>
            </View>
            <View style={styles.tapHintBar}>
              <TouchableOpacity onPress={handleNextClip} activeOpacity={0.85}>
                <Text style={[styles.tapHintText, { color: Colors.indigo, fontWeight: '700' }]}>
                  {nextLabel}
                </Text>
              </TouchableOpacity>
            </View>
          </>
        )}

        {exitConfirmModal}
      </View>
    );
  }

  // ── RESULTS ──────────────────────────────────────────────────────────────

  const total = calculateHazardTotal(clipResults);
  const xpEarned = 20 + (total.passed ? 50 : 0);
  // Minimum whole-number score that clears DVSA_HAZARD_PASS_RATIO for THIS
  // session's actual maxScore — e.g. 44/75 x 25 = 14.67, so 15 is the real
  // pass mark for a 25-point session, not a rounded percentage.
  const sessionPassScore = Math.ceil(total.maxScore * DVSA_HAZARD_PASS_RATIO);
  const reviewClip = reviewClipIndex !== null ? activeClips[reviewClipIndex] : null;
  const reviewResult = reviewClipIndex !== null ? clipResults[reviewClipIndex] : null;

  return (
    <>
    <OfflineBanner />
    <ScrollView style={[styles.bg, { backgroundColor: theme.backgroundColor }]} contentContainerStyle={styles.scrollContent}>
      <View style={[styles.resultBadge, total.passed ? styles.passBadge : styles.failBadge]}>
        <Text style={styles.resultBadgeText}>{total.passed ? 'PASS' : 'FAIL'}</Text>
      </View>

      <Text style={[styles.heading, { fontSize: theme.fontSize(26), fontFamily: theme.fontFamily, color: theme.textColor }]}>{'Practice Complete'}</Text>
      <Text style={[styles.totalScore, total.passed ? styles.passText : styles.failText]}>
        {total.score}
        {'/'}
        {total.maxScore}
      </Text>
      <Text style={[styles.bodyText, { color: theme.subTextColor }]}>
        {total.passed
          ? 'Great hazard awareness! You would pass.'
          : `Keep practising — aim for ${sessionPassScore}/${total.maxScore} or above.`}
      </Text>

      <View style={styles.xpBadge}>
        <Text style={styles.xpText}>{'+' + String(xpEarned) + ' XP earned'}</Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>{'Clip Breakdown'}</Text>
        {clipResults.map((r, i) => (
          <TouchableOpacity
            key={r.clipId}
            style={styles.breakdownRow}
            onPress={() => setReviewClipIndex(i)}
            activeOpacity={0.7}
          >
            <Text style={styles.breakdownLabel} numberOfLines={1}>
              {'Clip '}
              {i + 1}
              {': '}
              {activeClips[i]?.title ?? 'Unknown'}
            </Text>
            {r.scorable ? (
              <Text style={[styles.breakdownScore, r.score > 0 ? styles.passText : styles.failText]}>
                {r.score}
                {'/'}
                {r.maxScore}
              </Text>
            ) : (
              <Text style={[styles.breakdownScore, { color: theme.subTextColor }]}>{'Not scored'}</Text>
            )}
            <Text style={styles.breakdownChevron}>{'>'}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {clipResults.some((r) => !r.scorable) && (
        <Text style={[styles.bodyText, { color: theme.subTextColor, textAlign: 'center' }]}>
          {'One or more clips were missing scoring data and were excluded from your total above.'}
        </Text>
      )}

      <TouchableOpacity
        style={[styles.secondaryBtn, { width: '100%' as any, maxWidth: 480 }]}
        onPress={() => setShowShareCard(true)}
        activeOpacity={0.85}
      >
        <Text style={styles.secondaryBtnText}>{'Share Result'}</Text>
      </TouchableOpacity>

      <View style={styles.btnRow}>
        <TouchableOpacity
          style={[styles.secondaryBtn, { flex: 1 }]}
          onPress={handleRestart}
          activeOpacity={0.85}
        >
          <Text style={styles.secondaryBtnText}>{'Try Again'}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.primaryBtn, { flex: 1, maxWidth: undefined }]}
          onPress={() => void handleFinish(clipResults)}
          activeOpacity={0.85}
        >
          <Text style={styles.primaryBtnText}>{'Done'}</Text>
        </TouchableOpacity>
      </View>
    </ScrollView>
    {activeCelebration && (
      <CelebrationModal event={activeCelebration.events[0]} also={activeCelebration.also} onDismiss={handleCelebDismiss} />
    )}
    {showShareCard && (
      <ShareCardModal
        visible={showShareCard}
        onClose={() => setShowShareCard(false)}
        data={{ type: 'hazard', score: total.score, maxScore: total.maxScore, passed: total.passed }}
      />
    )}
    {reviewClip && reviewResult && (
      <Modal
        visible
        transparent
        animationType="fade"
        onRequestClose={() => setReviewClipIndex(null)}
      >
        <View style={styles.reviewOverlay}>
          <View style={[styles.reviewCard, { backgroundColor: theme.cardColor }]}>
            <Text
              style={[styles.heading, { fontSize: theme.fontSize(20), fontFamily: theme.fontFamily, color: theme.textColor }]}
              numberOfLines={1}
            >
              {reviewClip.title}
            </Text>
            <ScrollView style={styles.reviewScroll} contentContainerStyle={styles.reviewScrollContent}>
              <ClipResultDetail clip={reviewClip} result={reviewResult} />
            </ScrollView>
            <TouchableOpacity style={styles.primaryBtn} onPress={() => setReviewClipIndex(null)} activeOpacity={0.85}>
              <Text style={styles.primaryBtnText}>{'Close'}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    )}
    </>
  );
}

function formatTime(t: number): string {
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return String(m) + ':' + s.toString().padStart(2, '0');
}

const styles = StyleSheet.create({
  bg: { flex: 1 },
  scrollContent: { alignItems: 'center', padding: 24, gap: 16, paddingBottom: 40 },
  centerFill: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 16 },

  paywallOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  reviewOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  reviewCard: {
    width: '100%' as any,
    maxWidth: 480,
    maxHeight: '80%' as any,
    borderRadius: 16,
    padding: 20,
    gap: 12,
  },
  reviewScroll: { flexGrow: 0 },
  reviewScrollContent: { gap: 16, paddingBottom: 4 },

  heading: { fontSize: 26, fontWeight: '800', textAlign: 'center' },
  sub: { fontSize: 14, textAlign: 'center' },
  bodyText: { fontSize: 14, textAlign: 'center', lineHeight: 20 },
  explainerToggle: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4 },
  explainerToggleText: { fontSize: 15, fontWeight: '700' },
  explainerChevron: { fontSize: 13 },
  clipCounter: { fontSize: 13, fontWeight: '700', color: Colors.indigo, letterSpacing: 0.5 },

  card: {
    width: '100%' as any,
    maxWidth: 480,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 20,
    gap: 12,
    borderWidth: 0.5,
    borderColor: '#E5E7EB',
  },
  cardTitle: { fontSize: 16, fontWeight: '700', color: '#111827', marginBottom: 4 },

  stepRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  stepBadge: {
    backgroundColor: Colors.indigoBg,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 4,
    minWidth: 72,
    alignItems: 'center',
  },
  stepBadgeText: { fontSize: 12, fontWeight: '700', color: Colors.indigo },
  stepText: { fontSize: 13, color: '#374151', flex: 1 },

  statsRow: { flexDirection: 'row', gap: 12 },
  statPill: {
    backgroundColor: '#F3F4F6',
    borderRadius: 12,
    paddingHorizontal: 20,
    paddingVertical: 12,
    alignItems: 'center',
    minWidth: 72,
  },
  statNum: { fontSize: 20, fontWeight: '800', color: '#111827' },
  statLabel: { fontSize: 11, color: '#6B7280', marginTop: 2 },

  primaryBtn: {
    backgroundColor: Colors.indigo,
    borderRadius: 14,
    paddingVertical: 16,
    paddingHorizontal: 40,
    alignItems: 'center',
    width: '100%' as any,
    maxWidth: 360,
  },
  primaryBtnText: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
  primaryBtnDisabled: { opacity: 0.4 },

  ackRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    width: '100%' as any,
    maxWidth: 360,
  },
  ackBox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: Colors.indigo,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ackBoxChecked: { backgroundColor: Colors.indigo },
  ackCheck: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
  ackText: { fontSize: 13, color: '#374151', flex: 1 },

  exitBtn: {
    position: 'absolute',
    top: 16,
    left: 16,
    zIndex: 5,
    backgroundColor: Colors.cardWhite,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  exitBtnText: { fontSize: 12, fontWeight: '600', color: Colors.mutedText },

  reminderBox: {
    backgroundColor: '#FFFBEB',
    borderRadius: 12,
    padding: 16,
    borderLeftWidth: 3,
    borderLeftColor: '#F59E0B',
    width: '100%' as any,
    maxWidth: 360,
  },
  reminderText: { fontSize: 14, color: '#D97706', textAlign: 'center', lineHeight: 20 },

  // Player — stays black
  playerScreen: { flex: 1, backgroundColor: '#000000' },
  // Landscape: exit + info move into side panels (see sidePanel below)
  // instead of top/bottom bars, so videoWrap keeps the full screen height —
  // only style changes, videoWrap/WebView's position in the tree is
  // unaffected either way.
  playerScreenRow: { flexDirection: 'row' },
  videoWrap: { flex: 1, backgroundColor: '#000000', overflow: 'hidden' },
  flashOverlay: { backgroundColor: '#FCD34D' },
  // Landscape-only exit/info column beside the video — a sibling of
  // videoWrap, never a wrapper around it. Fixed width sized for the ✕ button
  // or a couple of short lines of text; insets padding added by the caller
  // on whichever side actually has the notch/home-indicator inset.
  sidePanel: {
    width: 88,
    backgroundColor: '#111827',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    gap: 6,
  },
  exitBtnSide: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  sideInfoText: { fontSize: 12, fontWeight: '700', color: '#FFFFFF', textAlign: 'center' },
  sideHintText: { marginTop: 8, opacity: 0.75, fontWeight: '600' },
  // Icon-only, transparent — nothing may overlay the video area during
  // playback/scoring, so this is deliberately not a filled shape or bar.
  // zIndex 12 keeps it above the tap-catcher's zIndex:10, so a tap here is
  // never forwarded to handleVideoTap as a hazard tap.
  exitBtnPlayer: {
    position: 'absolute',
    width: 32,
    height: 32,
    zIndex: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  exitBtnPlayerText: {
    fontSize: 20,
    fontWeight: '800',
    color: '#FFFFFF',
    textShadowColor: 'rgba(0,0,0,0.9)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },

  // Exit confirmation — same recipe as mock.tsx's pauseOverlay/pauseCard
  // (dark overlay, centered white rounded card, primary + muted-secondary
  // button), not a shared style module since the two files don't share one.
  exitConfirmOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(15,23,42,0.92)',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 100,
  },
  exitConfirmCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    padding: 28,
    width: '82%',
    alignItems: 'center',
    gap: 12,
  },
  exitConfirmTitle: { fontSize: 22, fontWeight: '900', color: '#111827' },
  exitConfirmNote: { fontSize: 12, color: '#6B7280', textAlign: 'center', lineHeight: 18 },
  exitConfirmKeepBtn: { backgroundColor: Colors.indigo, borderRadius: 14, paddingVertical: 15, width: '100%', alignItems: 'center', marginTop: 4 },
  exitConfirmKeepBtnText: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
  exitConfirmLeaveBtn: { borderRadius: 14, paddingVertical: 12, width: '100%', alignItems: 'center', borderWidth: 1, borderColor: '#E5E7EB' },
  exitConfirmLeaveBtnText: { color: '#6B7280', fontSize: 14, fontWeight: '600' },

  // Below videoWrap (in normal layout flow, not overlaying it) — replaces
  // the old absolutely-positioned "hud" bar that sat on top of the footage.
  playerInfoBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    backgroundColor: '#111827',
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  playerInfoText: { fontSize: 13, fontWeight: '700', color: '#FFFFFF' },
  tapHintBar: { backgroundColor: '#FFFFFF', paddingVertical: 12, alignItems: 'center', borderTopWidth: 0.5, borderTopColor: '#E5E7EB' },
  tapHintText: { fontSize: 13, color: '#374151' },

  // Clip result card
  resultCard: {
    width: '100%' as any,
    maxWidth: 480,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 20,
    alignItems: 'center',
    gap: 12,
    borderWidth: 0.5,
    borderColor: '#E5E7EB',
  },
  resultScore: { fontSize: 52, fontWeight: '900', color: '#111827' },
  resultScoreLabel: { fontSize: 14, color: '#6B7280' },
  hazardBlock: {
    width: '100%' as any,
    gap: 6,
  },
  hazardRow: {
    width: '100%' as any,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  hazardLabel: { fontSize: 13, color: '#374151', flex: 1 },

  // Results
  resultBadge: {
    width: 96,
    height: 96,
    borderRadius: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 3,
  },
  passBadge: { backgroundColor: '#ECFDF5', borderColor: Colors.emerald },
  failBadge: { backgroundColor: '#FEF2F2', borderColor: '#EF4444' },
  resultBadgeText: { fontSize: 18, fontWeight: '900', color: '#111827' },
  totalScore: { fontSize: 48, fontWeight: '900' },
  passText: { color: Colors.emerald },
  failText: { color: '#EF4444' },
  xpBadge: {
    backgroundColor: Colors.indigoBg,
    borderRadius: 20,
    paddingHorizontal: 20,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: Colors.indigo,
  },
  xpText: { fontSize: 15, fontWeight: '700', color: Colors.indigo },
  breakdownRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 4,
  },
  breakdownLabel: { fontSize: 13, color: '#6B7280', flex: 1 },
  breakdownScore: { fontSize: 14, fontWeight: '700' },
  breakdownChevron: { fontSize: 15, color: '#9CA3AF', fontWeight: '600', marginLeft: 6 },
  btnRow: { flexDirection: 'row', gap: 12, width: '100%' as any, maxWidth: 480 },
  secondaryBtn: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    paddingVertical: 16,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: Colors.indigo,
  },
  secondaryBtnText: { color: Colors.indigo, fontSize: 16, fontWeight: '700' },

  // Clip grid
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, width: '100%' as any, maxWidth: 480, marginTop: 4 },
  clipCard: {
    width: '47%' as any,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 14,
    gap: 6,
    borderWidth: 0.5,
    borderColor: '#E5E7EB',
  },
  clipCardPassed: { borderColor: '#10B981', borderWidth: 1.5, backgroundColor: '#F0FDF4' },
  clipCardFailed: { borderColor: '#F87171', borderWidth: 1.5, backgroundColor: '#FFF5F5' },
  clipNum: { fontSize: 11, fontWeight: '700', color: Colors.indigo, letterSpacing: 0.5 },
  clipCardTitle: { fontSize: 13, fontWeight: '600', color: '#111827', lineHeight: 18 },
  clipScoreRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 2 },
  clipScoreNum: { fontSize: 14, fontWeight: '800' },
  clipAttempts: { fontSize: 11, color: '#9CA3AF' },
  clipNotAttempted: { fontSize: 11, color: '#9CA3AF', marginTop: 2 },

  comingSoonCard: {
    backgroundColor: '#F0FDFA',
    borderRadius: 20,
    padding: 28,
    alignItems: 'center',
    gap: 12,
    borderWidth: 1.5,
    borderColor: Colors.indigo,
    marginHorizontal: 16,
    marginBottom: 24,
    maxWidth: 360,
    width: '90%' as any,
  },
  comingSoonEmoji: { alignItems: 'center' },
});

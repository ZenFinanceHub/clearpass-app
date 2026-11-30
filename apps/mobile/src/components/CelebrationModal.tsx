import React, { useEffect, useMemo, useRef } from 'react';
import {
  Animated,
  Dimensions,
  Easing,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { CelebrationEvent, CelebrationItem, CELEBRATION_CONFIGS } from '@/src/celebrations';
import { useReduceMotion } from '@/src/design/ThemeProvider';
import { Colors } from '@/src/constants/theme';
import { Pip, PipMood } from './Pip';

const PIP_MOODS: Partial<Record<CelebrationEvent, PipMood>> = {
  first_practice_complete: 'wave',
  streak_7_days:           'happy',
  streak_30_days:          'celebrate',
  '100_questions':         'happy',
  '500_questions':         'celebrate',
  first_mock_pass:         'celebrate',
  three_mocks_pass:        'celebrate',
  hazard_pass:             'happy',
  milestone_reached:       'happy',
  level_up:                'wave',
  test_ready:              'celebrate',
};

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('window');
const PIECE_COUNT = 30;

type PieceConfig = {
  id: number;
  x: number;
  size: number;
  color: string;
  isCircle: boolean;
  duration: number;
  delay: number;
};

// ── Confetti piece ─────────────────────────────────────────────────────────────

function ConfettiPiece({ cfg }: { cfg: PieceConfig }) {
  const fallAnim = useRef(new Animated.Value(0)).current;
  const spinAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    let fallLoop: Animated.CompositeAnimation;
    let spinLoop: Animated.CompositeAnimation;

    const tid = setTimeout(() => {
      fallAnim.setValue(0);
      spinAnim.setValue(0);

      fallLoop = Animated.loop(
        Animated.timing(fallAnim, {
          toValue: 1,
          duration: cfg.duration,
          easing: Easing.linear,
          useNativeDriver: true,
        }),
      );
      spinLoop = Animated.loop(
        Animated.timing(spinAnim, {
          toValue: 1,
          duration: 1100 + (cfg.id % 5) * 120,
          easing: Easing.linear,
          useNativeDriver: true,
        }),
      );
      fallLoop.start();
      spinLoop.start();
    }, cfg.delay);

    return () => {
      clearTimeout(tid);
      fallLoop?.stop();
      spinLoop?.stop();
    };
  }, []);

  const translateY = fallAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [-cfg.size - 10, SCREEN_H + 20],
  });
  const rotate = spinAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '360deg'],
  });

  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: 'absolute',
        left: cfg.x,
        top: 0,
        width: cfg.size,
        height: cfg.size,
        borderRadius: cfg.isCircle ? cfg.size / 2 : 2,
        backgroundColor: cfg.color,
        transform: [{ translateY }, { rotate }],
        zIndex: 1,
      }}
    />
  );
}

// ── Main modal ─────────────────────────────────────────────────────────────────

export function CelebrationModal({
  event,
  also = [],
  onDismiss,
  reduceMotion: reduceMotionProp,
}: {
  /** The lead event: its Pip mood, emoji, title and subtitle. */
  event: CelebrationEvent;
  /**
   * Everything else reached at the same moment (other events, achievements
   * unlocked by the same session), listed in this one modal instead of
   * queueing one modal each.
   */
  also?: CelebrationItem[];
  onDismiss: () => void;
  /**
   * Reduced Motion: no confetti, no Pip bounce, the button shown at once.
   * Omitted: useReduceMotion() (the OS setting, or with ui_v2 the in-app
   * toggle once set).
   */
  reduceMotion?: boolean;
}) {
  const appReduceMotion = useReduceMotion();
  const reduceMotion = reduceMotionProp ?? appReduceMotion;
  const config = CELEBRATION_CONFIGS[event];

  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  // Stable confetti pieces generated once
  const pieces = useMemo<PieceConfig[]>(() => {
    const colours = config.confettiColours;
    return Array.from({ length: PIECE_COUNT }, (_, i) => ({
      id: i,
      x: 4 + ((i * (SCREEN_W - 8)) / PIECE_COUNT) + (Math.sin(i * 2.7) * 14),
      size: 7 + ((i * 7) % 8),
      color: colours[i % colours.length],
      isCircle: i % 3 === 0,
      duration: 2200 + ((i * 113) % 900),
      delay: (i * 37) % 1000,
    }));
  }, []);

  // Pip bounce: 1 → 1.18 → 1, 3 iterations
  const bounceAnim = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (reduceMotion) return;
    Animated.loop(
      Animated.sequence([
        Animated.timing(bounceAnim, {
          toValue: 1.18,
          duration: 360,
          easing: Easing.out(Easing.back(2.5)),
          useNativeDriver: true,
        }),
        Animated.timing(bounceAnim, {
          toValue: 1.0,
          duration: 360,
          easing: Easing.in(Easing.back(1.5)),
          useNativeDriver: true,
        }),
      ]),
      { iterations: 3 },
    ).start();
  }, []);

  // Button fades in after 1 s
  const btnOpacity = useRef(new Animated.Value(reduceMotion ? 1 : 0)).current;
  useEffect(() => {
    if (reduceMotion) return;
    const tid = setTimeout(() => {
      Animated.timing(btnOpacity, { toValue: 1, duration: 450, useNativeDriver: true }).start();
    }, 1000);
    return () => clearTimeout(tid);
  }, []);

  // Auto-dismiss after 6 s
  useEffect(() => {
    const tid = setTimeout(() => onDismissRef.current(), 6000);
    return () => clearTimeout(tid);
  }, []);

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => onDismissRef.current()}>
      <View style={styles.backdrop}>
        {/* Confetti layer */}
        {!reduceMotion && (
          <View testID="celebration-confetti" pointerEvents="none" style={StyleSheet.absoluteFill}>
            {pieces.map(p => (
              <ConfettiPiece key={p.id} cfg={p} />
            ))}
          </View>
        )}

        {/* Card */}
        <View style={styles.card} testID="celebration-modal" accessibilityViewIsModal>
          <Animated.View style={{ transform: [{ scale: bounceAnim }] }}>
            <Pip size={88} mood={PIP_MOODS[event] ?? 'happy'} />
          </Animated.View>

          <Text style={styles.eventEmoji}>{config.emoji}</Text>
          <Text style={styles.title}>{config.title}</Text>
          <Text style={styles.subtitle}>{config.subtitle}</Text>

          {also.length > 0 && (
            <ScrollView
              testID="celebration-also"
              style={styles.alsoScroll}
              contentContainerStyle={styles.alsoList}
              accessibilityLabel={`Also unlocked: ${also.map(i => i.title).join(', ')}`}
            >
              <Text style={styles.alsoHeading}>{'Also unlocked'}</Text>
              {also.map(item => (
                <View key={item.key} testID="celebration-also-item" style={styles.alsoRow}>
                  <Text style={styles.alsoEmoji} importantForAccessibility="no">{item.emoji}</Text>
                  <Text style={styles.alsoTitle}>{item.title}</Text>
                </View>
              ))}
            </ScrollView>
          )}

          {config.xpBonus > 0 && (
            <View style={styles.xpBadge}>
              <Text style={styles.xpBadgeText}>{'+'}{config.xpBonus}{' XP'}</Text>
            </View>
          )}

          <Animated.View style={[styles.btnWrap, { opacity: btnOpacity }]}>
            <TouchableOpacity
              style={styles.dismissBtn}
              onPress={() => onDismissRef.current()}
              activeOpacity={0.85}
            >
              <Text style={styles.dismissBtnText}>{'Continue'}</Text>
            </TouchableOpacity>
          </Animated.View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.72)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },

  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    padding: 32,
    alignItems: 'center',
    width: '100%',
    maxWidth: 360,
    gap: 10,
    zIndex: 10,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.28,
    shadowRadius: 20,
    elevation: 16,
  },

  emoji: {
    fontSize: 80,
    lineHeight: 96,
    textAlign: 'center',
  },
  eventEmoji: {
    fontSize: 32,
    lineHeight: 38,
    textAlign: 'center',
    marginTop: -4,
  },

  title: {
    fontSize: 24,
    fontWeight: '900',
    color: '#111827',
    textAlign: 'center',
    letterSpacing: 0.3,
  },

  subtitle: {
    fontSize: 16,
    color: '#6B7280',
    textAlign: 'center',
    lineHeight: 22,
    fontWeight: '500',
  },

  alsoScroll: {
    width: '100%',
    maxHeight: 200,
    flexGrow: 0,
  },
  alsoList: {
    gap: 6,
    paddingVertical: 4,
  },
  alsoHeading: {
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.8,
    color: '#4B5563',
    textTransform: 'uppercase',
    textAlign: 'center',
  },
  alsoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#F9FAFB',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  alsoEmoji: {
    fontSize: 20,
  },
  alsoTitle: {
    flex: 1,
    fontSize: 15,
    fontWeight: '700',
    color: '#111827',
  },

  xpBadge: {
    backgroundColor: '#F0FDFA',
    borderRadius: 20,
    paddingHorizontal: 20,
    paddingVertical: 8,
    borderWidth: 1.5,
    borderColor: Colors.indigo,
    marginTop: 4,
  },
  xpBadgeText: {
    fontSize: 18,
    fontWeight: '800',
    color: Colors.indigo,
  },

  btnWrap: { width: '100%', marginTop: 8 },
  dismissBtn: {
    backgroundColor: Colors.indigo,
    borderRadius: 14,
    paddingVertical: 16,
    alignItems: 'center',
    width: '100%',
  },
  dismissBtnText: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '700',
  },
});

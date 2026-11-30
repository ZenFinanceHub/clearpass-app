import React, { useMemo, useRef } from 'react';
import { Animated, Image, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import * as Speech from 'expo-speech';
import { Question, isImageChoiceQuestion } from '@clearpass/core';
import { Colors } from '@/src/constants/theme';
import { useTheme } from '@/src/theme';

export const LABELS = ['A', 'B', 'C', 'D'];

export function AnswerOptions({
  question,
  selectedIndex,
  onSelect,
  disabled = false,
  isAnswered = false,
  highContrast = false,
  ttsEnabled = false,
  animateOnPress = false,
}: {
  question: Question;
  selectedIndex: number | null;
  onSelect: (index: number) => void;
  disabled?: boolean;
  isAnswered?: boolean;
  highContrast?: boolean;
  ttsEnabled?: boolean;
  animateOnPress?: boolean;
}) {
  const theme = useTheme();
  const styles = useMemo(() => ({ ...layout, ...StyleSheet.create(optionColors(theme)) }), [theme]);
  const imageChoice = isImageChoiceQuestion(question);
  const scales = useRef(question.options.map(() => new Animated.Value(1))).current;

  function handlePress(idx: number, optionLabel: string) {
    if (isAnswered) {
      if (ttsEnabled) {
        Speech.stop();
        Speech.speak(optionLabel, { language: 'en-GB' });
      }
      return;
    }
    if (animateOnPress) {
      Animated.sequence([
        Animated.timing(scales[idx], { toValue: 0.95, duration: 70, useNativeDriver: true }),
        Animated.spring(scales[idx], { toValue: 1, useNativeDriver: true, speed: 50, bounciness: 4 }),
      ]).start();
    }
    onSelect(idx);
  }

  return (
    <View style={imageChoice ? styles.imageGrid : styles.textList}>
      {question.options.map((option, idx) => {
        const isCorrect = idx === question.correctIndex;
        const isSelected = idx === selectedIndex;

        let cardStyle: object = styles.optionDefault;
        let badgeStyle: object = styles.badgeDefault;
        let textStyle: object = styles.optionTextDefault;
        let badgeTextStyle: object = styles.badgeTextDefault;

        if (isAnswered) {
          if (isCorrect) {
            cardStyle = styles.optionCorrect; badgeStyle = styles.badgeCorrect;
            textStyle = styles.optionTextCorrect; badgeTextStyle = styles.badgeTextColored;
          } else if (isSelected) {
            cardStyle = styles.optionWrong; badgeStyle = styles.badgeWrong;
            textStyle = styles.optionTextWrong; badgeTextStyle = styles.badgeTextColored;
          } else {
            cardStyle = styles.optionDimmed; textStyle = styles.optionTextDimmed;
          }
        } else if (isSelected) {
          // Pre-answer "selected" highlight — Mock Test's only state (it never
          // reveals correctness); the other 4 screens go straight from
          // unanswered to isAnswered=true in one tap, so they never render this.
          // Mock Test's original block escalated all three parts (card border/
          // background, badge fill, text weight+color), not just the card —
          // match that exactly, it's the same 3-part pattern as the reveal states.
          cardStyle = styles.optionSelected;
          badgeStyle = styles.badgeSelected;
          textStyle = styles.optionTextSelected;
          badgeTextStyle = styles.badgeTextSelected;
        }

        const isDisabled = disabled || (isAnswered && !ttsEnabled);
        const contrastBorder = highContrast || theme.highContrast
          ? { borderWidth: theme.strokes.control, borderColor: isAnswered ? undefined : theme.borderColor }
          : undefined;

        const badge = (
          <View style={[styles.badge, badgeStyle]}>
            <Text style={[styles.badgeText, badgeTextStyle]}>{LABELS[idx]}</Text>
          </View>
        );
        const textNode = (
          <Text
            style={[
              styles.optionText,
              textStyle,
              { fontSize: theme.fontSize(15), fontFamily: theme.fontFamily, letterSpacing: theme.letterSpacing },
            ]}
          >
            {option}
          </Text>
        );

        if (imageChoice) {
          return (
            <Animated.View key={idx} style={[styles.imageOptionWrap, { transform: [{ scale: scales[idx] }] }]}>
              <TouchableOpacity
                style={[styles.imageOption, cardStyle, contrastBorder]}
                onPress={() => handlePress(idx, option)}
                activeOpacity={isDisabled ? 1 : 0.75}
                disabled={isDisabled}
                accessibilityLabel={option}
                accessibilityRole="button"
              >
                {badge}
                <Image source={{ uri: question.optionImages![idx] }} style={styles.optionImage} resizeMode="contain" />
              </TouchableOpacity>
            </Animated.View>
          );
        }

        return (
          <Animated.View key={idx} style={{ transform: [{ scale: scales[idx] }] }}>
            <TouchableOpacity
              style={[styles.textOption, cardStyle, contrastBorder]}
              onPress={() => handlePress(idx, option)}
              activeOpacity={isDisabled ? 1 : 0.75}
              disabled={isDisabled}
            >
              {badge}
              {textNode}
            </TouchableOpacity>
          </Animated.View>
        );
      })}
    </View>
  );
}

/**
 * Option colours (UX-R items 3 and 6). Light mode keeps the existing look
 * except where it failed WCAG AA (green/red answer text and badges, the
 * dimmed options after answering, the grey letter badges). Dark Mode and High
 * Contrast take the ClearPass 2.0 tokens instead of white cards.
 */
function optionColors(theme: ReturnType<typeof useTheme>) {
  const C = theme.colors;
  const plainLight = !theme.isDark && !theme.highContrast;
  const onStatus = theme.isDark ? C.bg.canvas : '#FFFFFF';
  return {
    optionDefault:  { backgroundColor: theme.cardColor, borderColor: plainLight ? Colors.border : C.border.default },
    optionSelected: { backgroundColor: plainLight ? Colors.indigoBg : C.bg.brandSubtle, borderColor: C.brand.primary, borderWidth: 2 },
    optionCorrect:  { backgroundColor: C.status.successBg, borderColor: plainLight ? Colors.emerald : C.status.success, borderWidth: 2 },
    optionWrong:    { backgroundColor: C.status.errorBg, borderColor: plainLight ? Colors.red : C.status.error, borderWidth: 2 },
    optionDimmed:   { backgroundColor: theme.cardColor, borderColor: plainLight ? Colors.border : C.border.default },
    badgeDefault:   { backgroundColor: plainLight ? Colors.surfaceGray : C.bg.subtle },
    badgeSelected:  { backgroundColor: C.brand.primary },
    badgeCorrect:   { backgroundColor: C.status.success },
    badgeWrong:     { backgroundColor: C.status.error },
    badgeTextDefault: { color: C.text.secondaryOnTint },
    badgeTextColored: { color: onStatus },
    badgeTextSelected: { color: C.text.onPrimary },
    optionTextDefault: { color: C.text.primary },
    optionTextSelected: { color: C.text.primary, fontWeight: '600' as const },
    optionTextCorrect: { color: C.status.success, fontWeight: '600' as const },
    optionTextWrong:   { color: C.status.error, fontWeight: '600' as const },
    optionTextDimmed:  { color: C.text.secondary },
  };
}

const layout = StyleSheet.create({
  textList: { gap: 10 },
  imageGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between' },
  imageOptionWrap: { width: '48%' },
  textOption: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    borderRadius: 16, borderWidth: 1, padding: 14,
  },
  imageOption: {
    width: '100%', borderRadius: 16, borderWidth: 1, padding: 8, alignItems: 'center',
  },
  optionImage: { width: '100%', height: 110, marginTop: 6 },
  badge: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  badgeText: { fontSize: 13, fontWeight: '800' },
  optionText: { flex: 1, lineHeight: 22 },
});

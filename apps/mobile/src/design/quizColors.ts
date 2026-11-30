/**
 * Colours for the legacy question screens (practice question/explanation,
 * Speed Round, Weak Spots, Battle, mock test and mock review), UX-R items 3
 * and 6. Pure, so plain Node can test it (scripts/lib/highContrastTokens.test.mjs).
 *
 * Light mode keeps the existing look, except the pairs that failed WCAG AA
 * (emerald / red titles on their tints). Dark Mode and High Contrast take the
 * ClearPass 2.0 tokens: the old screens hard-coded white question cards, so
 * Dark Mode's white question text was invisible.
 */
import type { LegacyThemeColors } from './legacyTheme.ts';

export interface QuizColors {
  progressLabel: string;
  progressPct: string;
  progressTrack: string;
  progressFill: string;
  card: string;
  cardBorder: string;
  cardAccent: string;
  chipBg: string;
  mutedText: string;
  successBg: string;
  successAccent: string;
  successTitle: string;
  successBody: string;
  errorBg: string;
  errorAccent: string;
  errorTitle: string;
  errorBody: string;
  hairline: number;
}

export function quizColors(theme: Pick<LegacyThemeColors, 'isDark' | 'cardColor' | 'colors' | 'strokes'> & { highContrast: boolean }): QuizColors {
  const C = theme.colors;
  const plainLight = !theme.isDark && !theme.highContrast;
  return {
    progressLabel: plainLight ? '#6B7280' : C.text.secondary,
    progressPct: C.text.link,
    progressTrack: plainLight ? '#F3F4F6' : C.chart.track,
    progressFill: C.chart.fill,
    card: theme.cardColor,
    cardBorder: plainLight ? '#E5E7EB' : C.border.default,
    cardAccent: C.brand.primary,
    chipBg: plainLight ? '#F3F4F6' : C.bg.subtle,
    mutedText: plainLight ? '#6B7280' : C.text.secondary,
    successBg: C.status.successBg,
    successAccent: plainLight ? '#10B981' : C.status.success,
    // Was #10B981 on #D1FAE5 (2.2:1).
    successTitle: C.status.success,
    successBody: plainLight ? '#065F46' : C.text.primary,
    errorBg: C.status.errorBg,
    errorAccent: plainLight ? '#EF4444' : C.status.error,
    // Was #EF4444 on #FEE2E2 (3.1:1).
    errorTitle: C.status.error,
    errorBody: plainLight ? '#991B1B' : C.text.primary,
    hairline: theme.highContrast ? theme.strokes.hairline : 0.5,
  };
}

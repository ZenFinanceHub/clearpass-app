/**
 * Colour resolution for the legacy `useTheme()` (src/theme.ts), which still
 * drives most screens. Pure, so plain Node can test it
 * (scripts/lib/highContrastTokens.test.mjs).
 *
 * Without High Contrast the values are exactly the ones the legacy hook has
 * always returned, so the flag-off look is unchanged. With High Contrast they
 * come from the ClearPass 2.0 tokens (buildColorTokens), so a legacy screen
 * and a ui_v2 screen get the same strong palette.
 *
 * `colors` is the full token set for the same settings: legacy screens use
 * it in place of hard-coded hex values (card surfaces, tints, status text),
 * which is what keeps them legible in Dark Mode and High Contrast.
 */
import { buildColorTokens, buildStrokes, type ColorTokens, type StrokeTokens } from './tokens.ts';

export interface LegacyThemeSettings {
  darkMode: boolean;
  highContrast: boolean;
  creamBackground: boolean;
}

export interface LegacyThemeColors {
  isDark: boolean;
  backgroundColor: string;
  cardColor: string;
  textColor: string;
  subTextColor: string;
  borderColor: string;
  primaryColor: string;
  colors: ColorTokens;
  strokes: StrokeTokens;
}

// Legacy brand colours (src/constants/theme.ts Colors.indigo / indigoDark).
const INDIGO = '#4F46E5';
const INDIGO_DARK = '#818CF8';

export function legacyThemeColors({ darkMode, highContrast, creamBackground }: LegacyThemeSettings): LegacyThemeColors {
  const colors = buildColorTokens({ scheme: darkMode ? 'dark' : 'light', highContrast, cream: creamBackground });
  const strokes = buildStrokes(highContrast);
  if (highContrast) {
    return {
      isDark: darkMode,
      backgroundColor: colors.bg.canvas,
      cardColor: colors.bg.card,
      textColor: colors.text.primary,
      subTextColor: colors.text.secondary,
      borderColor: colors.border.default,
      primaryColor: colors.brand.primary,
      colors,
      strokes,
    };
  }
  if (darkMode) {
    return {
      isDark: true,
      backgroundColor: '#0A0A0F',
      cardColor: '#1F2937',
      textColor: '#FFFFFF',
      // #9CA3AF is 7.4:1 on the canvas but 4.39 on #1F2937 cards: use the
      // token secondary (#D1D5DB, 11.8 / 9.96) so card captions pass AA.
      subTextColor: colors.text.secondary,
      borderColor: '#1F2937',
      primaryColor: INDIGO_DARK,
      colors,
      strokes,
    };
  }
  return {
    isDark: false,
    backgroundColor: creamBackground ? '#FFFBF0' : '#F7F8FA',
    cardColor: '#FFFFFF',
    textColor: '#111827',
    subTextColor: '#6B7280',
    borderColor: '#E5E7EB',
    primaryColor: INDIGO,
    colors,
    strokes,
  };
}

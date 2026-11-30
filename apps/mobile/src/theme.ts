import { useMemo } from 'react';
import { useAccessibility } from './AccessibilityContext';
import { legacyThemeColors } from './design/legacyTheme';
export { Colors, Typography, Radii } from './constants/theme';
// ClearPass 2.0 (ui_v2) theme. The legacy `useTheme` below keeps driving every
// existing screen; new and migrated screens use `useDesignTheme`.
export { useDesignTheme, DesignThemeProvider } from './design';

/**
 * Legacy theme hook. Colours come from src/design/legacyTheme.ts: unchanged
 * without High Contrast, ClearPass 2.0 High Contrast tokens with it. `colors`
 * (the full token set) and `strokes` replace hard-coded hex values and
 * border widths in legacy screens.
 */
export function useTheme() {
  const { settings } = useAccessibility();
  const { creamBackground: bg, highContrast: hc, largeText: lt, wordSpacing: ws, dyslexiaFont: df, darkMode: dm } = settings;

  return useMemo(() => ({
    highContrast: hc,
    fontFamily: df ? 'OpenDyslexic-Regular' : undefined,
    fontSize: (base: number) => base * (lt ? 1.2 : 1),
    letterSpacing: ws ? 1.5 : 0,
    lineHeight: (base: number) => base * (lt ? 1.2 : 1) * (ws ? 1.5 : 1),
    ...legacyThemeColors({ darkMode: dm, highContrast: hc, creamBackground: bg }),
  }), [bg, hc, lt, ws, df, dm]);
}

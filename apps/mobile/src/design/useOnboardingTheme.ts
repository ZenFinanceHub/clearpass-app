import { useMemo } from 'react';
import { useTheme } from '@/src/theme';
import { uiV2 } from '@/src/uiFlags';
import { useReduceMotion } from './ThemeProvider';
import { onboardingPalette, type OnboardingPalette } from './onboardingPalette';

export interface OnboardingTheme {
  p: OnboardingPalette;
  /** Large Text aware font size. */
  fs: (base: number) => number;
  /** OpenDyslexic when the Dyslexia Font setting is on. */
  fontFamily: string | undefined;
  letterSpacing: number;
  reduceMotion: boolean;
  hairline: number;
  isDark: boolean;
}

/** Theme for the onboarding journey (see onboardingPalette.ts). */
export function useOnboardingTheme(legacyDarkScreen = false): OnboardingTheme {
  const theme = useTheme();
  const reduceMotion = useReduceMotion();
  return useMemo(() => {
    const p = onboardingPalette({ colors: theme.colors, highContrast: theme.highContrast, legacyDarkScreen, uiV2 });
    return {
      p,
      fs: theme.fontSize,
      fontFamily: theme.fontFamily,
      letterSpacing: theme.letterSpacing,
      reduceMotion,
      hairline: theme.strokes.hairline,
      isDark: p.bg === '#0A0A0F' || theme.isDark || (theme.highContrast && theme.colors.scheme === 'dark'),
    };
  }, [theme, reduceMotion, legacyDarkScreen]);
}

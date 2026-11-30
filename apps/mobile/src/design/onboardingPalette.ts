/**
 * Onboarding journey colours (UX-R item 10): welcome slides, account type,
 * test date and reminders. Pure, so plain Node can test it
 * (scripts/lib/highContrastTokens.test.mjs).
 *
 * The journey used to switch theme half-way: light slides and account-type
 * screen, then a hard-coded dark, purple test-date / reminders pair that
 * ignored Dark Mode, High Contrast and Cream. Every screen now takes the same
 * ClearPass 2.0 tokens, so it follows the learner's settings throughout.
 *
 * Flag-off exception: with ui_v2 off, test date and reminders keep their
 * existing dark look (a redesign belongs behind the flag), with only the
 * failing contrasts fixed; High Contrast still switches them to the tokens.
 */
import type { ColorTokens } from './tokens.ts';

export interface OnboardingPalette {
  bg: string;
  card: string;
  border: string;
  inputBorder: string;
  text: string;
  textSecondary: string;
  link: string;
  brand: string;
  primary: string;
  onPrimary: string;
  error: string;
  placeholder: string;
  dot: string;
  overlay: string;
}

export function onboardingPalette(opts: {
  colors: ColorTokens;
  highContrast: boolean;
  /** The screen's pre-UX-R look was the dark purple one (test date, reminders). */
  legacyDarkScreen: boolean;
  uiV2: boolean;
}): OnboardingPalette {
  const { colors: C, highContrast, legacyDarkScreen, uiV2 } = opts;
  if (legacyDarkScreen && !uiV2 && !highContrast) {
    return {
      bg: '#0A0A0F',
      card: '#13131A',
      border: '#1F1F2E',
      inputBorder: '#4B5563',
      text: '#F1F0FF',
      // Were #6B7280 (4.08:1) and #4B5563 (2.61:1) on #0A0A0F.
      textSecondary: '#9CA3AF',
      link: '#9CA3AF',
      brand: '#A78BFA',
      primary: '#7B5EA7',
      onPrimary: '#FFFFFF',
      error: '#F87171',
      // Was #374151 on #13131A (1.9:1).
      placeholder: '#9CA3AF',
      dot: '#374151',
      overlay: 'rgba(0,0,0,0.6)',
    };
  }
  const plainLight = C.scheme === 'light' && !highContrast;
  return {
    bg: C.bg.canvas,
    card: C.bg.card,
    border: C.border.default,
    // Inputs need a 3:1 outline (WCAG 1.4.11).
    inputBorder: highContrast ? C.border.strong : C.brand.primary,
    text: C.text.primary,
    textSecondary: C.text.secondary,
    link: C.text.link,
    brand: C.text.brand,
    primary: C.brand.primary,
    onPrimary: C.text.onPrimary,
    error: C.status.error,
    placeholder: C.text.secondary,
    dot: plainLight ? '#E5E7EB' : C.border.strong,
    overlay: 'rgba(0,0,0,0.6)',
  };
}

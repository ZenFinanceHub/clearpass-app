import React, { useEffect, useState } from 'react';
import {
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { setOnboardingComplete, savePendingTestDate } from '@/src/storage';
import { useOnboardingTheme } from '@/src/design/useOnboardingTheme';
import { Pip, PipMood } from '@/src/components/Pip';
import { logFunnelEvent, type OnboardingStep } from '@/src/funnel';
import { validateTestDateInput } from '@/src/testDateRules';
import { getAnalyticsConsent } from '@/src/analyticsConsent';

type Slide = {
  key: OnboardingStep;
  mood: PipMood;
  title: string;
  subtitle: string;
  isDateSlide?: boolean;
};

const SLIDES: Slide[] = [
  {
    key: 'welcome',
    mood: 'wave',
    title: 'Welcome to ClearPass',
    subtitle: 'Pass your theory test. First time.',
  },
  {
    key: 'practice',
    mood: 'teaching',
    title: 'Practice smarter',
    subtitle: '700+ questions, adaptive to your weak spots. The more you use it, the more it personalises to you.',
  },
  {
    key: 'progress',
    mood: 'streak',
    title: 'Track your progress',
    subtitle: 'Mock tests, a readiness estimate, topic badges and streaks. See how close you are to test ready.',
  },
  {
    key: 'date',
    mood: 'curious',
    title: 'Set your test date',
    subtitle: 'When is your theory test? We will build a personalised study plan.',
    isDateSlide: true,
  },
];

async function finish(testDateIso: string | null) {
  await setOnboardingComplete();
  if (testDateIso) await savePendingTestDate(testDateIso);
  // Ask about optional analytics once, before sign-up, unless already decided.
  const decided = await getAnalyticsConsent();
  router.replace(decided ? '/auth/signup' : ('/analytics-consent' as never));
}

export default function OnboardingScreen() {
  const [activeIndex, setActiveIndex] = useState(0);
  const [dateInput, setDateInput]     = useState('');
  const [dateError, setDateError]     = useState('');
  const isLast = activeIndex === SLIDES.length - 1;
  const slide  = SLIDES[activeIndex];
  const insets = useSafeAreaInsets();
  const { p, fs, fontFamily, letterSpacing, hairline } = useOnboardingTheme();
  const font = { fontFamily, letterSpacing };

  useEffect(() => { logFunnelEvent('onboarding_started'); }, []);
  useEffect(() => { logFunnelEvent('onboarding_step_viewed', { step: slide.key }); }, [slide.key]);

  function handleNext() {
    if (isLast) {
      // D25: the same validation as /auth/testdate (testDateRules): a real
      // date, not in the past, at most two years ahead. Blank = no date yet.
      if (!dateInput.trim()) { void finish(null); return; }
      const checked = validateTestDateInput(dateInput, new Date(), 'tap "Skip for now"');
      if (checked.error !== null) { setDateError(checked.error); return; }
      void finish(checked.iso);
      return;
    }
    setActiveIndex((i) => i + 1);
  }

  return (
    <View style={[styles.container, { backgroundColor: p.bg }]}>
      {/* Current slide */}
      <View style={styles.slide}>
        <Pip size={110} mood={slide.mood} />
        <Text style={[styles.title, font, { color: p.text, fontSize: fs(30), lineHeight: fs(36) }]} accessibilityRole="header">{slide.title}</Text>
        <Text style={[styles.subtitle, font, { color: p.textSecondary, fontSize: fs(16), lineHeight: fs(24) }]}>{slide.subtitle}</Text>

        {slide.isDateSlide && (
          <View style={styles.dateBlock}>
            <TextInput
              style={[styles.dateInput, font, { backgroundColor: p.card, borderColor: dateError.length > 0 ? p.error : p.inputBorder, borderWidth: Math.max(1.5, hairline), color: p.text, fontSize: fs(20) }]}
              value={dateInput}
              onChangeText={(t) => { setDateInput(t); setDateError(''); }}
              placeholder="DD/MM/YYYY"
              placeholderTextColor={p.placeholder}
              keyboardType="numbers-and-punctuation"
              maxLength={10}
            />
            {dateError.length > 0 && (
              <Text style={[styles.dateError, font, { color: p.error, fontSize: fs(13) }]}>{dateError}</Text>
            )}
          </View>
        )}
      </View>

      {/* Pagination dots */}
      <View style={styles.dots}>
        {SLIDES.map((_, i) => (
          <View key={i} style={[styles.dot, { backgroundColor: p.dot }, i === activeIndex && [styles.dotActive, { backgroundColor: p.primary }]]} />
        ))}
      </View>

      {/* Footer */}
      <View style={[styles.footer, { paddingBottom: 48 + insets.bottom }]}>
        <TouchableOpacity style={[styles.nextBtn, { backgroundColor: p.primary }]} onPress={handleNext} activeOpacity={0.85} accessibilityRole="button">
          <Text style={[styles.nextBtnText, font, { color: p.onPrimary, fontSize: fs(17) }]}>
            {isLast ? (dateInput.trim() ? "Let's Go" : "Let's Go") : 'Next'}
          </Text>
        </TouchableOpacity>

        {isLast && (
          <TouchableOpacity
            style={styles.skipBtn}
            onPress={() => void finish(null)}
            activeOpacity={0.7}
          >
            <Text style={[styles.skipText, font, { color: p.textSecondary, fontSize: fs(14) }]}>{'Skip for now'}</Text>
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },

  slide: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 40,
    gap: 20,
  },
  title:    { fontSize: 30, fontWeight: '900', textAlign: 'center', letterSpacing: 0.5 },
  subtitle: { fontSize: 16, textAlign: 'center', lineHeight: 24 },

  dateBlock: { width: '100%', gap: 6 },
  dateInput: {
    borderRadius: 14,
    padding: 16,
    fontSize: 20,
    fontWeight: '600',
    letterSpacing: 2,
    textAlign: 'center',
  },
  dateError: { fontSize: 13, textAlign: 'center' },

  dots: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 8,
    paddingBottom: 24,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  dotActive: {
    width: 24,
  },

  footer: {
    paddingHorizontal: 24,
    gap: 12,
  },
  nextBtn: {
    borderRadius: 14,
    paddingVertical: 18,
    alignItems: 'center',
  },
  nextBtnText: { fontSize: 17, fontWeight: '700' },
  skipBtn: { alignItems: 'center', paddingVertical: 8 },
  skipText: { fontSize: 14, fontWeight: '600' },
});

import React, { useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useOnboardingTheme } from '@/src/design/useOnboardingTheme';
import { setAnalyticsConsent } from '@/src/analyticsConsent';

/**
 * Onboarding choice about optional usage analytics. Neutral wording, nothing
 * pre-selected, and the two answers are identical in size, weight and
 * emphasis. Both continue to the same next screen; refusing changes nothing
 * else in the app. The choice can be changed later in Settings.
 */
export default function AnalyticsConsentScreen() {
  const insets = useSafeAreaInsets();
  const { p, fs, fontFamily, letterSpacing, hairline } = useOnboardingTheme();
  const font = { fontFamily, letterSpacing };
  const [busy, setBusy] = useState(false);

  async function choose(choice: 'granted' | 'denied') {
    if (busy) return;
    setBusy(true);
    await setAnalyticsConsent(choice);
    router.replace('/auth/signup');
  }

  const choiceStyle = [styles.choice, { backgroundColor: p.card, borderColor: p.primary, borderWidth: Math.max(2, hairline) }];
  const choiceText = [styles.choiceText, font, { color: p.text, fontSize: fs(17) }];

  return (
    <View style={[styles.container, { backgroundColor: p.bg }]} testID="analytics-consent">
      <View style={styles.body}>
        <Text style={[styles.title, font, { color: p.text, fontSize: fs(26), lineHeight: fs(32) }]} accessibilityRole="header">
          {'Usage analytics'}
        </Text>
        <Text style={[styles.text, font, { color: p.textSecondary, fontSize: fs(16), lineHeight: fs(24) }]}>
          {'We can record simple usage events, such as which features are opened or that a practice session was finished. They are linked to your account, or to a random identifier stored on this device before you sign up.'}
        </Text>
        <Text style={[styles.text, font, { color: p.textSecondary, fontSize: fs(16), lineHeight: fs(24) }]}>
          {'We never record your name, email, answers, what you ask Pip, your location or payment details, and we do not use this for advertising.'}
        </Text>
        <Text style={[styles.text, font, { color: p.textSecondary, fontSize: fs(16), lineHeight: fs(24) }]}>
          {'This is optional. ClearPass works the same either way, and you can change your choice at any time in Settings.'}
        </Text>
      </View>

      <View style={[styles.footer, { paddingBottom: 32 + insets.bottom }]}>
        <TouchableOpacity
          style={choiceStyle}
          onPress={() => void choose('granted')}
          activeOpacity={0.85}
          accessibilityRole="button"
          testID="analytics-consent-allow"
        >
          <Text style={choiceText}>{'Allow usage analytics'}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={choiceStyle}
          onPress={() => void choose('denied')}
          activeOpacity={0.85}
          accessibilityRole="button"
          testID="analytics-consent-deny"
        >
          <Text style={choiceText}>{'No thanks'}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  body: { flex: 1, justifyContent: 'center', paddingHorizontal: 32, gap: 16 },
  title: { fontWeight: '900', textAlign: 'center' },
  text: { textAlign: 'center' },
  footer: { paddingHorizontal: 24, gap: 12 },
  choice: { borderRadius: 14, paddingVertical: 18, alignItems: 'center' },
  choiceText: { fontWeight: '700' },
});

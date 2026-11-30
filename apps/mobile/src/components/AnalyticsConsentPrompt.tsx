import React, { useEffect, useState } from 'react';
import { Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { markAnalyticsPrompted, setAnalyticsConsent, useAnalyticsConsent, wasAnalyticsPrompted } from '@/src/analyticsConsent';
import { shouldPromptExistingUser } from '@/src/analyticsEvents';

/**
 * One-time, neutral prompt for people who finished onboarding before the
 * analytics choice existed. Same wording and equal buttons as onboarding.
 * "Decide later" (or closing) leaves analytics OFF and the prompt is not shown
 * again; the choice stays available in Settings. Nothing is recorded or
 * stored for analytics until "Allow".
 */
export function AnalyticsConsentPrompt() {
  const [consent] = useAnalyticsConsent();
  const [prompted, setPrompted] = useState<boolean | undefined>(undefined);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let live = true;
    void wasAnalyticsPrompted().then((p) => { if (live) setPrompted(p); });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (shouldPromptExistingUser(consent, prompted)) {
      setOpen(true);
      void markAnalyticsPrompted(); // one-time: whatever happens next, do not ask again
    }
  }, [consent, prompted]);

  async function choose(choice: 'granted' | 'denied') {
    setOpen(false);
    await setAnalyticsConsent(choice);
  }

  if (!open) return null;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => setOpen(false)}>
      <View style={styles.backdrop}>
        <View style={styles.card} testID="analytics-prompt" accessibilityViewIsModal>
          <Text style={styles.title} accessibilityRole="header">{'Usage analytics'}</Text>
          <Text style={styles.text}>
            {'We can record simple usage events, such as which features are opened or that a practice session was finished. They are linked to your account. We never record your name, email, answers, what you ask Pip, your location or payment details, and we do not use this for advertising.'}
          </Text>
          <Text style={styles.text}>
            {'This is optional. ClearPass works the same either way, and you can change your choice at any time in Settings.'}
          </Text>
          <TouchableOpacity style={styles.choice} onPress={() => void choose('granted')} accessibilityRole="button" testID="analytics-prompt-allow">
            <Text style={styles.choiceText}>{'Allow usage analytics'}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.choice} onPress={() => void choose('denied')} accessibilityRole="button" testID="analytics-prompt-deny">
            <Text style={styles.choiceText}>{'No thanks'}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.later} onPress={() => setOpen(false)} accessibilityRole="button" testID="analytics-prompt-later">
            <Text style={styles.laterText}>{'Decide later'}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'center', padding: 24 },
  card: { width: '100%', maxWidth: 420, backgroundColor: '#FFFFFF', borderRadius: 18, padding: 22, gap: 12 },
  title: { fontSize: 22, fontWeight: '800', color: '#111827', textAlign: 'center' },
  text: { fontSize: 15, lineHeight: 22, color: '#374151', textAlign: 'center' },
  choice: { borderRadius: 14, paddingVertical: 16, alignItems: 'center', borderWidth: 2, borderColor: '#4F46E5', backgroundColor: '#FFFFFF' },
  choiceText: { fontSize: 16, fontWeight: '700', color: '#111827' },
  later: { alignItems: 'center', paddingVertical: 8 },
  laterText: { fontSize: 14, fontWeight: '600', color: '#6B7280' },
});

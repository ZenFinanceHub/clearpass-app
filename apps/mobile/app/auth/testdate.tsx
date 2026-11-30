import React, { useEffect, useMemo, useState } from 'react';
import { logFunnelEvent } from '@/src/funnel';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { supabase } from '@/src/supabase';
import { loadUserProgress, saveUserProgress } from '@/src/storage';
import { parseDdMmYyyy, testDateError } from '@/src/testDateRules';
import { useOnboardingTheme, type OnboardingTheme } from '@/src/design/useOnboardingTheme';

// Inserts '/' immediately after the 2nd and 4th digit, as they're typed —
// '12' becomes '12/' the instant the 2nd digit lands, not on the next one.
function insertDateSeparators(digits: string): string {
  if (digits.length < 2) return digits;
  if (digits.length === 2) return `${digits}/`;
  if (digits.length < 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  if (digits.length === 4) return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/`;
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4, 8)}`;
}

// Formats free-typed or pasted text into DD/MM/YYYY as the user goes.
// Stripping to digits and rebuilding from scratch handles paste and stray
// slashes the same way as normal typing — there's only one code path.
//
// The one thing that needs special handling is backspacing onto an
// auto-inserted separator: raw text gets shorter, but the digit count
// doesn't change (the deleted character was '/', not a digit), so without
// this check the separator would just get reinserted and backspace would
// look like it did nothing. Detecting that case and dropping one more
// digit makes a single backspace at a separator boundary remove the digit
// before it, instead of requiring two presses.
//
// This re-derives the whole field from its digit stream rather than
// tracking cursor position, so a multi-character deletion spanning a
// separator in the middle of a filled field re-chunks whatever digits
// remain left-to-right rather than preserving field boundaries — an
// accepted limitation of a lightweight formatter, not a full masked-input
// implementation.
function formatDateInput(raw: string, previousFormatted: string): string {
  let digits = raw.replace(/\D/g, '').slice(0, 8);
  const previousDigits = previousFormatted.replace(/\D/g, '');
  if (raw.length < previousFormatted.length && digits.length === previousDigits.length && digits.length > 0) {
    digits = digits.slice(0, -1);
  }
  return insertDateSeparators(digits);
}

async function saveTestDate(isoDate: string) {
  const { data: { user } } = await supabase.auth.getUser();
  if (user) {
    await supabase.from('profiles').upsert({ id: user.id, test_date: isoDate });
  }
  const progress = await loadUserProgress();
  if (progress) {
    await saveUserProgress({ ...progress, testDate: isoDate });
  }
}

// Phones go on to the reminders step; web has no push notifications.
function finishOnboarding() {
  router.replace(Platform.OS === 'web' ? '/(tabs)/home' : ('/auth/reminders' as any));
}

export default function TestDateScreen() {
  const params = useLocalSearchParams<{ pendingInstructor?: string }>();
  const styles = useStyles(true);
  const { reduceMotion } = useOnboardingTheme(true);
  const [dateInput, setDateInput] = useState('');
  const [error, setError]         = useState('');
  const [saving, setSaving]       = useState(false);
  // React Native Web's Alert.alert is a no-op (react-native-web ships an
  // empty static alert() stub), so this needs a real cross-platform modal
  // rather than Alert — matching the existing custom-Modal pattern used
  // for code entry elsewhere (e.g. linked-instructors.tsx), which does
  // render correctly on web.
  const [showPendingModal, setShowPendingModal] = useState(false);

  useEffect(() => {
    logFunnelEvent('onboarding_step_viewed', { step: 'test_date' });
    if (params.pendingInstructor === '1') setShowPendingModal(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleSave() {
    const parsed = parseDdMmYyyy(dateInput.trim());
    if (!parsed) { setError('Enter a valid date in DD/MM/YYYY format'); return; }
    const rangeError = testDateError(parsed, new Date());
    if (rangeError) { setError(rangeError); return; }
    setSaving(true);
    try {
      await saveTestDate(parsed);
      logFunnelEvent('onboarding_completed', { testDate: true });
      finishOnboarding();
    } catch {
      setError('Could not save date. Continuing anyway...');
      setTimeout(finishOnboarding, 1200);
    } finally {
      setSaving(false);
    }
  }

  function handleSkip() {
    logFunnelEvent('onboarding_completed', { testDate: false });
    finishOnboarding();
  }

  return (
    <KeyboardAvoidingView style={styles.container} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.inner} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <Text style={styles.emoji}>{'📅'}</Text>
        <Text style={styles.title}>{'When is your theory test?'}</Text>
        <Text style={styles.subtitle}>{"Your booked test date. We'll help you prepare in time"}</Text>

        <View style={styles.form}>
          <TextInput
            style={styles.input}
            value={dateInput}
            onChangeText={(t) => { setDateInput(formatDateInput(t, dateInput)); setError(''); }}
            placeholder="DD/MM/YYYY"
            placeholderTextColor={styles.placeholder.color}
            keyboardType="number-pad"
            maxLength={10}
          />
          {error.length > 0 && <Text style={styles.errorText}>{error}</Text>}

          <TouchableOpacity
            style={[styles.saveBtn, saving && styles.saveBtnDisabled]}
            onPress={() => void handleSave()}
            disabled={saving}
            activeOpacity={0.85}
          >
            <Text style={styles.saveBtnText}>{'Save & Start Learning'}</Text>
          </TouchableOpacity>
        </View>

        <TouchableOpacity style={styles.skipLink} onPress={handleSkip} activeOpacity={0.7}>
          <Text style={styles.skipText}>{"I don't have a date yet"}</Text>
        </TouchableOpacity>
      </ScrollView>

      <Modal visible={showPendingModal} transparent animationType={reduceMotion ? 'none' : 'fade'} onRequestClose={() => setShowPendingModal(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>{'Instructor request pending'}</Text>
            <Text style={styles.modalBody}>
              {'An instructor has requested to view your progress. Approve or decline it from Linked Instructors.'}
            </Text>
            <TouchableOpacity
              style={styles.modalPrimaryBtn}
              onPress={() => { setShowPendingModal(false); router.push('/linked-instructors' as any); }}
              activeOpacity={0.85}
            >
              <Text style={styles.modalPrimaryBtnText}>{'Review now'}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.modalCancelBtn}
              onPress={() => setShowPendingModal(false)}
              activeOpacity={0.85}
            >
              <Text style={styles.modalCancelText}>{'Later'}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

/** UX-R item 10: one onboarding theme (Dark Mode, High Contrast, Cream, Large Text, Dyslexia Font). */
function useStyles(legacyDarkScreen: boolean) {
  const t = useOnboardingTheme(legacyDarkScreen);
  return useMemo(() => makeStyles(t), [t]);
}

function makeStyles({ p, fs, fontFamily, letterSpacing, hairline }: OnboardingTheme) {
  const f = { fontFamily, letterSpacing };
  return StyleSheet.create({
  placeholder: { color: p.placeholder },
  container: { flex: 1, backgroundColor: p.bg },
  inner: {
    flexGrow: 1,
    paddingHorizontal: 28,
    paddingTop: 100,
    paddingBottom: 48,
    alignItems: 'center',
  },

  emoji: { fontSize: 64, marginBottom: 20 },
  title: { ...f, fontSize: fs(26), fontWeight: '900', color: p.text, textAlign: 'center', marginBottom: 8 },
  subtitle: { ...f, fontSize: fs(15), color: p.textSecondary, textAlign: 'center', marginBottom: 40, lineHeight: fs(22) },

  form: { width: '100%', gap: 12, marginBottom: 20 },
  input: {
    backgroundColor: p.card,
    borderWidth: Math.max(1.5, hairline),
    borderColor: p.inputBorder,
    borderRadius: 12,
    padding: 14,
    color: p.text,
    fontSize: fs(18),
    fontWeight: '600',
    letterSpacing: 2,
    textAlign: 'center',
    fontFamily,
  },
  errorText: { ...f, fontSize: fs(13), color: p.error, textAlign: 'center' },
  saveBtn: {
    backgroundColor: p.primary,
    borderRadius: 14,
    paddingVertical: 16,
    alignItems: 'center',
    marginTop: 8,
  },
  saveBtnDisabled: { opacity: 0.6 },
  saveBtnText: { ...f, color: p.onPrimary, fontSize: fs(16), fontWeight: '700' },

  skipLink: { paddingVertical: 12 },
  skipText: { ...f, fontSize: fs(14), color: p.link, textDecorationLine: 'underline' },

  modalOverlay: { flex: 1, backgroundColor: p.overlay, alignItems: 'center', justifyContent: 'center', padding: 24 },
  modalCard: { width: '100%', maxWidth: 360, backgroundColor: p.card, borderRadius: 16, padding: 20, gap: 12, borderWidth: hairline, borderColor: p.border },
  modalTitle: { ...f, fontSize: fs(17), fontWeight: '800', color: p.text },
  modalBody: { ...f, fontSize: fs(14), color: p.textSecondary, lineHeight: fs(20) },
  modalPrimaryBtn: { backgroundColor: p.primary, borderRadius: 12, paddingVertical: 14, alignItems: 'center' },
  modalPrimaryBtnText: { ...f, color: p.onPrimary, fontSize: fs(15), fontWeight: '700' },
  modalCancelBtn: { alignItems: 'center', paddingVertical: 10 },
  modalCancelText: { ...f, fontSize: fs(14), fontWeight: '600', color: p.link },
  });
}

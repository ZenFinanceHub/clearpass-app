import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { router } from 'expo-router';
import { supabase } from '@/src/supabase';
import { useOnboardingTheme, type OnboardingTheme } from '@/src/design/useOnboardingTheme';
import { generateInstructorCode, generateReferralCode } from '@/src/accountCodes';
import { logFunnelEvent } from '@/src/funnel';

const PENDING_USERNAME_KEY = '@clearpass/pending_username';
const REFERRAL_CODE_KEY    = 'referral_code';

type AccountType = 'learner' | 'instructor';

async function tryInsertProfile(payload: Record<string, string>): Promise<boolean> {
  const { error } = await supabase.from('profiles').insert(payload);
  return !error || error.code === '23505';
}

export default function ChooseAccountTypeScreen() {
  const styles = useStyles(false);
  const [checking, setChecking] = useState(true);
  const [saving, setSaving]     = useState<AccountType | null>(null);
  const [error, setError]       = useState('');

  useEffect(() => {
    logFunnelEvent('onboarding_step_viewed', { step: 'choose_account_type' });
    void resolveReferral();
  }, []);

  async function resolveReferral() {
    const code = await AsyncStorage.getItem(REFERRAL_CODE_KEY);
    if (code) {
      await finish('learner', code);
      return;
    }
    setChecking(false);
  }

  async function finish(accountType: AccountType, referralCode: string | null) {
    setSaving(accountType);
    setError('');
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.replace('/auth/signin'); return; }

      const username = (await AsyncStorage.getItem(PENDING_USERNAME_KEY))
        ?? `user${Math.floor(Math.random() * 99999)}`;

      const payload: Record<string, string> = {
        id: user.id,
        username,
        account_type: accountType,
      };
      if (referralCode) payload.referred_by = referralCode;
      if (accountType === 'instructor') {
        payload.instructor_code = generateInstructorCode();
        payload.referral_code = generateReferralCode(username);
      }

      let ok = await tryInsertProfile(payload);
      if (!ok) {
        await new Promise<void>((res) => setTimeout(res, 1000));
        ok = await tryInsertProfile(payload);
      }
      if (!ok) {
        setError('Could not set up your account. Please try again.');
        setSaving(null);
        setChecking(false);
        return;
      }

      let pendingInstructorLinked = false;
      if (referralCode) {
        try {
          const { data: refProfile } = await supabase
            .from('profiles')
            .select('id, account_type')
            .eq('referral_code', referralCode)
            .maybeSingle();
          if (refProfile && (refProfile as { account_type?: string }).account_type === 'instructor') {
            // Code owner is an instructor — create a pending relationship;
            // the pupil must explicitly accept before progress is shared
            // (see Settings → Linked Instructors → Instructor Requests).
            const { error: relError } = await supabase.from('instructor_relationships').insert({
              instructor_id: (refProfile as { id: string }).id,
              learner_id: user.id,
              status: 'pending',
              invite_code: referralCode,
            });
            if (!relError) pendingInstructorLinked = true;
          }
        } catch {}
        // The code has now been used to create this account — clear it so
        // it can't silently attach to an unrelated future signup on the
        // same browser/device.
        await AsyncStorage.removeItem(REFERRAL_CODE_KEY);
      }

      if (accountType === 'instructor') {
        router.replace('/instructor');
      } else {
        router.replace({
          pathname: '/auth/testdate',
          params: pendingInstructorLinked ? { pendingInstructor: '1' } : {},
        } as any);
      }
    } catch {
      setError('An unexpected error occurred.');
      setSaving(null);
      setChecking(false);
    }
  }

  if (checking) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color={styles.spinner.color} />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <Text style={styles.logo}>{'ClearPass'}</Text>
      <Text style={styles.title}>{'How will you use ClearPass?'}</Text>

      {error.length > 0 && <Text style={styles.errorText}>{error}</Text>}

      <TouchableOpacity
        style={[styles.card, saving !== null && styles.cardDisabled]}
        onPress={() => void finish('learner', null)}
        disabled={saving !== null}
        activeOpacity={0.85}
      >
        {saving === 'learner'
          ? <ActivityIndicator color={styles.spinner.color} />
          : (
              <>
                <Text style={styles.cardEmoji}>{'🎓'}</Text>
                <Text style={styles.cardTitle}>{"I'm a learner"}</Text>
                <Text style={styles.cardBody}>{'Practice questions, mock tests and hazard perception to pass first time.'}</Text>
              </>
            )}
      </TouchableOpacity>

      <TouchableOpacity
        style={[styles.card, saving !== null && styles.cardDisabled]}
        onPress={() => void finish('instructor', null)}
        disabled={saving !== null}
        activeOpacity={0.85}
      >
        {saving === 'instructor'
          ? <ActivityIndicator color={styles.spinner.color} />
          : (
              <>
                <Text style={styles.cardEmoji}>{'🚗'}</Text>
                <Text style={styles.cardTitle}>{"I'm an instructor"}</Text>
                <Text style={styles.cardBody}>{"Track your pupils' progress and share your referral link."}</Text>
              </>
            )}
      </TouchableOpacity>
    </View>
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
  spinner: { color: p.brand },
  container: { flex: 1, backgroundColor: p.bg, paddingHorizontal: 28, paddingTop: 100, gap: 16 },
  loadingContainer: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: p.bg },

  logo: { fontSize: fs(28), fontWeight: '900', color: p.brand, letterSpacing: 2, marginBottom: 4, textAlign: 'center', fontFamily },
  title: { ...f, fontSize: fs(20), fontWeight: '800', color: p.text, textAlign: 'center', marginBottom: 16 },

  errorText: { ...f, fontSize: fs(13), color: p.error, textAlign: 'center', marginBottom: 4 },

  card: {
    backgroundColor: p.card,
    borderWidth: hairline,
    borderColor: p.border,
    borderRadius: 16,
    padding: 20,
    alignItems: 'center',
    gap: 6,
  },
  cardDisabled: { opacity: 0.6 },
  cardEmoji: { fontSize: 32 },
  cardTitle: { ...f, fontSize: fs(17), fontWeight: '800', color: p.text },
  cardBody: { ...f, fontSize: fs(13), color: p.textSecondary, textAlign: 'center', lineHeight: fs(18) },
  });
}

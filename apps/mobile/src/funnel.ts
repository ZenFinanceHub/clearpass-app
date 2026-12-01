import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from './supabase';
import { isEventEnabled, markOnce, sanitiseProps, shouldLogAppOpened, type FunnelEvent } from './analyticsEvents';
import { hasAnalyticsConsent, onAnalyticsConsentChange } from './analyticsConsent';

export type { FunnelEvent, Feature, OnboardingStep, QuestionSource } from './analyticsEvents';

/**
 * Funnel and product analytics. Fire-and-forget: never throws, never blocks
 * the UI, and a failed insert is simply dropped. Rows land in
 * public.funnel_events; the 08:00 Slack stats and the read-only queries in
 * docs/sql/analytics read them.
 *
 * CONSENT: every event here is optional product analytics. Nothing is
 * recorded, and no identifier or marker is created on the device, until the
 * user has opted in (src/analyticsConsent.ts). Withdrawal stops collection and
 * removes the identifier. Refusing does not change what the app does.
 *
 * Keep event names stable — the daily stats group by them. Props are
 * filtered through the allow-list in ./analyticsEvents (enums, booleans and
 * small integers only; no personal data or content), see
 * docs/analytics/event-taxonomy.md.
 */

// Extended (P0-3) events are off unless the build opts in. Expo inlines
// EXPO_PUBLIC_* only for this exact static reference form.
const EXTENDED_ENABLED = process.env.EXPO_PUBLIC_ANALYTICS_EXTENDED === '1';

const ANON_ID_KEY = '@clearpass/anon_id';
const ONCE_KEY = '@clearpass/funnel_once';
const APP_OPENED_DAY_KEY = '@clearpass/app_opened_day';
let anonIdPromise: Promise<string> | null = null;

// Withdrawal or refusal: forget the in-memory identifier too.
onAnalyticsConsentChange((c) => { if (c !== 'granted') anonIdPromise = null; });

function randomId(): string {
  const bytes = Array.from({ length: 16 }, () => Math.floor(Math.random() * 256));
  return bytes.map(b => b.toString(16).padStart(2, '0')).join('');
}

function getAnonId(): Promise<string> {
  if (!anonIdPromise) {
    anonIdPromise = (async () => {
      try {
        const existing = await AsyncStorage.getItem(ANON_ID_KEY);
        if (existing) return existing;
        const fresh = randomId();
        await AsyncStorage.setItem(ANON_ID_KEY, fresh);
        return fresh;
      } catch {
        return randomId();
      }
    })();
  }
  return anonIdPromise;
}

type PropValue = string | number | boolean | null | undefined;

export function logFunnelEvent(event: FunnelEvent, props: Record<string, PropValue> = {}): void {
  if (!isEventEnabled(event, EXTENDED_ENABLED)) return;
  void (async () => {
    try {
      // Consent first: no identifier is created, and nothing is sent, without it.
      if (!(await hasAnalyticsConsent())) return;
      const [anonId, { data: { session } }] = await Promise.all([getAnonId(), supabase.auth.getSession()]);
      // Withdrawn while the identifier was being read: do not send.
      if (!(await hasAnalyticsConsent())) return;
      await supabase.from('funnel_events').insert({
        event,
        props: sanitiseProps(event, props),
        anon_id: anonId,
        user_id: session?.user.id ?? null,
        platform: Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : 'web',
      });
    } catch {
      // Analytics must never break the app.
    }
  })();
}

// Serialises read-modify-write of the stored flags so two calls in the same
// tick can't both decide they are first.
let storageChain: Promise<unknown> = Promise.resolve();
function serialised(fn: () => Promise<void>): void {
  const run = storageChain.then(fn, fn);
  storageChain = run.catch(() => {});
}

/** Logs `event` only the first time it happens on this install. */
export function logFunnelEventOnce(event: FunnelEvent, props: Record<string, PropValue> = {}): void {
  // Checked before any storage access: a disabled event leaves no device state
  // (and so does a missing consent: see the check inside).
  if (!isEventEnabled(event, EXTENDED_ENABLED)) return;
  serialised(async () => {
    try {
      if (!(await hasAnalyticsConsent())) return; // before any storage access
      const { fire, next } = markOnce(await AsyncStorage.getItem(ONCE_KEY), event);
      if (!fire) return;
      await AsyncStorage.setItem(ONCE_KEY, next);
      logFunnelEvent(event, props);
    } catch {
      // Analytics must never break the app.
    }
  });
}

/** `app_opened`, at most once per local calendar day per install. */
export function logAppOpened(trigger: 'launch' | 'foreground'): void {
  if (!isEventEnabled('app_opened', EXTENDED_ENABLED)) return;
  serialised(async () => {
    try {
      if (!(await hasAnalyticsConsent())) return; // before any storage access
      const { fire, day } = shouldLogAppOpened(await AsyncStorage.getItem(APP_OPENED_DAY_KEY), new Date());
      if (!fire) return;
      await AsyncStorage.setItem(APP_OPENED_DAY_KEY, day);
      logFunnelEvent('app_opened', { trigger });
    } catch {
      // Analytics must never break the app.
    }
  });
}

/** Root layout: app_opened on launch and whenever the app returns to the
 *  foreground (deduped to one per local day), so retention also counts
 *  learners who leave the app running in the background. */
export function useAppOpenedLogging(): void {
  useEffect(() => {
    if (!isEventEnabled('app_opened', EXTENDED_ENABLED)) return;
    logAppOpened('launch');
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') logAppOpened('foreground');
    });
    return () => sub.remove();
  }, []);
}

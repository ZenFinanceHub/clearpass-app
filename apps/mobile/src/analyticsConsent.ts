import { useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createConsentStore } from './analyticsConsentCore.ts';
import type { AnalyticsConsent } from './analyticsEvents';

/**
 * The user's choice about optional product analytics. Absent = not decided =
 * OFF. Nothing analytics-related (identifier, once-flags, events) is created
 * until the choice is 'granted'; refusing or withdrawing removes the
 * identifier and flags from the device and stops collection at once.
 * Refusing changes nothing else in the app. Logic: ./analyticsConsentCore.
 */
const store = createConsentStore({
  getItem: (k) => AsyncStorage.getItem(k),
  setItem: (k, v) => AsyncStorage.setItem(k, v),
  multiRemove: (ks) => AsyncStorage.multiRemove(ks),
});

export const getAnalyticsConsent = store.get;
export const hasAnalyticsConsent = store.has;
export const setAnalyticsConsent = store.set;
export const onAnalyticsConsentChange = store.subscribe;
export const wasAnalyticsPrompted = store.wasPrompted;
export const markAnalyticsPrompted = store.markPrompted;

/** For screens. `undefined` while loading. */
export function useAnalyticsConsent(): [AnalyticsConsent | null | undefined, (c: AnalyticsConsent) => Promise<void>] {
  const [value, setValue] = useState<AnalyticsConsent | null | undefined>(store.peek());
  useEffect(() => {
    let live = true;
    void store.get().then((v) => { if (live) setValue(v); });
    const off = store.subscribe((c) => { if (live) setValue(c); });
    return () => { live = false; off(); };
  }, []);
  return [value, store.set];
}

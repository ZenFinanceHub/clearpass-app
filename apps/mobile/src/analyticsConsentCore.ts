/**
 * Consent state machine with injected storage (no React Native imports, so
 * scripts/lib tests run it under plain Node). src/analyticsConsent.ts wires it
 * to AsyncStorage.
 */
import { ANALYTICS_STORAGE_KEYS, CONSENT_STORAGE_KEY, PROMPTED_STORAGE_KEY, parseConsent, type AnalyticsConsent } from './analyticsEvents.ts';

export interface KeyValueStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  multiRemove(keys: string[]): Promise<void>;
}

export function createConsentStore(store: KeyValueStore) {
  let cached: AnalyticsConsent | null | undefined; // undefined = not loaded yet
  let loading: Promise<AnalyticsConsent | null> | null = null;
  const listeners = new Set<(c: AnalyticsConsent | null) => void>();

  function load(): Promise<AnalyticsConsent | null> {
    if (cached !== undefined) return Promise.resolve(cached);
    if (!loading) {
      loading = (async () => {
        let value: AnalyticsConsent | null = null;
        try {
          value = parseConsent(await store.getItem(CONSENT_STORAGE_KEY));
        } catch {
          value = null; // unreadable storage = no consent
        }
        if (cached === undefined) cached = value; // a choice made while loading wins
        return cached ?? null;
      })();
    }
    return loading;
  }

  return {
    get: load,
    has: async () => (await load()) === 'granted',
    /** Synchronous snapshot for rendering; undefined until loaded. */
    peek: () => cached,
    async set(choice: AnalyticsConsent): Promise<void> {
      cached = choice;
      for (const l of listeners) l(choice);
      try {
        await store.setItem(CONSENT_STORAGE_KEY, choice);
      } catch {
        // Kept in memory for this run; asked again next launch.
      }
      if (choice !== 'granted') {
        try {
          await store.multiRemove([...ANALYTICS_STORAGE_KEYS]);
        } catch {
          // Best effort; collection has already stopped.
        }
      }
    },
    /** True once the one-time existing-user prompt was shown. Unreadable storage counts as shown (never nag). */
    async wasPrompted(): Promise<boolean> {
      try {
        return (await store.getItem(PROMPTED_STORAGE_KEY)) === '1';
      } catch {
        return true;
      }
    },
    async markPrompted(): Promise<void> {
      try {
        await store.setItem(PROMPTED_STORAGE_KEY, '1');
      } catch {
        // Asked again next launch at worst.
      }
    },
    subscribe(fn: (c: AnalyticsConsent | null) => void): () => void {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
  };
}

/**
 * Paywall entry, wording and the way back (UX-R item 7). PURE: no imports, so
 * plain Node tests it (scripts/lib/paywallNav.test.mjs).
 *
 * Every upgrade surface opens /paywall with the feature that was locked and
 * the screen the learner was on:
 *
 *   /paywall?feature=practice&from=%2F(tabs)%2Fpractice
 *
 * The paywall's close/back control returns there: router.back() when there
 * is in-app history, otherwise (cold load, deep link, web refresh) it
 * replaces to `from` when that is a safe in-app path, else Home.
 *
 * Wording only. Prices, plans, allowances and entitlements are untouched.
 */

export type PaywallFeature = 'practice' | 'mock' | 'hazard' | 'ai' | 'general';

export const PAYWALL_FEATURES: readonly PaywallFeature[] = ['practice', 'mock', 'hazard', 'ai', 'general'];

export const PAYWALL_HOME = '/(tabs)/home';

export interface PaywallCopy {
  /** Headline on /paywall and the CTA on inline prompts when there is no trial. */
  headline: string;
  /** One line under the headline. */
  sub: string;
}

export const PAYWALL_COPY: Record<PaywallFeature, PaywallCopy> = {
  practice: { headline: 'Unlock unlimited practice', sub: 'Keep going today with every question in the bank, not just 10.' },
  mock: { headline: 'Unlock unlimited mock tests', sub: 'Full 50-question mocks, timed and scored like the real test.' },
  hazard: { headline: 'Unlock hazard perception', sub: 'Real clips, scored the same way as the DVSA test.' },
  ai: { headline: 'Unlock more Ask Pip', sub: 'Up to 20 AI explanations a day, on any question.' },
  general: { headline: 'Go Pro', sub: 'Everything you need to pass first time' },
};

export function parsePaywallFeature(raw: unknown): PaywallFeature {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return typeof v === 'string' && (PAYWALL_FEATURES as readonly string[]).includes(v) ? (v as PaywallFeature) : 'general';
}

/**
 * An in-app path the paywall may return to, or null. Only "/..." paths of
 * this app: no scheme, no protocol-relative "//", no backslashes, not the
 * paywall itself (which would loop) and not auth/payment screens.
 */
export function safeReturnPath(raw: unknown): string | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  if (typeof v !== 'string') return null;
  const p = v.trim();
  if (!p.startsWith('/') || p.startsWith('//') || p.includes('\\') || p.includes('://')) return null;
  if (p.length > 200) return null;
  const pathOnly = p.split(/[?#]/)[0].replace(/\/\([^/]+\)/g, '') || '/';
  if (/^\/(paywall|payment-success|auth)(\/|$)/.test(pathOnly)) return null;
  return p;
}

/** The href every upgrade surface pushes. */
export function paywallHref(feature: PaywallFeature, from?: string | null): string {
  const params = [`feature=${feature}`];
  const back = safeReturnPath(from);
  if (back) params.push(`from=${encodeURIComponent(back)}`);
  return `/paywall?${params.join('&')}`;
}

export type PaywallBack = { kind: 'back' } | { kind: 'replace'; path: string };

/** What the paywall's close / "Maybe later" does. */
export function paywallBackTarget(opts: { canGoBack: boolean; from?: unknown }): PaywallBack {
  if (opts.canGoBack) return { kind: 'back' };
  return { kind: 'replace', path: safeReturnPath(opts.from) ?? PAYWALL_HOME };
}

/** CTA on an inline prompt: the trial offer when there is one, else the feature headline. */
export function upgradeCtaLabel(feature: PaywallFeature, trialDays: number | null | undefined): string {
  if (trialDays) return `Try Pro free for ${trialDays} days`;
  return feature === 'general' ? 'See Pro plans' : PAYWALL_COPY[feature].headline;
}

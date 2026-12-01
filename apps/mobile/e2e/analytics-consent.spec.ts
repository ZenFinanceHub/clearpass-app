import { test, expect, seedLearner, signInAs } from './support';
import type { Page } from '@playwright/test';

// Optional product analytics are opt-in. Nothing is recorded, and no
// analytics identifier or marker is stored, until the user chooses "Allow";
// refusing and withdrawing both stop collection. localStorage is where
// AsyncStorage lives in the web export.

const ANON = '@clearpass/anon_id';
const ONCE = '@clearpass/funnel_once';
const DAY = '@clearpass/app_opened_day';
const CONSENT = '@clearpass/analytics_consent';

const stored = (page: Page, key: string) => page.evaluate((k) => localStorage.getItem(k), key);
const funnelPosts = (network: { requests: { method: string; url: string }[] }) =>
  network.requests.filter((r) => r.method === 'POST' && r.url.includes('/rest/v1/funnel_events'));

async function finishOnboardingSkipping(page: Page) {
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/onboarding');
  for (let i = 0; i < 3; i++) await page.getByText('Next', { exact: true }).click();
  await page.getByText('Skip for now', { exact: true }).click();
}

test.describe('Analytics consent', () => {
  test('onboarding asks once, with two equal choices and nothing pre-selected', async ({ page, network }) => {
    await finishOnboardingSkipping(page);
    await expect(page.getByTestId('analytics-consent')).toBeVisible();
    const allow = page.getByTestId('analytics-consent-allow');
    const deny = page.getByTestId('analytics-consent-deny');
    await expect(allow).toBeVisible();
    await expect(deny).toBeVisible();
    const a = await allow.boundingBox();
    const d = await deny.boundingBox();
    expect(a && d).toBeTruthy();
    expect(Math.round(a!.width)).toBe(Math.round(d!.width));
    expect(Math.round(a!.height)).toBe(Math.round(d!.height));
    // Same visual emphasis: identical computed colours and weight.
    const look = (l: ReturnType<Page['getByTestId']>) =>
      l.evaluate((el) => { const s = getComputedStyle(el); return [s.backgroundColor, s.borderTopColor, s.borderTopWidth]; });
    expect(await look(allow)).toEqual(await look(deny));
    // Before a choice: no consent record, no identifier, no flags, no events.
    expect(await stored(page, CONSENT)).toBeNull();
    for (const k of [ANON, ONCE, DAY]) expect(await stored(page, k)).toBeNull();
    expect(funnelPosts(network)).toHaveLength(0);
  });

  test('"No thanks" continues, records only the refusal and sends nothing', async ({ page, network }) => {
    await finishOnboardingSkipping(page);
    await page.getByTestId('analytics-consent-deny').click();
    await expect(page).not.toHaveURL(/analytics-consent/);
    expect(await stored(page, CONSENT)).toBe('denied');
    for (const k of [ANON, ONCE, DAY]) expect(await stored(page, k)).toBeNull();
    // A page that logs an event for a consenting user.
    await page.goto('/paywall');
    await page.waitForLoadState('networkidle');
    expect(funnelPosts(network)).toHaveLength(0);
    for (const k of [ANON, ONCE, DAY]) expect(await stored(page, k)).toBeNull();
  });

  test('"Allow" continues and events start only afterwards', async ({ page, network }) => {
    await finishOnboardingSkipping(page);
    expect(funnelPosts(network)).toHaveLength(0);
    await page.getByTestId('analytics-consent-allow').click();
    await expect(page).not.toHaveURL(/analytics-consent/);
    expect(await stored(page, CONSENT)).toBe('granted');
    await page.goto('/paywall');
    await page.waitForLoadState('networkidle');
    await expect.poll(() => funnelPosts(network).length).toBeGreaterThan(0);
    expect(await stored(page, ANON)).toBeTruthy();
  });

  test('already decided: onboarding goes straight to sign-up', async ({ page }) => {
    await page.goto('/');
    await page.evaluate((k) => { localStorage.clear(); localStorage.setItem(k, 'denied'); }, CONSENT);
    await page.goto('/onboarding');
    for (let i = 0; i < 3; i++) await page.getByText('Next', { exact: true }).click();
    await page.getByText('Skip for now', { exact: true }).click();
    await expect(page).not.toHaveURL(/analytics-consent/);
    await expect(page).not.toHaveURL(/\/onboarding$/);
  });

  test.describe('Settings', () => {
    test.beforeEach(async ({ page, network }) => {
      await seedLearner(page);
      await signInAs(page, network);
    });

    test('off by default; on and off take effect and withdrawal removes the identifier', async ({ page, network }) => {
      await page.goto('/(tabs)/settings');
      const sw = page.getByRole('switch', { name: 'Usage analytics' });
      await expect(sw).toBeVisible();
      await expect(sw).not.toBeChecked();
      await page.goto('/paywall');
      await page.waitForLoadState('networkidle');
      expect(funnelPosts(network)).toHaveLength(0);

      await page.goto('/(tabs)/settings');
      await sw.click();
      await expect.poll(() => stored(page, CONSENT)).toBe('granted');
      await page.goto('/paywall');
      await page.waitForLoadState('networkidle');
      await expect.poll(() => funnelPosts(network).length).toBeGreaterThan(0);
      expect(await stored(page, ANON)).toBeTruthy();

      await page.goto('/(tabs)/settings');
      await expect(sw).toBeChecked();
      await sw.click();
      await expect.poll(() => stored(page, CONSENT)).toBe('denied');
      for (const k of [ANON, ONCE, DAY]) expect(await stored(page, k)).toBeNull();
      const before = funnelPosts(network).length;
      await page.goto('/paywall');
      await page.waitForLoadState('networkidle');
      expect(funnelPosts(network).length).toBe(before);
    });
  });

  test.describe('one-time prompt for existing users', () => {
    const PROMPTED = '@clearpass/analytics_prompted';
    test.beforeEach(async ({ page, network }) => {
      await seedLearner(page, { analyticsPrompted: false });
      await signInAs(page, network);
    });

    test('shown once, neutral, two equal choices; "Decide later" leaves analytics off and does not return', async ({ page, network }) => {
      await page.goto('/(tabs)/home');
      const prompt = page.getByTestId('analytics-prompt');
      await expect(prompt).toBeVisible();
      const a = await page.getByTestId('analytics-prompt-allow').boundingBox();
      const d = await page.getByTestId('analytics-prompt-deny').boundingBox();
      expect(Math.round(a!.width)).toBe(Math.round(d!.width));
      expect(Math.round(a!.height)).toBe(Math.round(d!.height));
      expect(await stored(page, CONSENT)).toBeNull();
      await page.getByTestId('analytics-prompt-later').click();
      await expect(prompt).toBeHidden();
      expect(await stored(page, CONSENT)).toBeNull();
      for (const k of [ANON, ONCE, DAY]) expect(await stored(page, k)).toBeNull();
      expect(await stored(page, PROMPTED)).toBe('1');
      await page.goto('/paywall');
      await page.waitForLoadState('networkidle');
      expect(funnelPosts(network)).toHaveLength(0);
      await page.goto('/(tabs)/home');
      await page.waitForLoadState('networkidle');
      await expect(page.getByTestId('analytics-prompt')).toHaveCount(0);
    });

    test('"No thanks" records the refusal; no events', async ({ page, network }) => {
      await page.goto('/(tabs)/home');
      await page.getByTestId('analytics-prompt-deny').click();
      await expect.poll(() => stored(page, CONSENT)).toBe('denied');
      await page.goto('/paywall');
      await page.waitForLoadState('networkidle');
      expect(funnelPosts(network)).toHaveLength(0);
    });

    test('"Allow" starts events afterwards only', async ({ page, network }) => {
      await page.goto('/(tabs)/home');
      expect(funnelPosts(network)).toHaveLength(0);
      await page.getByTestId('analytics-prompt-allow').click();
      await expect.poll(() => stored(page, CONSENT)).toBe('granted');
      await page.goto('/paywall');
      await page.waitForLoadState('networkidle');
      await expect.poll(() => funnelPosts(network).length).toBeGreaterThan(0);
    });

    test('not shown to someone who already chose', async ({ page }) => {
      await page.addInitScript((k) => { try { localStorage.setItem(k, 'denied'); } catch {} }, CONSENT);
      await page.goto('/(tabs)/home');
      await page.waitForLoadState('networkidle');
      await expect(page.getByTestId('analytics-prompt')).toHaveCount(0);
    });
  });
});

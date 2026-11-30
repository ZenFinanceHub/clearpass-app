// Run: node --experimental-strip-types --test scripts/lib/paywallNav.test.mjs
// UX-R item 7: paywall wording per feature, entry hrefs and the way back.
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PAYWALL_COPY, PAYWALL_FEATURES, PAYWALL_HOME, parsePaywallFeature, safeReturnPath, paywallHref,
  paywallBackTarget, upgradeCtaLabel,
} from '../../src/paywallNav.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');

test('feature-specific headlines', () => {
  assert.equal(PAYWALL_COPY.practice.headline, 'Unlock unlimited practice');
  assert.equal(PAYWALL_COPY.mock.headline, 'Unlock unlimited mock tests');
  assert.equal(PAYWALL_COPY.hazard.headline, 'Unlock hazard perception');
  assert.equal(PAYWALL_COPY.ai.headline, 'Unlock more Ask Pip');
  assert.equal(PAYWALL_COPY.general.headline, 'Go Pro');
  for (const f of PAYWALL_FEATURES) assert.ok(PAYWALL_COPY[f].sub.length > 0);
});

test('wording makes no new pricing or allowance claims', () => {
  const all = PAYWALL_FEATURES.map((f) => `${PAYWALL_COPY[f].headline} ${PAYWALL_COPY[f].sub}`).join(' ');
  assert.doesNotMatch(all, /£|\$|price|per month|free trial/i);
  // The only numbers are the existing allowance (10/day free), the existing Pro Ask Pip cap (20/day) and the 50-question mock.
  assert.deepEqual([...all.matchAll(/\d+/g)].map((m) => m[0]).sort(), ['10', '20', '50']);
  const paywall = fs.readFileSync(path.join(root, 'app/paywall.tsx'), 'utf8');
  assert.match(paywall, /'Ask Pip: 20 AI explanations a day'/);
});

test('parse feature: unknown or missing is general', () => {
  assert.equal(parsePaywallFeature('mock'), 'mock');
  assert.equal(parsePaywallFeature(['hazard']), 'hazard');
  assert.equal(parsePaywallFeature('nope'), 'general');
  assert.equal(parsePaywallFeature(undefined), 'general');
});

test('safe return path: in-app paths only', () => {
  assert.equal(safeReturnPath('/(tabs)/practice'), '/(tabs)/practice');
  assert.equal(safeReturnPath('/mock'), '/mock');
  assert.equal(safeReturnPath(['/tutor?x=1']), '/tutor?x=1');
  for (const bad of ['https://evil.example', '//evil.example', 'javascript:alert(1)', 'mock', '/\\evil', '/paywall', '/paywall?from=/x', '/auth/signin', '/payment-success', '/x://y', 42, null, undefined, '/' + 'a'.repeat(300)]) {
    assert.equal(safeReturnPath(bad), null, String(bad));
  }
});

test('paywall href carries feature and an encoded return path', () => {
  assert.equal(paywallHref('practice', '/(tabs)/practice'), '/paywall?feature=practice&from=%2F(tabs)%2Fpractice');
  assert.equal(paywallHref('mock', 'https://x.example'), '/paywall?feature=mock');
  assert.equal(paywallHref('general'), '/paywall?feature=general');
});

test('back: history first; cold load / deep link returns to `from`, else Home', () => {
  assert.deepEqual(paywallBackTarget({ canGoBack: true, from: '/mock' }), { kind: 'back' });
  assert.deepEqual(paywallBackTarget({ canGoBack: false, from: '/(tabs)/mock' }), { kind: 'replace', path: '/(tabs)/mock' });
  assert.deepEqual(paywallBackTarget({ canGoBack: false, from: 'https://evil.example' }), { kind: 'replace', path: PAYWALL_HOME });
  assert.deepEqual(paywallBackTarget({ canGoBack: false }), { kind: 'replace', path: '/(tabs)/home' });
});

test('inline CTA: trial offer when there is one, else feature wording', () => {
  assert.equal(upgradeCtaLabel('practice', 7), 'Try Pro free for 7 days');
  assert.equal(upgradeCtaLabel('practice', null), 'Unlock unlimited practice');
  assert.equal(upgradeCtaLabel('general', null), 'See Pro plans');
});

test('every in-app upgrade entry point opens the paywall through paywallHref (feature + way back)', () => {
  const files = [
    'app/(tabs)/practice.tsx', 'app/(tabs)/mock.tsx', 'app/(tabs)/hazard.tsx', 'app/(tabs)/tutor.tsx',
    'app/(tabs)/home.tsx', 'app/(tabs)/progress.tsx', 'app/(tabs)/settings.tsx', 'app/studyplan.tsx',
    'src/profile/SubscriptionCardV2.tsx',
  ];
  for (const f of files) {
    // Code only: comments may still mention the old call.
    const src = fs.readFileSync(path.join(root, f), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n');
    assert.doesNotMatch(src, /router\.(push|replace)\(\s*'\/paywall'\s*\)/, `${f} pushes a bare /paywall`);
  }
});

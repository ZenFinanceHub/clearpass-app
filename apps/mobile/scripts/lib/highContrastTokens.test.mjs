// Run: node --experimental-strip-types --test scripts/lib/highContrastTokens.test.mjs
// UX-R item 6: High Contrast is a real token set, not a no-op.
// - every text pair reaches AAA (7:1) with High Contrast, in light, dark and cream;
// - High Contrast never lowers a pair's ratio and raises the weakest one;
// - no tinted surfaces, full-strength borders and focus rings, heavier strokes;
// - the legacy useTheme() colours: unchanged without High Contrast (flag-off
//   look), token-driven with it, and Dark Mode captions legible on cards.
import test from 'node:test';
import assert from 'node:assert';
import { contrastRatio } from '../../src/design/contrast.ts';
import { buildColorTokens, buildStrokes, CONTRAST_PAIRS, resolveToken } from '../../src/design/tokens.ts';
import { legacyThemeColors } from '../../src/design/legacyTheme.ts';

const BASES = [
  { scheme: 'light' },
  { scheme: 'light', cream: true },
  { scheme: 'dark' },
];
const name = (v) => Object.entries(v).map(([k, val]) => (val === true ? k : val)).join('+');
const ratio = (t, p) => contrastRatio(resolveToken(t, p.fg), resolveToken(t, p.bg));

for (const base of BASES) {
  const hcOpts = { ...base, highContrast: true };
  const t = buildColorTokens(hcOpts);
  const plain = buildColorTokens(base);

  test(`High Contrast: every text pair reaches 7:1 (AAA): ${name(hcOpts)}`, () => {
    const failures = CONTRAST_PAIRS.filter((p) => p.min >= 4.5)
      .map((p) => ({ p, r: ratio(t, p) }))
      .filter(({ r }) => r < 7)
      .map(({ p, r }) => `${p.fg} on ${p.bg} = ${r.toFixed(2)}`);
    assert.deepEqual(failures, []);
  });

  test(`High Contrast: non-text pairs reach 4.5:1: ${name(hcOpts)}`, () => {
    const failures = CONTRAST_PAIRS.filter((p) => p.min < 4.5)
      .map((p) => ({ p, r: ratio(t, p) }))
      .filter(({ r }) => r < 4.5)
      .map(({ p, r }) => `${p.fg} on ${p.bg} = ${r.toFixed(2)}`);
    assert.deepEqual(failures, []);
  });

  test(`High Contrast is a measurable improvement: ${name(hcOpts)}`, () => {
    const textPairs = CONTRAST_PAIRS.filter((p) => p.min >= 4.5 && !p.fg.startsWith('promo') && !p.bg.startsWith('promo'));
    for (const p of textPairs) {
      assert.ok(ratio(t, p) + 0.01 >= Math.min(ratio(plain, p), 7), `${p.fg} on ${p.bg} got worse`);
    }
    const minOf = (tok) => Math.min(...textPairs.map((p) => ratio(tok, p)));
    assert.ok(minOf(t) > minOf(plain), `weakest text pair ${minOf(plain).toFixed(2)} -> ${minOf(t).toFixed(2)}`);
  });

  test(`High Contrast: no tints, full-strength borders and focus: ${name(hcOpts)}`, () => {
    for (const k of ['subtle', 'brandSubtle', 'secondarySubtle', 'goldSubtle']) {
      assert.equal(t.bg[k], t.bg.card, `bg.${k} must not be a tint`);
    }
    for (const k of ['successBg', 'errorBg', 'warningBg', 'infoBg']) {
      assert.equal(t.status[k], t.bg.card, `status.${k} must not be a tint`);
    }
    const strong = base.scheme === 'dark' ? '#FFFFFF' : '#000000';
    assert.equal(t.border.default.toUpperCase(), strong);
    assert.equal(t.border.strong.toUpperCase(), strong);
    assert.equal(t.focus.ring.toUpperCase(), strong);
    assert.ok(contrastRatio(t.border.default, t.bg.card) >= 7);
  });
}

test('cream survives High Contrast (light only)', () => {
  assert.equal(buildColorTokens({ scheme: 'light', cream: true, highContrast: true }).bg.canvas, '#FFFBF0');
  assert.equal(buildColorTokens({ scheme: 'dark', cream: true, highContrast: true }).bg.canvas, '#000000');
});

test('strokes are heavier with High Contrast', () => {
  const a = buildStrokes(false);
  const b = buildStrokes(true);
  for (const k of Object.keys(a)) assert.ok(b[k] > a[k], k);
  assert.ok(b.focus >= 3);
});

test('buildColorTokens does not mutate shared bases', () => {
  buildColorTokens({ scheme: 'light', highContrast: true, cream: true });
  assert.equal(buildColorTokens({ scheme: 'light' }).bg.canvas, '#F7F8FC');
  assert.equal(buildColorTokens({ scheme: 'light' }).status.successBg, '#D1FAE5');
});

// ─── Legacy useTheme() colours ──────────────────────────────────────────────

const S = (o = {}) => ({ darkMode: false, highContrast: false, creamBackground: false, ...o });

test('legacy theme without High Contrast keeps the existing light values', () => {
  const l = legacyThemeColors(S());
  assert.deepEqual(
    [l.backgroundColor, l.cardColor, l.textColor, l.subTextColor, l.borderColor, l.primaryColor],
    ['#F7F8FA', '#FFFFFF', '#111827', '#6B7280', '#E5E7EB', '#4F46E5'],
  );
  assert.equal(legacyThemeColors(S({ creamBackground: true })).backgroundColor, '#FFFBF0');
});

test('legacy dark theme: captions pass AA on cards (was #9CA3AF, 4.39:1)', () => {
  const d = legacyThemeColors(S({ darkMode: true }));
  assert.equal(d.backgroundColor, '#0A0A0F');
  assert.equal(d.cardColor, '#1F2937');
  assert.ok(contrastRatio(d.subTextColor, d.cardColor) >= 4.5);
  assert.ok(contrastRatio(d.textColor, d.cardColor) >= 4.5);
  assert.equal(d.colors.bg.card, d.cardColor, 'token card surface matches the legacy dark card');
});

for (const o of [{}, { darkMode: true }, { creamBackground: true }]) {
  test(`legacy High Contrast is token-driven and AAA: ${name(o) || 'light'}`, () => {
    const h = legacyThemeColors(S({ ...o, highContrast: true }));
    for (const fg of [h.textColor, h.subTextColor]) {
      assert.ok(contrastRatio(fg, h.backgroundColor) >= 7);
      assert.ok(contrastRatio(fg, h.cardColor) >= 7);
    }
    assert.ok(contrastRatio(h.borderColor, h.cardColor) >= 7, 'borders visible');
    assert.equal(h.textColor, h.colors.text.primary);
    assert.equal(h.primaryColor, h.colors.brand.primary);
    assert.ok(contrastRatio(h.colors.text.onPrimary, h.primaryColor) >= 7, 'filled buttons');
    assert.ok(h.strokes.hairline >= 2);
  });
}

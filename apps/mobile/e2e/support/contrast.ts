import type { Page } from '@playwright/test';
import { seedLocalStorage } from './learner';

/**
 * Text contrast audit for the web export (UX-R item 3).
 *
 * For every visible text node on the page it works out the colour the text
 * is actually painted in and the colour actually painted behind it, then the
 * WCAG 2.x contrast ratio. The background is read from the real paint stack
 * at the glyphs' centre (document.elementsFromPoint), not from the DOM
 * ancestors, so absolutely positioned cards, overlays and siblings count.
 * Semi-transparent colours and element opacity are composited.
 *
 * What it cannot judge is reported as `indeterminate`, never as a pass:
 * text over an <img>, <svg>, <canvas>, <video> or a url() background.
 * Text with no letters or digits (emoji, arrows, ticks) is skipped: those are
 * icons, judged as non-text UI elsewhere.
 *
 * Thresholds (WCAG 2.2 AA, 1.4.3): 4.5:1, or 3:1 for large text (>= 24px, or
 * >= 18.66px at weight >= 700). Disabled controls are NOT exempted: after a
 * question is answered its options are disabled but still carry the answer,
 * so they must stay legible.
 */

export interface ContrastNode {
  text: string;
  ratio: number;
  required: number;
  fg: string;
  bg: string;
  fontSize: number;
  fontWeight: number;
}

export interface ContrastResult {
  checked: number;
  minRatio: number | null;
  /** The text node that set minRatio (diagnostics for the High Contrast 7:1 target). */
  minNode?: ContrastNode;
  failures: ContrastNode[];
  indeterminate: number;
  occluded: number;
}

/** Accessibility settings as stored by src/AccessibilityContext.tsx. */
export interface A11ySettings {
  darkMode?: boolean;
  highContrast?: boolean;
  creamBackground?: boolean;
  largeText?: boolean;
  reduceMotion?: boolean;
}

export const A11Y_STORAGE_KEY = 'accessibility_settings';

/** Store accessibility settings before the app boots (first load only). */
export async function seedA11y(page: Page, settings: A11ySettings): Promise<void> {
  await seedLocalStorage(page, { [A11Y_STORAGE_KEY]: JSON.stringify(settings) });
}

export async function auditContrast(page: Page): Promise<ContrastResult> {
  return page.evaluate(() => {
    type RGBA = [number, number, number, number];
    const parse = (s: string): RGBA | null => {
      const m = /rgba?\(([^)]+)\)/.exec(s);
      if (!m) return null;
      const p = m[1]!.split(/[ ,/]+/).filter(Boolean).map(Number);
      return [p[0]!, p[1]!, p[2]!, p.length > 3 ? p[3]! : 1];
    };
    const over = (top: RGBA, bottom: RGBA): RGBA => {
      const a = top[3] + bottom[3] * (1 - top[3]);
      if (a === 0) return [0, 0, 0, 0];
      const c = (i: number) => (top[i]! * top[3] + bottom[i]! * bottom[3] * (1 - top[3])) / a;
      return [c(0), c(1), c(2), a];
    };
    const lum = (c: RGBA) => {
      const ch = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2]);
    };
    const ratio = (a: RGBA, b: RGBA) => {
      const la = lum(a);
      const lb = lum(b);
      return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
    };
    const hex = (c: RGBA) => '#' + [c[0], c[1], c[2]].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
    const opacityOf = (el: Element | null): number => {
      let o = 1;
      for (let e = el; e && e instanceof HTMLElement; e = e.parentElement) o *= Number(getComputedStyle(e).opacity || 1);
      return o;
    };

    // elementsFromPoint skips pointer-events:none, which react-native-web uses a lot.
    const style = document.createElement('style');
    // :not(#id) lifts specificity above react-native-web's `!important` class rules.
    style.textContent = '*:not(#__contrast_audit__) { pointer-events: auto !important; }';
    document.head.appendChild(style);

    const result = { checked: 0, minRatio: null as number | null, minNode: undefined as undefined | { text: string; ratio: number; required: number; fg: string; bg: string; fontSize: number; fontWeight: number }, failures: [] as Array<{ text: string; ratio: number; required: number; fg: string; bg: string; fontSize: number; fontWeight: number }>, indeterminate: 0, occluded: 0 };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const seen = new Set<Element>();
    try {
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const text = (n.textContent ?? '').trim();
        if (!/[\p{L}\p{N}]/u.test(text)) continue;
        const el = n.parentElement;
        if (!el || seen.has(el)) continue;
        if (el.closest('svg, script, style, noscript, [aria-hidden="true"]')) continue;
        seen.add(el);
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || cs.display === 'none') continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        const r = range.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) continue;
        const op = opacityOf(el);
        if (op < 0.05) continue;
        // Bring it into view (inner RN ScrollViews scroll too), then sample.
        if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) {
          el.scrollIntoView({ block: 'center', inline: 'center' });
        }
        const rr = range.getBoundingClientRect();
        const x = Math.min(Math.max(rr.left + rr.width / 2, 0), innerWidth - 1);
        const y = Math.min(Math.max(rr.top + Math.min(rr.height, 40) / 2, 0), innerHeight - 1);
        const stack = document.elementsFromPoint(x, y);
        const idx = stack.findIndex((s) => s === el || el.contains(s));
        if (idx < 0) { result.occluded++; continue; }
        // Anything opaque painted above the text hides it (e.g. a modal).
        let hidden = false;
        for (const s of stack.slice(0, idx)) {
          if (s.contains(el)) continue;
          const b = parse(getComputedStyle(s).backgroundColor);
          if (b && b[3] * opacityOf(s) > 0.5) { hidden = true; break; }
        }
        if (hidden) { result.occluded++; continue; }

        // Composite the backgrounds under the text, top to bottom.
        const layers: RGBA[][] = [];
        let indeterminate = false;
        for (const s of stack.slice(idx)) {
          const tag = s.tagName.toLowerCase();
          if (['img', 'svg', 'canvas', 'video'].includes(tag) || s.closest('svg')) {
            indeterminate = true;
            break;
          }
          const scs = getComputedStyle(s);
          const o = opacityOf(s);
          if (scs.backgroundImage && scs.backgroundImage !== 'none') {
            if (/url\(/.test(scs.backgroundImage)) { indeterminate = true; break; }
            const stops = (scs.backgroundImage.match(/rgba?\([^)]+\)/g) ?? []).map(parse).filter((c): c is RGBA => !!c);
            if (stops.length) {
              layers.push(stops.map((c) => [c[0], c[1], c[2], c[3] * o] as RGBA));
              if (stops.every((c) => c[3] * o >= 0.999)) break;
            }
          }
          const b = parse(scs.backgroundColor);
          if (b && b[3] > 0) {
            layers.push([[b[0], b[1], b[2], b[3] * o]]);
            if (b[3] * o >= 0.999) break;
          }
        }
        if (indeterminate) { result.indeterminate++; continue; }
        // Bottom of the stack: the browser canvas is white.
        let bgs: RGBA[] = [[255, 255, 255, 1]];
        for (const layer of layers.reverse()) {
          bgs = layer.flatMap((c) => bgs.map((b) => over(c, b)));
        }
        const fgRaw = parse(cs.color);
        if (!fgRaw) continue;
        const fgA: RGBA = [fgRaw[0], fgRaw[1], fgRaw[2], fgRaw[3] * op];
        let worst = Infinity;
        let worstBg = bgs[0]!;
        let worstFg = fgA;
        for (const b of bgs) {
          const fg = over(fgA, b);
          const rt = ratio(fg, b);
          if (rt < worst) { worst = rt; worstBg = b; worstFg = fg; }
        }
        const size = parseFloat(cs.fontSize);
        const weight = Number(cs.fontWeight) || (cs.fontWeight === 'bold' ? 700 : 400);
        const large = size >= 24 || (size >= 18.66 && weight >= 700);
        const required = large ? 3 : 4.5;
        result.checked++;
        const rounded = Math.floor(worst * 100) / 100;
        if (result.minRatio === null || rounded < result.minRatio) {
          result.minRatio = rounded;
          result.minNode = { text: text.slice(0, 60), ratio: rounded, required, fg: hex(worstFg), bg: hex(worstBg), fontSize: size, fontWeight: weight };
        }
        if (worst < required) {
          result.failures.push({ text: text.slice(0, 60), ratio: rounded, required, fg: hex(worstFg), bg: hex(worstBg), fontSize: size, fontWeight: weight });
        }
      }
    } finally {
      style.remove();
    }
    return result;
  });
}

export function formatFailures(name: string, r: ContrastResult): string {
  return `${name}: ${r.failures.length} text node(s) below WCAG AA\n` +
    r.failures.map((f) => `  ${f.ratio.toFixed(2)} < ${f.required}  ${f.fg} on ${f.bg}  ${f.fontSize}px/${f.fontWeight}  "${f.text}"`).join('\n');
}

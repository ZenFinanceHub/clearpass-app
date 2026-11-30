// Run: node --test scripts/lib/placeholderGlyphs.test.mjs
// UX-R item 5: literal placeholder "icons" ([x], [lock], [ sp ], [~], [OK]...)
// were hard-coded in the app source, so every build showed them (web export
// and native alike; nothing to do with fonts or the local environment).
// This scans app/ and src/ string literals so none come back.
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');

/** String literals on a line, scanned left to right. */
const STRING_LITERAL = /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g;
/** Bracketed placeholder text, e.g. [x], [lock], [ sp ], [ ], [~], [OK] (not [] or [0]). */
const PLACEHOLDER = /\[(?:\s|\s?[A-Za-z!?*~+>=<.-]{1,6}\s?)\]/;

function placeholderLiterals(line) {
  const out = [];
  for (const m of line.matchAll(STRING_LITERAL)) {
    // Template placeholders are code (`${LABELS[i]}`), not text.
    if (PLACEHOLDER.test(m[0].replace(/\$\{[^}]*\}/g, ''))) out.push(m[0]);
  }
  return out;
}

/** Developer-facing strings that look similar but are never rendered. */
const NOT_UI = /console\.|\[DONE\]|\[ESCALATE\]|\[appEnv\]|\[seed\]|\[Ask Pip\]/;

/**
 * Known leftovers in screens owned by other UX-R workstreams (practice, mock).
 * The count may only go down: remove an entry once that screen is fixed.
 */
const PENDING_ELSEWHERE = {
  // UX-R E removed the last practice.tsx and mock.tsx placeholders.
};

function sourceFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(tsx?|jsx?)$/.test(e.name)) out.push(full);
  }
  return out;
}

function placeholdersIn(file) {
  const hits = [];
  fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    if (NOT_UI.test(line) || /^\s*(\/\/|\*)/.test(line)) return;
    for (const lit of placeholderLiterals(line)) hits.push(`${i + 1}: ${lit}`);
  });
  return hits;
}

test('the pattern catches the glyphs UX-R found, and leaves code alone', () => {
  for (const s of [`'[x]'`, `'[lock]'`, `'[ sp ]'`, `'[ >> ]'`, `'[ ]'`, `'[~]'`, `'[*] Share your story'`, `'Passed [V]'`, `'[OK]'`]) {
    assert.equal(placeholderLiterals(s).length, 1, s);
  }
  for (const s of [`const a = b[i];`, `'question-images/x.png'`, `useState<string[]>([])`, `'#6B7280'`]) {
    assert.deepEqual(placeholderLiterals(s), [], s);
  }
});

test('no placeholder glyph strings in app/ or src/ (outside the known, shrinking list)', () => {
  const problems = [];
  for (const dir of ['app', 'src']) {
    for (const file of sourceFiles(path.join(root, dir))) {
      const rel = path.relative(root, file).split(path.sep).join('/');
      const hits = placeholdersIn(file);
      const allowed = PENDING_ELSEWHERE[rel] ?? 0;
      if (hits.length > allowed) problems.push(`${rel} (${hits.length}, allowed ${allowed}):\n    ${hits.join('\n    ')}`);
    }
  }
  assert.deepEqual(problems, []);
});

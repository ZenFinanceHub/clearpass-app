// Run: node --experimental-strip-types --test scripts/lib/displayName.test.mjs
// UX-R items 14 (friendly greeting) and 15 (leaderboard names).
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  presentableName, greetingTitle, legacyGreeting, leaderboardName, initialsFor, MAX_DISPLAY_NAME_CHARS,
} from '../../src/displayName.ts';
import { buildHomeViewModel } from '../../src/home/homeViewModel.ts';
import { getFixture } from '../../src/home/homeFixtures.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

// Synthetic only: made-up names and example.invalid addresses.
const NOT_NAMES = [
  null, undefined, '', '   ', '\n\t', 'sam@example.invalid', '  Sam.Taylor+theory@example.invalid ',
  'contact me at sam@example.invalid', 'null', 'undefined', 'Unknown', 'USER', 'learner', 'Anonymous',
  'user48213', 'User7', '-', '...', '123', '@sam', 'n/a',
];

test('not presentable: empty, email-like, placeholders and auto-generated names', () => {
  for (const raw of NOT_NAMES) assert.equal(presentableName(raw), null, JSON.stringify(raw));
});

test('presentable names are kept (trimmed, whitespace collapsed), including emoji and non-Latin', () => {
  assert.equal(presentableName('Sam'), 'Sam');
  assert.equal(presentableName('  Sam   Taylor '), 'Sam Taylor');
  assert.equal(presentableName('Zoë 🚗'), 'Zoë 🚗');
  assert.equal(presentableName('李小龙'), '李小龙');
  assert.equal(presentableName('sam_t99'), 'sam_t99');
  assert.equal(presentableName('🦔'), '🦔');
});

test('very long names are cut to a whole-character limit with an ellipsis (no broken emoji)', () => {
  const long = 'Maximilian Alexander Featherstonehaugh-Worthington';
  const out = presentableName(long);
  assert.ok(out.endsWith('…'));
  assert.ok(Array.from(out).length <= MAX_DISPLAY_NAME_CHARS);
  const emoji = '🚗'.repeat(40);
  const cut = presentableName(emoji);
  assert.ok(cut.endsWith('…'));
  // Every character before the ellipsis is a whole car, never half a surrogate pair.
  assert.ok(Array.from(cut.slice(0, -1)).every((c) => c === '🚗'));
});

test('greetings: friendly fallback whenever there is no presentable name', () => {
  for (const raw of NOT_NAMES) {
    assert.equal(greetingTitle(raw), 'Hi there', JSON.stringify(raw));
    assert.equal(legacyGreeting(raw), 'Hey there!', JSON.stringify(raw));
  }
  assert.equal(greetingTitle('Sam'), 'Hi Sam');
  assert.equal(legacyGreeting('Sam'), 'Hey, Sam!');
});

test('Daily Coach Home view model greets with the same rule', () => {
  const now = new Date(2026, 10, 26, 12);
  const f = getFixture('established', now);
  const input = (displayName) => ({
    now, platform: 'ios', loading: false, displayName, progress: f.progress, readinessScore: 60,
    passProbability: null, dueReviewCount: 0, freeMockAvailable: false, freeDailyQuestionLimit: 10,
  });
  for (const displayName of ['sam@example.invalid', 'user48213', '  ', 'null']) {
    assert.equal(buildHomeViewModel(input(displayName)).greeting.title, 'Hi there', displayName);
  }
  assert.equal(buildHomeViewModel(input('Sam')).greeting.title, 'Hi Sam');
});

test('leaderboard: never an email or placeholder', () => {
  for (const raw of NOT_NAMES) {
    const shown = leaderboardName(raw);
    assert.equal(shown, 'ClearPass learner', JSON.stringify(raw));
    assert.ok(!shown.includes('@'));
  }
  assert.equal(leaderboardName('Sam'), 'Sam');
});

test('initials are whole characters', () => {
  assert.equal(initialsFor('Sam Taylor'), 'ST');
  assert.equal(initialsFor('sam'), 'SA');
  assert.equal(initialsFor('S🚗'), 'S🚗');
  assert.equal(initialsFor('sam@example.invalid'), '?');
  assert.equal(initialsFor(null), '?');
});

test('every greeting / leaderboard / avatar call site goes through src/displayName', () => {
  // Drift guard: the raw username must not be interpolated into a greeting or a leaderboard row.
  assert.match(read('app/(tabs)/home.tsx'), /legacyGreeting\(username\)/);
  assert.doesNotMatch(read('app/(tabs)/home.tsx'), /`Hey, \$\{username\}!`/);
  assert.match(read('src/home/homeViewModel.ts'), /greetingTitle\(input\.displayName\)/);
  const lb = read('app/(tabs)/leaderboard.tsx');
  assert.match(lb, /leaderboardName\(entry\.username\)/);
  assert.doesNotMatch(lb, /\{entry\.username\}/);
  assert.match(read('app/(tabs)/settings.tsx'), /initialsFor\(username\)/);
});

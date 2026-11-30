// UX-R round 2, Task 3: Topic Mastery must name every topic, for every account.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TOPIC_KEYS } from '../../src/readinessData.ts';
import { TOPIC_LABELS, TOPIC_SHORT_LABELS, topicMasteryRows } from '../../src/topicLabels.ts';
import fs from 'node:fs';

test('every one of the 14 topics has a non-empty full and short name', () => {
  assert.equal(TOPIC_KEYS.length, 14);
  for (const k of TOPIC_KEYS) {
    assert.ok(TOPIC_LABELS[k]?.trim(), `full label for ${k}`);
    assert.ok(TOPIC_SHORT_LABELS[k]?.trim(), `short label for ${k}`);
  }
  assert.deepEqual(Object.keys(TOPIC_LABELS).sort(), [...TOPIC_KEYS].sort());
  assert.deepEqual(Object.keys(TOPIC_SHORT_LABELS).sort(), [...TOPIC_KEYS].sort());
});

test('TOPIC_KEYS match the TopicCategory enum values in @clearpass/core', () => {
  const src = fs.readFileSync(new URL('../../../../packages/core/src/types/TopicCategory.ts', import.meta.url), 'utf8');
  const values = [...src.matchAll(/=\s*'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual([...values].sort(), [...TOPIC_KEYS].sort());
});

test('rows: all 14 topics named, in order, for a full account', () => {
  const scores = Object.fromEntries(TOPIC_KEYS.map((k, i) => [k, 40 + i]));
  const rows = topicMasteryRows(scores);
  assert.deepEqual(rows.map((r) => r.key), [...TOPIC_KEYS]);
  assert.ok(rows.every((r) => r.label && r.label === TOPIC_LABELS[r.key]));
  assert.equal(rows[0].pct, 40);
});

test('rows: older or partial progress still names all 14 topics (missing = 0%, unknown keys ignored)', () => {
  for (const scores of [undefined, null, {}, { Alertness: 85, MotorwayRules: 41 }, { 'Road Signs': 70, alertness: 50, Alertness: Number.NaN }]) {
    const rows = topicMasteryRows(scores);
    assert.equal(rows.length, 14);
    assert.ok(rows.every((r) => typeof r.label === 'string' && r.label.length > 0));
    assert.ok(rows.every((r) => Number.isFinite(r.pct) && r.pct >= 0 && r.pct <= 100));
  }
  assert.equal(topicMasteryRows({ Alertness: 85 })[0].pct, 85);
  assert.equal(topicMasteryRows({ Alertness: 140 })[0].pct, 100);
});

test('short labels are used by the instructor rows', () => {
  const rows = topicMasteryRows({}, TOPIC_SHORT_LABELS);
  assert.equal(rows.find((r) => r.key === 'RoadAndTrafficSigns').label, 'Road Signs');
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { gatedPending, pendingVersions, OWNER_GATED_VERSIONS } = require('./migrationGuard');

const table = (rows) => ['        LOCAL      |     REMOTE     |     TIME (UTC)', '  -----------------|----------------|---------------------',
  ...rows.map(([l, r, t]) => `    ${l.padEnd(14)} | ${r.padEnd(14)} | ${t}`)].join('\n');

test('D1 not yet in remote history is refused (it must not be reapplied by db push)', () => {
  const out = table([['20260907150521', '20260907150521', '2026-09-07'], ['20261130120000', '', '2026-11-30']]);
  assert.deepEqual(gatedPending(out), ['20261130120000']);
});

test('D1 recorded remotely and all gated versions recorded => nothing refused', () => {
  const out = table(OWNER_GATED_VERSIONS.map((v) => [v, v, 'x']));
  assert.deepEqual(gatedPending(out), []);
});

test('later owner-batch migrations pending are refused too', () => {
  const out = table([['20261201100000', '', 'x'], ['20261201130000', '', 'x']]);
  assert.deepEqual(gatedPending(out), ['20261201100000', '20261201130000']);
});

test('an ordinary new migration is not blocked by the guard', () => {
  const out = table([['20261215090000', '', 'x'], ['20261130120000', '20261130120000', 'x']]);
  assert.deepEqual(pendingVersions(out), ['20261215090000']);
  assert.deepEqual(gatedPending(out), []);
});

test('remote-only rows (no local file) are not pending', () => {
  assert.deepEqual(pendingVersions(table([['', '20260101000000', 'x'], ['20260102000000', '20260102000000', 'x']])), []);
});

test('unparseable or empty output fails closed', () => {
  for (const bad of ['', 'error: connection refused', 'no table here\nat all']) assert.throws(() => gatedPending(bad), /refusing to push/);
});

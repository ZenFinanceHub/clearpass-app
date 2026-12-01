'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { deleteAnalyticsForUser } = require('./accountAnalyticsDeletion');

// A tiny in-memory funnel_events with the query-builder surface the module uses.
function fakeAdmin(rows, { failOn } = {}) {
  const table = rows.map((r, i) => ({ id: i + 1, ...r }));
  const calls = [];
  function builder() {
    const q = { op: 'select', filters: [], range: null };
    const run = () => {
      const match = table.filter((r) => q.filters.every((f) => f(r)));
      if (failOn && failOn === q.op) return { data: null, error: { code: 'XX000', message: 'boom' } };
      if (q.op === 'delete') {
        for (const r of match) table.splice(table.indexOf(r), 1);
        calls.push({ op: 'delete', n: match.length });
        return { data: null, error: null };
      }
      const [a, b] = q.range || [0, match.length - 1];
      return { data: match.slice(a, b + 1).map((r) => ({ anon_id: r.anon_id })), error: null };
    };
    const api = {
      select() { q.op = 'select'; return api; },
      delete() { q.op = 'delete'; return api; },
      eq(col, v) { q.filters.push((r) => r[col] === v); return api; },
      is(col, v) { q.filters.push((r) => r[col] === v); return api; },
      in(col, vs) { q.filters.push((r) => vs.includes(r[col])); return api; },
      order() { return api; },
      range(a, b) { q.range = [a, b]; return api; },
      then(res, rej) { return Promise.resolve(run()).then(res, rej); },
    };
    return api;
  }
  return { from: (t) => { assert.equal(t, 'funnel_events'); return builder(); }, table, calls };
}

const ME = 'user-me';
const OTHER = 'user-other';

test('removes pre-sign-up rows from every device the account has used, and its own rows', async () => {
  const admin = fakeAdmin([
    { user_id: null, anon_id: 'phone-aaaaaaaa', event: 'taster_started' },   // pre-signup, device 1
    { user_id: ME, anon_id: 'phone-aaaaaaaa', event: 'onboarding_completed' },
    { user_id: null, anon_id: 'tablet-bbbbbbb', event: 'taster_started' },   // pre-signup, device 2
    { user_id: ME, anon_id: 'tablet-bbbbbbb', event: 'paywall_viewed' },
    { user_id: null, anon_id: 'stranger-cccccc', event: 'taster_started' },  // unrelated device
    { user_id: OTHER, anon_id: 'stranger-cccccc', event: 'paywall_viewed' },
  ]);
  const r = await deleteAnalyticsForUser(admin, ME);
  assert.deepEqual(r, { ok: true, devices: 2 });
  assert.deepEqual(admin.table.map((x) => x.anon_id + '/' + x.user_id), ['stranger-cccccc/null', 'stranger-cccccc/user-other']);
});

test('shared device: another account\'s rows are untouched, only account-less rows are removed', async () => {
  const admin = fakeAdmin([
    { user_id: ME, anon_id: 'shared-device-1', event: 'a' },
    { user_id: OTHER, anon_id: 'shared-device-1', event: 'b' },
    { user_id: null, anon_id: 'shared-device-1', event: 'c' },
  ]);
  await deleteAnalyticsForUser(admin, ME);
  assert.deepEqual(admin.table.map((x) => x.user_id), [OTHER]);
});

test('the identifiers come from the database, never from a caller: an account with no rows deletes nothing', async () => {
  const admin = fakeAdmin([
    { user_id: null, anon_id: 'victim-device-1', event: 'taster_started' },
    { user_id: OTHER, anon_id: 'victim-device-1', event: 'x' },
  ]);
  const r = await deleteAnalyticsForUser(admin, ME);
  assert.deepEqual(r, { ok: true, devices: 0 });
  assert.equal(admin.table.length, 2);
});

test('server-written billing markers do not count as device identifiers', async () => {
  const admin = fakeAdmin([
    { user_id: ME, anon_id: 'revenuecat:evt-1', event: 'iap_trial_started' },
    { user_id: null, anon_id: 'revenuecat:evt-1', event: 'unrelated-lookalike' },
  ]);
  const r = await deleteAnalyticsForUser(admin, ME);
  assert.equal(r.devices, 0);
  assert.deepEqual(admin.table.map((x) => x.event), ['unrelated-lookalike']); // own marker gone via user_id
});

test('many devices and many rows are paged and chunked', async () => {
  const rows = [];
  for (let i = 0; i < 250; i++) {
    rows.push({ user_id: ME, anon_id: `device-${String(i).padStart(4, '0')}`, event: 'e' });
    rows.push({ user_id: null, anon_id: `device-${String(i).padStart(4, '0')}`, event: 'pre' });
  }
  rows.push({ user_id: null, anon_id: 'untouched-device', event: 'pre' });
  const admin = fakeAdmin(rows);
  const r = await deleteAnalyticsForUser(admin, ME);
  assert.equal(r.devices, 250);
  assert.deepEqual(admin.table.map((x) => x.anon_id), ['untouched-device']);
});

test('fails closed (so the caller keeps the account and a retry can link again)', async () => {
  for (const failOn of ['select', 'delete']) {
    const admin = fakeAdmin([{ user_id: ME, anon_id: 'phone-aaaaaaaa', event: 'x' }], { failOn });
    const r = await deleteAnalyticsForUser(admin, ME);
    assert.equal(r.ok, false, failOn);
  }
});

test('a missing table is not an error; an empty user id is refused', async () => {
  const admin = { from: () => { const b = { select: () => b, eq: () => b, order: () => b, range: () => Promise.resolve({ data: null, error: { code: '42P01' } }) }; return b; } };
  assert.deepEqual(await deleteAnalyticsForUser(admin, ME), { ok: true, devices: 0 });
  assert.equal((await deleteAnalyticsForUser(fakeAdmin([]), '')).ok, false);
});

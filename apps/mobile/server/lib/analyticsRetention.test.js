'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { RETENTION_MONTHS, retentionCutoff, purgeOldFunnelEvents } = require('./analyticsRetention');

test('retention is 14 months', () => assert.equal(RETENTION_MONTHS, 14));

test('cutoff is 14 calendar months back, clamped to month length', () => {
  assert.equal(retentionCutoff(new Date('2026-12-15T10:00:00Z')).toISOString(), '2025-10-15T10:00:00.000Z');
  assert.equal(retentionCutoff(new Date('2026-04-30T00:00:00Z')).toISOString(), '2025-02-28T00:00:00.000Z');
  assert.equal(retentionCutoff(new Date('2028-04-30T00:00:00Z')).toISOString(), '2027-02-28T00:00:00.000Z');
  assert.equal(retentionCutoff(new Date('2027-03-31T00:00:00Z')).toISOString(), '2026-01-31T00:00:00.000Z');
  assert.equal(retentionCutoff(new Date('2026-01-10T00:00:00Z')).toISOString(), '2024-11-10T00:00:00.000Z');
});

function fakeAdmin(rows, { failDelete = false } = {}) {
  const table = rows.map((r, i) => ({ id: i + 1, ...r }));
  const from = () => {
    const q = { op: 'select', cutoff: null, ids: null, limit: Infinity };
    const run = () => {
      if (q.op === 'delete') {
        if (failDelete) return { error: { message: 'boom' } };
        for (const id of q.ids) table.splice(table.findIndex((r) => r.id === id), 1);
        return { error: null };
      }
      const m = table.filter((r) => r.created_at < q.cutoff).slice(0, q.limit);
      return { data: m.map((r) => ({ id: r.id })), error: null };
    };
    const api = {
      select() { return api; },
      delete() { q.op = 'delete'; return api; },
      lt(_c, v) { q.cutoff = v; return api; },
      in(_c, ids) { q.ids = ids; return api; },
      order() { return api; },
      limit(n) { q.limit = n; return api; },
      then(res, rej) { return Promise.resolve(run()).then(res, rej); },
    };
    return api;
  };
  return { from, table };
}

const NOW = new Date('2026-12-15T00:00:00Z');

test('deletes only rows older than the cutoff, all event types alike (no marker exemption)', async () => {
  const admin = fakeAdmin([
    { created_at: '2025-10-14T23:59:59Z', event: 'taster_started' },
    { created_at: '2025-10-01T00:00:00Z', event: 'iap_trial_started' },       // marker: not exempt
    { created_at: '2025-10-15T00:00:00Z', event: 'paywall_viewed' },          // exactly at cutoff: kept
    { created_at: '2026-12-01T00:00:00Z', event: 'paywall_viewed' },
  ]);
  const r = await purgeOldFunnelEvents(admin, NOW);
  assert.equal(r.ok, true);
  assert.equal(r.deleted, 2);
  assert.equal(admin.table.length, 2);
  assert.ok(!admin.table.some((x) => x.event === 'iap_trial_started'));
});

test('large backlogs are deleted in batches and the run reports when more remain', async () => {
  const rows = Array.from({ length: 2500 }, () => ({ created_at: '2024-01-01T00:00:00Z', event: 'e' }));
  const admin = fakeAdmin(rows);
  const r = await purgeOldFunnelEvents(admin, NOW);
  assert.equal(r.deleted, 2500);
  assert.equal(r.more, false);
  assert.equal(admin.table.length, 0);
});

test('nothing to delete, and a failing delete is reported, not hidden', async () => {
  assert.deepEqual((await purgeOldFunnelEvents(fakeAdmin([{ created_at: '2026-12-01T00:00:00Z' }]), NOW)).deleted, 0);
  const bad = await purgeOldFunnelEvents(fakeAdmin([{ created_at: '2024-01-01T00:00:00Z' }], { failDelete: true }), NOW);
  assert.equal(bad.ok, false);
});

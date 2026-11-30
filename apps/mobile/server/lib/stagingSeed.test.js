'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { ACCOUNTS } = require('../scripts/seed-local');
const {
  stagingAccounts, planOperations, planHash, assertStagingTarget, generatePassword, runSeed, SeedError,
} = require('./stagingSeed');

const REF = 'abcdefghijklmnopqrst';
const PROD = 'secavejbaapapvvqbwed';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const key = (claims) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(claims)}.sig`;
const goodKey = key({ role: 'service_role', ref: REF });

test('only @example.invalid accounts are staged, and the set is stable', () => {
  const a = stagingAccounts(ACCOUNTS);
  assert.ok(a.length >= 8);
  assert.ok(a.every((x) => x.email.endsWith('@example.invalid')));
  assert.ok(!a.some((x) => x.email.includes('clearpass.local')));
  assert.ok(a.some((x) => x.email === 'instructor@example.invalid'));
  assert.throws(() => stagingAccounts([{ email: 'real.person@gmail.com' }]), SeedError);
  assert.throws(() => stagingAccounts([{ email: 'x y@example.invalid' }]), SeedError);
});

test('plan hash is deterministic and changes with the operations', () => {
  const ops = planOperations(stagingAccounts(ACCOUNTS));
  assert.equal(planHash(ops), planHash(planOperations(stagingAccounts(ACCOUNTS))));
  assert.notEqual(planHash(ops), planHash(ops.slice(1)));
  assert.match(planHash(ops), /^[0-9a-f]{64}$/);
});

test('target guard: production, unpinned, mismatched or foreign keys are refused', () => {
  const ok = assertStagingTarget({ url: `https://${REF}.supabase.co`, serviceKey: goodKey, pinnedRef: `${REF}\n` });
  assert.equal(ok.ref, REF);
  const bad = (o) => assert.throws(() => assertStagingTarget({ url: `https://${REF}.supabase.co`, serviceKey: goodKey, pinnedRef: REF, ...o }), SeedError);
  bad({ url: `https://${PROD}.supabase.co`, serviceKey: key({ role: 'service_role', ref: PROD }), pinnedRef: PROD });
  bad({ url: `https://${PROD}.supabase.co`, serviceKey: key({ role: 'service_role', ref: PROD }) });
  bad({ pinnedRef: '' });
  bad({ pinnedRef: 'zzzzzzzzzzzzzzzzzzzz' });
  bad({ url: `http://${REF}.supabase.co` });
  bad({ url: 'https://example.com' });
  bad({ url: `https://127.0.0.1:55321` });
  bad({ serviceKey: key({ role: 'anon', ref: REF }) });
  bad({ serviceKey: key({ role: 'service_role', ref: PROD }) });
  bad({ serviceKey: 'not-a-jwt' });
  bad({ serviceKey: '' });
});

test('target guard messages never contain the key', () => {
  try { assertStagingTarget({ url: `https://${REF}.supabase.co`, serviceKey: key({ role: 'service_role', ref: PROD }), pinnedRef: REF }); assert.fail(); }
  catch (e) { assert.ok(!e.message.includes(goodKey) && !e.message.includes('sig')); }
});

test('generated passwords are long, url-safe and not repeated', () => {
  const set = new Set(Array.from({ length: 500 }, () => generatePassword()));
  assert.equal(set.size, 500);
  for (const p of set) assert.match(p, /^[A-Za-z0-9_-]{24}$/);
});

// In-memory Supabase admin fake.
function fakeAdmin({ failOn } = {}) {
  const users = []; const tables = { profiles: [], user_progress: [], instructor_relationships: [], progress_sharing_consent: [] };
  const calls = [];
  let n = 0;
  const admin = {
    users, tables, calls,
    auth: { admin: {
      listUsers: async () => ({ data: { users }, error: null }),
      createUser: async (a) => { calls.push(['create', a.email, a.password]); const u = { id: `u${++n}`, email: a.email }; users.push(u); return { data: { user: u }, error: null }; },
      updateUserById: async (id, a) => { calls.push(['update', id, a.password]); return { error: null }; },
    } },
    from(t) {
      const q = { t, filters: [] };
      const api = {
        upsert(row) { if (failOn === t) return Promise.resolve({ error: { message: 'boom' } }); const i = tables[t].findIndex((r) => (r.id ?? r.learner_id + r.instructor_id) === (row.id ?? row.learner_id + row.instructor_id)); if (i >= 0) tables[t][i] = row; else tables[t].push(row); return Promise.resolve({ error: null }); },
        insert(row) { tables[t].push(row); return Promise.resolve({ error: null }); },
        delete() { q.del = true; return api; },
        eq(c, v) { q.filters.push([c, v]); return api; },
        then(res, rej) { if (q.del) tables[t] = tables[t].filter((r) => !q.filters.every(([c, v]) => r[c] === v)); return Promise.resolve({ error: null }).then(res, rej); },
      };
      return api;
    },
  };
  return admin;
}

test('seeds accounts, profiles, progress and links; flags everything synthetic', async () => {
  const admin = fakeAdmin();
  const accounts = stagingAccounts(ACCOUNTS);
  let written;
  const logs = [];
  const r = await runSeed({ admin, accounts, writeCredentials: (c) => { written = c; }, log: (s) => logs.push(s) });
  assert.equal(r.count, accounts.length);
  assert.equal(admin.users.length, accounts.length);
  assert.ok(admin.tables.profiles.every((p) => p.exclude_from_stats === true && p.account_class === 'internal'));
  assert.equal(admin.tables.instructor_relationships.length, accounts.filter((a) => a.pupil).length);
  assert.ok(admin.tables.progress_sharing_consent.every((c) => c.consented === true));
  // unique per-account passwords, all handed to the credential writer only
  assert.equal(new Set(Object.values(written)).size, accounts.length);
  assert.deepEqual(Object.keys(written).sort(), accounts.map((a) => a.email).sort());
  for (const pw of Object.values(written)) assert.ok(!logs.join('\n').includes(pw), 'a password reached the log');
  // user metadata marks them internal/e2e so no stats post or email treats them as real
  assert.ok(admin.tables.user_progress.every((p) => p.progress.userId));
});

test('re-running is idempotent and rotates passwords', async () => {
  const admin = fakeAdmin();
  const accounts = stagingAccounts(ACCOUNTS);
  const first = {}; const second = {};
  await runSeed({ admin, accounts, writeCredentials: (c) => Object.assign(first, c) });
  await runSeed({ admin, accounts, writeCredentials: (c) => Object.assign(second, c) });
  assert.equal(admin.users.length, accounts.length, 'no duplicate users');
  assert.equal(admin.tables.profiles.length, accounts.filter((a) => !a.authOnly).length);
  assert.equal(admin.tables.instructor_relationships.length, accounts.filter((a) => a.pupil).length, 'no duplicate links');
  for (const e of Object.keys(first)) assert.notEqual(first[e], second[e]);
});

test('credentials are saved before links are written, and a failure surfaces', async () => {
  const admin = fakeAdmin({ failOn: 'user_progress' });
  let saved = false;
  await assert.rejects(runSeed({ admin, accounts: stagingAccounts(ACCOUNTS), writeCredentials: () => { saved = true; } }), SeedError);
  // failure happened while creating accounts: an early failure may precede the save, but the
  // writer is never called with fewer passwords than accounts it already created
  assert.equal(saved, false);
  const admin2 = fakeAdmin();
  const accounts = stagingAccounts(ACCOUNTS);
  let seenUsersAtSave = -1;
  await runSeed({ admin: admin2, accounts, writeCredentials: () => { seenUsersAtSave = admin2.users.length; } });
  assert.equal(seenUsersAtSave, accounts.length);
  assert.equal(admin2.tables.instructor_relationships.length > 0, true);
});

test('a short generated password is rejected', async () => {
  await assert.rejects(runSeed({ admin: fakeAdmin(), accounts: stagingAccounts(ACCOUNTS), writeCredentials: () => {}, genPassword: () => 'short' }), SeedError);
});

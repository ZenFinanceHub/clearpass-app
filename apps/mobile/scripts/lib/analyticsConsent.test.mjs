// Run: node --experimental-strip-types --test scripts/lib/analyticsConsent.test.mjs
import test from 'node:test';
import assert from 'node:assert';
import { createConsentStore } from '../../src/analyticsConsentCore.ts';
import {
  mayCollect, parseConsent, EVENT_PROPS, EXTENDED_EVENTS, SERVER_MARKER_EVENTS,
  ANALYTICS_STORAGE_KEYS, CONSENT_STORAGE_KEY,
} from '../../src/analyticsEvents.ts';

function memoryStore(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: async (k) => (data.has(k) ? data.get(k) : null),
    setItem: async (k, v) => { data.set(k, v); },
    multiRemove: async (ks) => { for (const k of ks) data.delete(k); },
  };
}

const ALL_EVENTS = Object.keys(EVENT_PROPS);

test('audit: 33 client events (19 original + 14 extended), every one needs consent', () => {
  assert.equal(ALL_EVENTS.length, 33);
  assert.equal(EXTENDED_EVENTS.length, 14);
  for (const ev of ALL_EVENTS) {
    for (const ext of [false, true]) {
      assert.equal(mayCollect(ev, ext, null), false, `${ev} undecided, extended=${ext}`);
      assert.equal(mayCollect(ev, ext, 'denied'), false, `${ev} denied, extended=${ext}`);
    }
  }
});

test('with consent: original events log; extended events additionally need the extended flag', () => {
  for (const ev of ALL_EVENTS) {
    const extended = EXTENDED_EVENTS.includes(ev);
    assert.equal(mayCollect(ev, false, 'granted'), !extended, `${ev} flag off`);
    assert.equal(mayCollect(ev, true, 'granted'), true, `${ev} flag on`);
  }
});

test('server marker events are not client events (and so not gated by client consent)', () => {
  for (const m of SERVER_MARKER_EVENTS) assert.ok(!ALL_EVENTS.includes(m), m);
});

test('parseConsent only accepts the two exact words', () => {
  assert.equal(parseConsent('granted'), 'granted');
  assert.equal(parseConsent('denied'), 'denied');
  for (const bad of [null, undefined, '', 'true', '1', 'GRANTED', 'yes', '{"a":1}']) assert.equal(parseConsent(bad), null);
});

test('nothing decided: reads as not granted and writes nothing', async () => {
  const mem = memoryStore();
  const c = createConsentStore(mem);
  assert.equal(await c.get(), null);
  assert.equal(await c.has(), false);
  assert.equal(mem.data.size, 0, 'no analytics identifier or marker before consent');
});

test('a corrupt or unreadable consent record means no consent', async () => {
  assert.equal(await createConsentStore(memoryStore({ [CONSENT_STORAGE_KEY]: 'maybe' })).has(), false);
  const broken = { getItem: async () => { throw new Error('storage'); }, setItem: async () => {}, multiRemove: async () => {} };
  assert.equal(await createConsentStore(broken).has(), false);
});

test('grant is remembered across launches; refusal is remembered too', async () => {
  const mem = memoryStore();
  await createConsentStore(mem).set('granted');
  assert.equal(await createConsentStore(mem).has(), true);
  await createConsentStore(mem).set('denied');
  assert.equal(await createConsentStore(mem).has(), false);
  assert.equal(await createConsentStore(mem).get(), 'denied');
});

test('withdrawal stops collection at once and removes the identifier and flags', async () => {
  const mem = memoryStore({ [CONSENT_STORAGE_KEY]: 'granted' });
  for (const k of ANALYTICS_STORAGE_KEYS) mem.data.set(k, 'x');
  const c = createConsentStore(mem);
  assert.equal(await c.has(), true);
  const seen = [];
  c.subscribe((v) => seen.push(v));
  await c.set('denied');
  assert.equal(await c.has(), false);
  assert.deepEqual(seen, ['denied']);
  for (const k of ANALYTICS_STORAGE_KEYS) assert.equal(mem.data.has(k), false, `${k} removed`);
  assert.equal(mem.data.get(CONSENT_STORAGE_KEY), 'denied', 'the choice itself is kept');
  assert.equal(mayCollect('taster_started', true, await c.get()), false);
});

test('refusing at onboarding leaves no analytics keys behind', async () => {
  const mem = memoryStore();
  await createConsentStore(mem).set('denied');
  assert.deepEqual([...mem.data.keys()], [CONSENT_STORAGE_KEY]);
});

test('a choice made while the stored value is still loading wins', async () => {
  let release;
  const slow = memoryStore({ [CONSENT_STORAGE_KEY]: 'granted' });
  slow.getItem = (k) => new Promise((r) => { release = () => r(slow.data.get(k) ?? null); });
  const c = createConsentStore(slow);
  const pending = c.get();
  await c.set('denied');
  release();
  assert.equal(await pending, 'denied');
  assert.equal(await c.has(), false);
});

test('granting does not itself create an identifier (that happens on first event)', async () => {
  const mem = memoryStore();
  await createConsentStore(mem).set('granted');
  assert.deepEqual([...mem.data.keys()], [CONSENT_STORAGE_KEY]);
});

// ── One-time prompt for existing users ──────────────────────────────────────
import { shouldPromptExistingUser, PROMPTED_STORAGE_KEY } from '../../src/analyticsEvents.ts';

test('prompt only while undecided and not yet asked; refusing, allowing or an unloaded state never prompt', () => {
  assert.equal(shouldPromptExistingUser(null, false), true);
  assert.equal(shouldPromptExistingUser(null, true), false);        // asked once already
  assert.equal(shouldPromptExistingUser('granted', false), false);
  assert.equal(shouldPromptExistingUser('denied', false), false);
  assert.equal(shouldPromptExistingUser(undefined, false), false);   // still loading
  assert.equal(shouldPromptExistingUser(null, undefined), false);    // prompt flag still loading
});

test('prompted flag: remembered; unreadable storage counts as asked; it is not an analytics key', async () => {
  const mem = memoryStore();
  const c = createConsentStore(mem);
  assert.equal(await c.wasPrompted(), false);
  await c.markPrompted();
  assert.equal(await createConsentStore(mem).wasPrompted(), true);
  assert.ok(!ANALYTICS_STORAGE_KEYS.includes(PROMPTED_STORAGE_KEY));
  const broken = { getItem: async () => { throw new Error('x'); }, setItem: async () => { throw new Error('x'); }, multiRemove: async () => {} };
  assert.equal(await createConsentStore(broken).wasPrompted(), true);
  await createConsentStore(broken).markPrompted(); // must not throw
});

test('dismissing ("decide later") records nothing but the prompted flag; analytics stay off', async () => {
  const mem = memoryStore();
  const c = createConsentStore(mem);
  await c.markPrompted();
  assert.equal(await c.has(), false);
  assert.equal(await c.get(), null);
  assert.deepEqual([...mem.data.keys()], [PROMPTED_STORAGE_KEY]);
});

test('withdrawing after the prompt keeps the prompted flag so it never reappears', async () => {
  const mem = memoryStore();
  const c = createConsentStore(mem);
  await c.markPrompted();
  await c.set('granted');
  await c.set('denied');
  assert.equal(mem.data.get(PROMPTED_STORAGE_KEY), '1');
});

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { loadStagingCredentials, parseTemplate, PRODUCTION_PROJECT_REF } = require('../scripts/lib/stagingCreds');
const { queryReadOnly, assertReadOnlySql, batchHash, planBatch, applyBatch } = require('../scripts/lib/stagingPsql');

const REF = 'abcdefghijklmnopqrst';
const GOOD = `postgresql://postgres.${REF}:[YOUR-PASSWORD]@aws-0-eu-west-1.pooler.supabase.com:5432/postgres`;
const PASSWORD = 'Zq8-fake-pass-1234';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'staging-tools-'));
}
function envFile(dir, { template = GOOD, password = PASSWORD, mode = 0o600 } = {}) {
  const p = path.join(dir, 'staging-db.env');
  fs.writeFileSync(p, `SUPABASE_DB_PASSWORD=${password}\nSUPABASE_DB_URL_TEMPLATE=${template}\n`, { mode });
  fs.chmodSync(p, mode);
  return p;
}

test('parseTemplate accepts only a session-pooler staging URL', () => {
  const t = parseTemplate(GOOD);
  assert.equal(t.ref, REF);
  assert.equal(t.port, 5432);
  const bad = (tpl, re) => assert.throws(() => parseTemplate(tpl), re);
  bad(GOOD.replace(':5432', ':6543'), /port 5432/);
  bad(GOOD.replace('aws-0-eu-west-1.pooler.supabase.com', `db.${REF}.supabase.co`), /pooler/);
  bad(GOOD.replace(REF, PRODUCTION_PROJECT_REF), /PRODUCTION/);
  bad(`${GOOD}?note=${PRODUCTION_PROJECT_REF}`, /PRODUCTION/);
  bad(GOOD.replace(`postgres.${REF}`, 'postgres'), /project ref/);
  bad(GOOD.replace(':5432/postgres', ':5432/other'), /database name/);
  bad(GOOD.replace('[YOUR-PASSWORD]', 'literal'), /placeholder/);
  bad('mysql://u:[YOUR-PASSWORD]@h:5432/x', /postgres URL/);
});

test('loadStagingCredentials: file mode, pin and production-file protections', () => {
  const dir = tmp();
  const pinPath = path.join(dir, 'pin');
  assert.throws(() => loadStagingCredentials({ envPath: envFile(dir, { mode: 0o644 }), pinPath }), /chmod 600/);
  const ok = loadStagingCredentials({ envPath: envFile(dir), pinPath });
  assert.equal(ok.target.pinned, false);
  assert.throws(() => loadStagingCredentials({ envPath: envFile(dir), pinPath, requirePin: true }), /no pinned/);
  fs.writeFileSync(pinPath, 'zzzzzzzzzzzzzzzzzzzz\n', { mode: 0o600 });
  assert.throws(() => loadStagingCredentials({ envPath: envFile(dir), pinPath }), /does not match the pinned/);
  fs.writeFileSync(pinPath, `${REF}\n`, { mode: 0o600 });
  assert.equal(loadStagingCredentials({ envPath: envFile(dir), pinPath, requirePin: true }).target.pinned, true);
  const prodEnv = path.join(os.homedir(), '.config', 'clearpass', 'db.env');
  assert.throws(() => loadStagingCredentials({ envPath: prodEnv, pinPath }), /production credentials/);
  assert.throws(() => loadStagingCredentials({ envPath: path.join(dir, 'missing'), pinPath }), /not found/);
});

test('child environment carries the secret; scrub removes it from output', () => {
  const dir = tmp();
  const c = loadStagingCredentials({ envPath: envFile(dir), pinPath: path.join(dir, 'pin') });
  const env = c.childEnv();
  assert.equal(env.PGPASSWORD, PASSWORD);
  assert.equal(env.PGSSLMODE, 'require');
  assert.ok(!Object.values(env).some((v) => String(v).includes('postgresql://')));
  assert.ok(!('SUPABASE_DB_PASSWORD' in env));
  const out = c.scrub(`fail for ${PASSWORD} at ${env.PGHOST} user ${env.PGUSER} ${REF}`);
  for (const secret of [PASSWORD, env.PGHOST, env.PGUSER, REF]) assert.ok(!out.includes(secret));
  assert.ok(!JSON.stringify(c.target).includes(PASSWORD));
  assert.ok(!c.target.masked.includes(REF));
});

test('read-only SQL guard refuses transaction control and meta-commands', () => {
  assertReadOnlySql('select 1');
  for (const s of ['commit; drop table x', 'select 1; end', 'rollback', 'set session characteristics as transaction read write', 'begin', '\\! id', 'reset all', '']) {
    assert.throws(() => assertReadOnlySql(s), /read-only|empty/, s);
  }
});

test('psql child: no secret in argv, secret only in env, read-only wrapper on stdin', () => {
  const dir = tmp();
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const log = path.join(dir, 'call.json');
  fs.writeFileSync(path.join(bin, 'psql'),
    `#!/usr/bin/env node\nconst fs=require('fs');let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{fs.writeFileSync(${JSON.stringify(log)},JSON.stringify({argv:process.argv.slice(2),pw:process.env.PGPASSWORD,keys:Object.keys(process.env),stdin:s}));console.log('1');});\n`,
    { mode: 0o755 });
  const c = loadStagingCredentials({ envPath: envFile(dir), pinPath: path.join(dir, 'pin') });
  const saved = process.env.PATH;
  process.env.PATH = `${bin}:${saved}`;
  try {
    assert.deepEqual(queryReadOnly(c, 'select 1'), ['1']);
  } finally {
    process.env.PATH = saved;
  }
  const call = JSON.parse(fs.readFileSync(log, 'utf8'));
  assert.equal(call.pw, PASSWORD);
  assert.ok(!call.argv.join(' ').includes(PASSWORD));
  assert.ok(!call.argv.join(' ').includes(REF));
  assert.ok(!call.keys.includes('SUPABASE_DB_PASSWORD'));
  assert.match(call.stdin, /^begin read only;/);
  assert.match(call.stdin, /rollback;\s*$/);
});

test('batch hash changes with content/order; plan flags destructive statements', () => {
  const dir = tmp();
  const a = path.join(dir, '001_a.sql');
  const b = path.join(dir, '002_b.sql');
  fs.writeFileSync(a, 'create table t (i int);');
  fs.writeFileSync(b, '-- drop table commented;\nselect 1;');
  const h1 = batchHash([a, b]);
  assert.equal(h1, batchHash([a, b]));
  assert.notEqual(h1, batchHash([b, a]));
  assert.deepEqual(planBatch([a, b]).flags, []);
  fs.writeFileSync(b, 'drop table t;');
  assert.notEqual(h1, batchHash([a, b]));
  assert.ok(planBatch([a, b]).flags.some((f) => f.startsWith('002_b.sql')));
});

test('applyBatch refuses without pin, opt-in variable and the exact approved hash (before any connection)', () => {
  const dir = tmp();
  const f = path.join(dir, '001.sql');
  fs.writeFileSync(f, 'select 1;');
  const hash = batchHash([f]);
  const pinPath = path.join(dir, 'pin');
  const unpinned = loadStagingCredentials({ envPath: envFile(dir), pinPath });
  assert.throws(() => applyBatch(unpinned, [f], hash, { CLEARPASS_STAGING_WRITES: 'yes' }), /pinned/);
  fs.writeFileSync(pinPath, `${REF}\n`, { mode: 0o600 });
  const pinned = loadStagingCredentials({ envPath: envFile(dir), pinPath });
  assert.throws(() => applyBatch(pinned, [f], hash, {}), /CLEARPASS_STAGING_WRITES/);
  assert.throws(() => applyBatch(pinned, [f], 'deadbeef', { CLEARPASS_STAGING_WRITES: 'yes' }), /approved-hash/);
  assert.throws(() => applyBatch(pinned, [f], '', { CLEARPASS_STAGING_WRITES: 'yes' }), /approved-hash/);
});

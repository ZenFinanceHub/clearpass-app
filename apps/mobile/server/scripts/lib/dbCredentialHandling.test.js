'use strict';

// SEC-TOOL-1 tests. SYNTHETIC credentials only; no hosted connection of any
// kind. A tiny fake Postgres server on a UNIX-DOMAIN SOCKET in a private temp
// directory (the sandbox blocks loopback TCP and we do not work around that; a
// socket directory is a normal PGHOST value; separate process) demands a
// cleartext password and records what the client sent, so we prove that psql
// and the real Supabase CLI authenticate with an environment-only password
// while nothing secret is in argv.
//
//   cd apps/mobile/server && npm run test:db-tooling

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const util = require('util');
const cp = require('child_process');

const REAL_SPAWN_SYNC = cp.spawnSync;
const SYNTH_USER = 'postgres.abcdefghijklmnopqrst';
const SYNTH_PW = "S3c/ret:p@ss w+rd%41#&?=~'\"";
const SYNTH_NEEDLES = () => [
  SYNTH_PW, encodeURIComponent(SYNTH_PW), encodeURI(SYNTH_PW),
  encodeURIComponent(SYNTH_PW).replace(/%20/g, '+'), SYNTH_USER,
];

function tmp() { return fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'cp-dbtest-')); }

function writeCredFile(dir, { port = 5432, host = '127.0.0.1', mode = 0o600, extra = '', password = SYNTH_PW, template } = {}) {
  const f = path.join(dir, 'db.env');
  const t = template || `postgresql://${SYNTH_USER}:[YOUR-PASSWORD]@${host}:${port}/postgres?sslmode=disable`;
  fs.writeFileSync(f, `SUPABASE_DB_PASSWORD=${password}\nSUPABASE_DB_URL_TEMPLATE=${t}\n${extra}`);
  fs.chmodSync(f, mode);
  return f;
}

const FAKE_SERVER_SRC = `
const net = require('net');
const srv = net.createServer((sock) => {
  let buf = Buffer.alloc(0), stage = 'startup', info = {};
  const err = () => { const m = Buffer.concat([Buffer.from('SFATAL\\0C28P01\\0Mtest-server\\0\\0')]);
    const h = Buffer.alloc(5); h.write('E'); h.writeInt32BE(m.length + 4, 1); sock.end(Buffer.concat([h, m])); };
  sock.on('error', () => {});
  sock.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      if (stage === 'startup') {
        if (buf.length < 8) return;
        const len = buf.readInt32BE(0), code = buf.readInt32BE(4);
        if (code === 80877103) { sock.write('N'); buf = buf.slice(8); continue; }   // refuse TLS
        if (buf.length < len) return;
        const parts = buf.slice(8, len).toString().split('\\0');
        for (let i = 0; i + 1 < parts.length; i += 2) if (parts[i]) info[parts[i]] = parts[i + 1];
        buf = buf.slice(len); stage = 'password';
        const r = Buffer.alloc(9); r.write('R'); r.writeInt32BE(8, 1); r.writeInt32BE(3, 5); sock.write(r);   // cleartext
      } else {
        if (buf.length < 5) return;
        const len = buf.readInt32BE(1);
        if (buf.length < len + 1) return;
        info.password = buf.slice(5, len).toString().replace(/\\0$/, '');
        console.log('CAP ' + JSON.stringify(info)); err(); return;
      }
    }
  });
});
srv.listen(process.env.SOCK_DIR + '/.s.PGSQL.5432', () => console.log('PORT 5432'));
`;

// AF_UNIX paths are limited to ~108 bytes; fall back to the memory-backed /dev/shm when TMPDIR is long.
function shortTmpRoot() {
  const t = os.tmpdir();
  return t.length + '/cps-XXXXXX/.s.PGSQL.5432'.length < 100 ? t : '/dev/shm';
}

function startFakeServer() {
  return new Promise((resolve, reject) => {
    const sockDir = fs.mkdtempSync(path.join(shortTmpRoot(), 'cps-'));
    const child = cp.spawn(process.execPath, ['-e', FAKE_SERVER_SRC], { env: { ...process.env, SOCK_DIR: sockDir }, stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.on('exit', () => { if (!child._ready) reject(new Error('fake server failed to start')); });
    child.stdout.on('data', (d) => {
      out += d;
      const m = /PORT (\d+)/.exec(out);
      if (m && !child._ready) { child._ready = true; resolve({ child, sockDir, port: Number(m[1]), captured: () => out.split('\n').filter((l) => l.startsWith('CAP ')).map((l) => JSON.parse(l.slice(4))) }); }
    });
  });
}

// Best-effort second line of evidence: a separate process scans /proc/*/cmdline
// for the needles while the tool runs. (The deterministic proof is the spawn spy.)
function startSampler(needles) {
  const src = `
    const fs = require('fs'); const needles = JSON.parse(process.env.NEEDLES); let hits = 0;
    process.on('SIGTERM', () => { console.log('HITS ' + hits); process.exit(0); });
    function scan() { for (const p of fs.readdirSync('/proc')) { if (!/^\\d+$/.test(p) || +p === process.pid) continue;
      let c; try { c = fs.readFileSync('/proc/' + p + '/cmdline', 'latin1'); } catch { continue; }
      if (needles.some((n) => c.includes(n))) hits++; } }
    setInterval(scan, 3);`;
  const child = cp.spawn(process.execPath, ['-e', src], { env: { NEEDLES: JSON.stringify(needles) }, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  return { stop: () => new Promise((r) => { child.on('close', () => r(Number((/HITS (\d+)/.exec(out) || [0, -1])[1]))); child.kill('SIGTERM'); }) };
}

// Load the modules with a spy on spawnSync so we can inspect argv/env/input exactly.
function loadWithSpy() {
  const calls = [];
  cp.spawnSync = (...a) => { calls.push({ cmd: a[0], args: a[1], opts: a[2] }); return REAL_SPAWN_SYNC(...a); };
  for (const m of ['./runPsql', './runSupabaseCli', './dbCreds']) delete require.cache[require.resolve(m)];
  const mods = { psql: require('./runPsql'), cli: require('./runSupabaseCli'), creds: require('./dbCreds') };
  return { calls, mods, restore: () => { cp.spawnSync = REAL_SPAWN_SYNC; } };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- loader ----
test('loader: accepts a 0600 synthetic file', () => {
  const { mods, restore } = loadWithSpy();
  try {
    const c = mods.creds.loadDbCredentialsFromForTest(writeCredFile(tmp()));
    assert.equal(c.cliDbUrl, 'postgresql:///postgres');
  } finally { restore(); }
});

test('loader: refuses unsafe files and unexpected shapes (fail closed)', () => {
  const { mods, restore } = loadWithSpy();
  const load = (f) => mods.creds.loadDbCredentialsFromForTest(f);
  try {
    const d = tmp();
    for (const mode of [0o640, 0o644, 0o400, 0o660, 0o700]) assert.throws(() => load(writeCredFile(tmp(), { mode })), /mode exactly 600/, `mode ${mode.toString(8)}`);
    const real = writeCredFile(tmp());
    const link = path.join(d, 'link.env'); fs.symlinkSync(real, link);
    assert.throws(() => load(link), /missing or cannot be opened/);
    const hl = path.join(d, 'hard.env'); fs.linkSync(real, hl);
    assert.throws(() => load(hl), /hard link/);
    const fifo = path.join(d, 'fifo'); cp.execFileSync('mkfifo', [fifo]);
    assert.throws(() => load(fifo), /regular file|exactly 600|unexpected size/);
    assert.throws(() => load(d), /regular file|cannot be opened/);
    const big = writeCredFile(tmp(), { extra: '#' + 'x'.repeat(5000) + '\n' });
    assert.throws(() => load(big), /unexpected size/);
    const empty = path.join(tmp(), 'e.env'); fs.writeFileSync(empty, ''); fs.chmodSync(empty, 0o600);
    assert.throws(() => load(empty), /unexpected size/);
    assert.throws(() => load(path.join(d, 'nope.env')), /missing or cannot be opened/);
    assert.throws(() => load(writeCredFile(tmp(), { password: 'a\u0000b' })), /control character/);
    assert.throws(() => load(writeCredFile(tmp(), { template: 'postgresql://u:nopassword@127.0.0.1:5432/postgres' })), /placeholder/);
    assert.throws(() => load(writeCredFile(tmp(), { template: `postgresql://${SYNTH_USER}:[YOUR-PASSWORD]@127.0.0.1:6543/postgres` })), /transaction pooler/);
    assert.throws(() => load(writeCredFile(tmp(), { host: 'db.example.com', port: 5432, template: `postgresql://${SYNTH_USER}:[YOUR-PASSWORD]@db.example.com:5432/postgres` })), /pooler host/);
    assert.throws(() => load(writeCredFile(tmp(), { template: `postgresql://${SYNTH_USER}:[YOUR-PASSWORD]@127.0.0.1:5432/post gres` })), /(database name|valid URL)/);
    assert.throws(() => load(writeCredFile(tmp(), { template: `mysql://${SYNTH_USER}:[YOUR-PASSWORD]@127.0.0.1:5432/postgres` })), /postgresql/);
    assert.throws(() => load(writeCredFile(tmp(), { template: `postgresql://${SYNTH_USER}:[YOUR-PASSWORD]@127.0.0.1:5432/postgres?sslmode=prefer` })), /sslmode/);
    const realUid = process.getuid; process.getuid = () => realUid.call(process) + 1;
    try { assert.throws(() => load(writeCredFile(tmp())), /not owned/); } finally { process.getuid = realUid; }
  } finally { restore(); }
});

test('loader: production path never accepts loopback or a non-pooler host', () => {
  // The fixed-path loader has no allowLoopback; prove the rule through the same builder with it off.
  const { mods, restore } = loadWithSpy();
  try {
    const home = tmp(); fs.mkdirSync(path.join(home, '.config', 'clearpass'), { recursive: true });
    writeCredFile(path.join(home, '.config', 'clearpass'), { port: 5432 });
    const r = REAL_SPAWN_SYNC(process.execPath, ['-e', `process.env.HOME=${JSON.stringify(home)};
      const m=require(${JSON.stringify(require.resolve('./dbCreds'))}); try{m.loadDbCredentials();console.log('ACCEPTED')}catch(e){console.log('REFUSED '+e.message)}`], { encoding: 'utf8', env: { ...process.env, HOME: home } });
    assert.match(r.stdout, /REFUSED .*loopback/);
  } finally { restore(); }
});

// -------------------------------------------------------------- env / leak ----
test('childEnv: strict allowlist, password only as PGPASSWORD, nothing else inherited', () => {
  const { mods, restore } = loadWithSpy();
  const saved = { ...process.env };
  Object.assign(process.env, {
    SUPABASE_ACCESS_TOKEN: 'sbp_synthetic', SUPABASE_SERVICE_KEY: 'svc_synthetic', AWS_SECRET_ACCESS_KEY: 'aws_synthetic',
    GITHUB_TOKEN: 'gh_synthetic', DATABASE_URL: 'postgresql://u:p@h/db', PGPASSWORD: 'parent-pw', PGHOST: 'parent-host', NODE_OPTIONS: '--require=/x',
    DOCKER_HOST: 'unix:///synthetic.sock',
  });
  try {
    const c = mods.creds.loadDbCredentialsFromForTest(writeCredFile(tmp()));
    const psqlEnv = c.childEnv('psql'), cliEnv = c.childEnv('supabase');
    for (const env of [psqlEnv, cliEnv]) {
      assert.equal(env.PGPASSWORD, SYNTH_PW);
      assert.equal(env.PGUSER, SYNTH_USER);
      assert.notEqual(env.PGHOST, 'parent-host');
      for (const bad of ['SUPABASE_ACCESS_TOKEN', 'SUPABASE_SERVICE_KEY', 'AWS_SECRET_ACCESS_KEY', 'GITHUB_TOKEN', 'DATABASE_URL', 'NODE_OPTIONS']) assert.equal(env[bad], undefined, bad);
    }
    const allowed = new Set([...mods.creds.CHILD_ENV_ALLOW.psql, 'PGHOST', 'PGPORT', 'PGUSER', 'PGDATABASE', 'PGPASSWORD', 'PGSSLMODE', 'PGCONNECT_TIMEOUT', 'PGAPPNAME', 'PGPASSFILE', 'PGSERVICEFILE']);
    for (const k of Object.keys(psqlEnv)) assert.ok(allowed.has(k), `unexpected env key ${k}`);
    assert.equal(psqlEnv.DOCKER_HOST, undefined);
    assert.equal(cliEnv.DOCKER_HOST, 'unix:///synthetic.sock');
    assert.equal(psqlEnv.PGPASSFILE, '/dev/null');
  } finally { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); restore(); }
});

test('creds object cannot leak through printing, JSON or inspection', () => {
  const { mods, restore } = loadWithSpy();
  try {
    const c = mods.creds.loadDbCredentialsFromForTest(writeCredFile(tmp()));
    const shown = [JSON.stringify(c), String(c), `${c}`, util.inspect(c, { showHidden: true, depth: 5 }), Object.keys(c).join(',')].join('\n');
    for (const n of SYNTH_NEEDLES()) assert.ok(!shown.includes(n), 'leaked: ' + n.slice(0, 4));
    assert.deepEqual(Object.keys(c).sort(), ['childEnv', 'cliDbUrl', 'scrub', 'toJSON', 'toString']);
  } finally { restore(); }
});

test('scrub removes the password in every encoding, plus user and host', () => {
  const { mods, restore } = loadWithSpy();
  try {
    const c = mods.creds.loadDbCredentialsFromForTest(writeCredFile(tmp(), { port: 5999 }));
    const text = SYNTH_NEEDLES().map((n) => `x ${n} y`).join('\n') + '\nconnect to 127.0.0.1 failed';
    const out = c.scrub(text);
    for (const n of SYNTH_NEEDLES()) assert.ok(!out.includes(n));
    assert.ok(!out.includes('127.0.0.1'));
    assert.match(out, /\[REDACTED\]/);
    assert.equal(c.scrub(''), '');
  } finally { restore(); }
});

// --------------------------------------------- real tools, env-only auth ----
async function runTool(kind) {
  const srv = await startFakeServer();
  const { calls, mods, restore } = loadWithSpy();
  const sampler = startSampler(SYNTH_NEEDLES());
  await sleep(150);
  let result, thrown;
  try {
    const dir = tmp();
    const base = mods.creds.loadDbCredentialsFromForTest(writeCredFile(dir));
    // Same credentials, but PGHOST points at the fake server's socket directory.
    const creds = { ...base, childEnv: (t) => ({ ...base.childEnv(t), PGHOST: srv.sockDir, PGPORT: '5432' }) };
    if (kind === 'psql') {
      try { mods.psql.runPsqlQuery('select 1', creds); } catch (e) { thrown = e; }
    } else {
      const wd = path.join(dir, 'wd'); fs.mkdirSync(path.join(wd, 'supabase', 'migrations'), { recursive: true });
      fs.writeFileSync(path.join(wd, 'supabase', 'migrations', '20990101000000_noop.sql'), 'select 1;\n');
      result = mods.cli.runSupabaseCli(['migration', 'list'], { workdir: wd, creds });
    }
  } finally { restore(); }
  await sleep(300);
  const hits = await sampler.stop();
  const captured = srv.captured();
  srv.child.kill();
  fs.rmSync(srv.sockDir, { recursive: true, force: true });
  return { calls, captured, hits, result, thrown };
}

for (const kind of ['psql', 'cli']) {
  test(`${kind}: authenticates with an ENVIRONMENT-ONLY password; argv has no secret, host, user or URL`, async () => {
    const { calls, captured, hits, result, thrown } = await runTool(kind);
    assert.ok(captured.length >= 1, 'the fake server never saw a connection: ' + String((thrown && thrown.message) || (result && (result.stderr || result.error)) || '').slice(0, 300));
    assert.equal(captured[0].password, SYNTH_PW, 'password must arrive exactly, via the environment');
    assert.equal(captured[0].user, SYNTH_USER);
    assert.equal(captured[0].database, 'postgres');
    const call = calls.find((c) => /psql$|supabase$/.test(String(c.cmd)));
    assert.ok(call, 'tool was not spawned');
    const argv = call.args.join('\u0001');
    for (const n of SYNTH_NEEDLES()) assert.ok(!argv.includes(n), 'secret in argv');
    assert.ok(!argv.includes('127.0.0.1') && !argv.includes('/cps-'), 'host in argv');
    assert.ok(!/postgres(ql)?:\/\/[^/]/.test(argv), 'real URL in argv');
    assert.equal(call.opts.shell, false);
    assert.equal(call.opts.env.PGPASSWORD, SYNTH_PW);
    assert.ok(!call.args.some((a) => a.includes(call.opts.env.PGHOST)), 'PGHOST value in argv');
    if (kind === 'cli') assert.deepEqual(call.args.slice(call.args.indexOf('--db-url')), ['--db-url', 'postgresql:///postgres', '--workdir', call.args[call.args.length - 1]]);
    if (kind === 'psql') assert.deepEqual(call.args, ['-X', '-w', '-q', '-v', 'ON_ERROR_STOP=1', '-At']);
    assert.equal(hits, 0, 'sampler saw a secret in /proc/<pid>/cmdline');
    // Output leakage: raw and encoded forms, user, host.
    const printed = kind === 'psql' ? String(thrown && thrown.message) : `${result.stdout}\n${result.stderr}\n${result.error || ''}`;
    for (const n of SYNTH_NEEDLES()) assert.ok(!printed.includes(n), 'secret in output');
    assert.ok(!printed.includes('127.0.0.1'), 'host in output');
  });
}

// ------------------------------------------------------ read-only guard ----
test('psql: query is wrapped read-only, on stdin; unsafe text and secret columns are refused', () => {
  const { calls, mods, restore } = loadWithSpy();
  try {
    const creds = mods.creds.loadDbCredentialsFromForTest(writeCredFile(tmp(), { port: 1 }));
    try { mods.psql.runPsqlQuery("select 'x'", creds); } catch { /* connection refused is fine */ }
    const c = calls.find((x) => x.cmd === 'psql');
    assert.match(c.opts.input, /^begin read only;\nselect 'x'\n;rollback;\n$/);
    assert.ok(!c.args.some((a) => /select/.test(a)), 'SQL must not be on the command line');
    for (const bad of ['commit', 'select 1; commit', 'end', 'rollback', 'begin', 'start transaction read write', 'set transaction read write',
      'set session characteristics as transaction read write', 'savepoint x', 'prepare transaction \'a\'', '\\copy t to x', 'select 1 \\gexec', 'reset all', '']) {
      assert.throws(() => mods.psql.assertReadOnlySql(bad), /\[psql\]/, JSON.stringify(bad));
    }
    for (const bad of ['select recovery_token from auth.users', 'select confirmation_token from auth.users', 'select encrypted_password from auth.users', 'select email_change_token_new from auth.users']) {
      assert.throws(() => mods.psql.assertReadOnlySql(bad), /authentication secret/, bad);
    }
    mods.psql.assertReadOnlySql("select count(*) from auth.users where email = 'x'");
    mods.psql.assertReadOnlySql('select exists (select 1 from pg_policies)');
  } finally { restore(); }
});

test('psql: reloadSchemaCache sends one fixed statement and no connection data in argv', () => {
  const { calls, mods, restore } = loadWithSpy();
  try {
    const creds = mods.creds.loadDbCredentialsFromForTest(writeCredFile(tmp(), { port: 1 }));
    try { mods.psql.reloadSchemaCache(creds); } catch { /* refused connection */ }
    const c = calls.find((x) => x.cmd === 'psql');
    assert.equal(c.opts.input, "notify pgrst, 'reload schema';\n");
    assert.deepEqual(c.args, ['-X', '-w', '-q', '-v', 'ON_ERROR_STOP=1', '-At']);
  } finally { restore(); }
});

// --------------------------------------------------------------- lint ----
test('lint: no tooling file other than the loader touches the password, and no credential-bearing URL is built', () => {
  const root = path.join(__dirname, '..');
  const files = [];
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory() && e.name !== 'node_modules') walk(p);
    else if (e.name.endsWith('.js') && !e.name.endsWith('.test.js')) files.push(p);
  } })(root);
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    const base = path.basename(f);
    if (['dbCreds.js', 'stagingCreds.js'].includes(base)) continue;
    assert.ok(!/\bSUPABASE_DB_PASSWORD\b/.test(src.replace(/^\s*\/\/.*$/gm, '')), `${base} reads the DB password directly`);
    assert.ok(!/encodeURIComponent\(\s*password/.test(src), `${base} builds a password URL`);
    assert.ok(!/const\s*\{[^}]*\b(url|password)\b[^}]*\}\s*=\s*loadDbCredentials/.test(src), `${base} destructures url/password from the loader`);
  }
  const importers = files.filter((f) => /require\(['"]\.\/(lib\/)?dbCreds['"]\)/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.basename(f)).sort();
  assert.deepEqual(importers, ['runPsql.js', 'runSupabaseCli.js']);
});

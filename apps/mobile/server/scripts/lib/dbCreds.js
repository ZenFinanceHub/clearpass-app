'use strict';

// Loads ~/.config/clearpass/db.env and hands out what a database child
// process needs WITHOUT ever exposing the password as a string to callers.
//
// SEC-TOOL-1: the password used to be put into a connection URL on the
// command line of `psql` / `supabase`, which any local user can read from
// /proc/<pid>/cmdline. Now:
//   - the password reaches a child ONLY through its environment (PGPASSWORD),
//   - the child environment is a strict allowlist (nothing else is inherited),
//   - argv carries no password, no host, no user and no URL (see cliDbUrl),
//   - this module exports no password and no password-bearing URL.
//
// It is still parsed by hand, never via dotenv.config(): nothing here may land
// in the parent's process.env, or the smoke test child would inherit it.
//
// Session pooler (5432) only: db push/dump need a session-scoped connection.
//
// Fail closed: the file is judged on the OPENED descriptor (fstat), so it
// cannot be swapped between check and read. Wrong owner, mode other than
// exactly 0600, symlink, hard link, non-regular file, odd size or an
// unexpected connection shape => refuse, with a message that never contains
// any value from the file.

const fs = require('fs');
const os = require('os');
const path = require('path');

const DB_ENV_PATH = path.join(os.homedir(), '.config', 'clearpass', 'db.env');

// Environment a child may inherit from the parent. Everything else is dropped
// (cloud tokens, SUPABASE_ACCESS_TOKEN, service keys, proxies, ...).
const CHILD_ENV_ALLOW = {
  psql: ['PATH', 'LANG', 'LC_ALL', 'TMPDIR'],
  // db dump runs pg_dump in a container, so the CLI needs HOME and DOCKER_HOST.
  supabase: ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'DOCKER_HOST'],
};

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function fail(msg) {
  throw new Error(`[db-creds] ${msg}`);
}

function parseEnvText(raw) {
  const vars = {};
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    vars[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return vars;
}

function readFileSafely(file) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } catch {
    fail(`${file} is missing or cannot be opened (symlinks are refused). See CLAUDE.md.`);
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) fail(`${file} is not a regular file.`);
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) fail(`${file} is not owned by the current user.`);
    if ((st.mode & 0o777) !== 0o600) fail(`${file} must have mode exactly 600.`);
    if (st.nlink !== 1) fail(`${file} has more than one hard link.`);
    if (st.size === 0 || st.size > 4096) fail(`${file} has an unexpected size.`);
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function buildCreds(vars, { allowLoopback = false } = {}) {
  const password = vars.SUPABASE_DB_PASSWORD;
  const template = vars.SUPABASE_DB_URL_TEMPLATE;
  if (!password) fail('SUPABASE_DB_PASSWORD is empty.');
  if (/[\r\n\0]/.test(password)) fail('SUPABASE_DB_PASSWORD contains a control character.');
  if (!template) fail('SUPABASE_DB_URL_TEMPLATE is empty.');
  if (!template.includes('[YOUR-PASSWORD]')) fail('SUPABASE_DB_URL_TEMPLATE has no [YOUR-PASSWORD] placeholder.');

  let u;
  try {
    u = new URL(template.replace('[YOUR-PASSWORD]', 'placeholder'));
  } catch {
    fail('SUPABASE_DB_URL_TEMPLATE is not a valid URL.');
  }
  if (u.protocol !== 'postgresql:' && u.protocol !== 'postgres:') fail('SUPABASE_DB_URL_TEMPLATE must be a postgresql:// URL.');
  const host = u.hostname;
  const loopback = LOOPBACK.has(host);
  if (u.port === '6543') fail('SUPABASE_DB_URL_TEMPLATE uses the transaction pooler (6543); session pooler (5432) only.');
  if (u.port !== '5432' && !(allowLoopback && loopback && /^\d+$/.test(u.port))) {
    fail('SUPABASE_DB_URL_TEMPLATE must use port 5432 (session pooler).');
  }
  if (!loopback && !host.endsWith('.pooler.supabase.com')) fail('SUPABASE_DB_URL_TEMPLATE host is not a Supabase pooler host.');
  if (loopback && !allowLoopback) fail('SUPABASE_DB_URL_TEMPLATE points at loopback; not allowed here.');
  const user = decodeURIComponent(u.username);
  if (!user) fail('SUPABASE_DB_URL_TEMPLATE has no user.');
  if (!/^\/[A-Za-z0-9_]+$/.test(u.pathname)) fail('SUPABASE_DB_URL_TEMPLATE has an unexpected database name.');
  const database = u.pathname.slice(1);
  const sslmode = u.searchParams.get('sslmode') || 'require';
  if (!['require', 'verify-ca', 'verify-full'].includes(sslmode) && !(sslmode === 'disable' && allowLoopback && loopback)) {
    fail('SUPABASE_DB_URL_TEMPLATE has an unacceptable sslmode.');
  }
  const port = u.port;

  // Everything that must never appear in printed output, in every encoding the
  // tools are likely to echo.
  const secrets = Array.from(new Set([
    password,
    encodeURIComponent(password),
    encodeURI(password),
    encodeURIComponent(password).replace(/%20/g, '+'),
    user,
    host,
  ])).filter((s) => s && s.length >= 3);

  const creds = {
    // Strict allowlist + the PG* variables. This is the ONLY place the password leaves this module.
    childEnv(tool) {
      const allow = CHILD_ENV_ALLOW[tool];
      if (!allow) fail(`unknown tool "${tool}".`);
      const env = {};
      for (const k of allow) if (process.env[k] !== undefined) env[k] = process.env[k];
      return Object.assign(env, {
        PGHOST: host,
        PGPORT: port,
        PGUSER: user,
        PGDATABASE: database,
        PGPASSWORD: password,
        PGSSLMODE: sslmode,
        PGCONNECT_TIMEOUT: '15',
        PGAPPNAME: 'clearpass-db-tooling',
        PGPASSFILE: '/dev/null',
        PGSERVICEFILE: '/dev/null',
      });
    },
    // The Supabase CLI insists on --db-url. A hostless stub carries nothing:
    // host, port, user, database and password all come from the PG* environment.
    cliDbUrl: 'postgresql:///' + database,
    scrub(text) {
      if (!text) return text;
      let out = String(text);
      for (const s of secrets) out = out.split(s).join('[REDACTED]');
      return out;
    },
    toString() { return '[db-creds]'; },
    toJSON() { return '[db-creds]'; },
  };
  return Object.freeze(creds);
}

// Production loader: fixed path, no argument or variable can redirect it.
function loadDbCredentials() {
  return buildCreds(parseEnvText(readFileSafely(DB_ENV_PATH)));
}

// Tests only: same checks against a temporary file. Nothing in the tooling calls this.
function loadDbCredentialsFromForTest(file) {
  return buildCreds(parseEnvText(readFileSafely(file)), { allowLoopback: true });
}

module.exports = { loadDbCredentials, loadDbCredentialsFromForTest, DB_ENV_PATH, CHILD_ENV_ALLOW };

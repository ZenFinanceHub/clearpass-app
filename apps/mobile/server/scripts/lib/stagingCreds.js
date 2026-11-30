'use strict';

// Loads the hosted STAGING database credentials from
// ~/.config/clearpass/staging-db.env, and refuses anything that is not
// verifiably the staging project.
//
// Rules (each fails closed with a message that never contains a secret):
//  - the file must be owned by the current user with no group/other access;
//  - the file path is fixed here (no env var or argument can redirect it, so
//    nothing can be pointed at db.env, the production credentials);
//  - the URL must be the Supabase SESSION pooler (port 5432, host
//    *.pooler.supabase.com, user postgres.<project-ref>);
//  - the project ref must not be production's, and production's ref must not
//    appear anywhere in the template;
//  - if ~/.config/clearpass/staging-expected-ref exists, the ref must equal it
//    (a pin written by `staging-db.js pin` after the owner has checked the
//    masked ref against the Supabase dashboard). Writes require the pin.
//
// The password is never put in argv, a URL handed to a child, a log line or an
// error: callers get a child environment (PG* variables) instead. Only
// lib/stagingPsql.js should import this module.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const PRODUCTION_PROJECT_REF = 'secavejbaapapvvqbwed';
const CONFIG_DIR = path.join(os.homedir(), '.config', 'clearpass');
const STAGING_ENV_PATH = path.join(CONFIG_DIR, 'staging-db.env');
const PIN_PATH = path.join(CONFIG_DIR, 'staging-expected-ref');
const PRODUCTION_ENV_PATH = path.join(CONFIG_DIR, 'db.env');

class StagingConfigError extends Error {
  constructor(message) {
    super(`[staging-db] ${message}`);
    this.name = 'StagingConfigError';
  }
}

function parseEnv(raw) {
  const vars = {};
  for (const line of raw.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq === -1) continue;
    vars[t.slice(0, eq).trim()] = t.slice(eq + 1).trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  return vars;
}

function assertPrivateFile(file, label) {
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    throw new StagingConfigError(`${label} not found`);
  }
  if (!st.isFile()) throw new StagingConfigError(`${label} is not a regular file`);
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) {
    throw new StagingConfigError(`${label} is not owned by the current user`);
  }
  if ((st.mode & 0o077) !== 0) {
    throw new StagingConfigError(`${label} must not be readable by group or others (chmod 600)`);
  }
}

/** Pure: validates the template and returns the connection parts. */
function parseTemplate(template) {
  if (!template.includes('[YOUR-PASSWORD]')) throw new StagingConfigError('URL template has no [YOUR-PASSWORD] placeholder');
  if (template.toLowerCase().includes(PRODUCTION_PROJECT_REF)) {
    throw new StagingConfigError('URL template references the PRODUCTION project. Refusing');
  }
  let u;
  try {
    u = new URL(template.replace('[YOUR-PASSWORD]', 'placeholder'));
  } catch {
    throw new StagingConfigError('URL template is not a valid URL');
  }
  if (u.protocol !== 'postgresql:' && u.protocol !== 'postgres:') throw new StagingConfigError('URL template is not a postgres URL');
  if (u.port !== '5432') throw new StagingConfigError('URL template must use the session pooler on port 5432 (never 6543 or direct)');
  const host = u.hostname.toLowerCase();
  if (!host.endsWith('.pooler.supabase.com')) throw new StagingConfigError('URL host must be a Supabase pooler (*.pooler.supabase.com)');
  const user = decodeURIComponent(u.username);
  const m = /^postgres\.([a-z]{20})$/.exec(user);
  if (!m) throw new StagingConfigError('URL user must be postgres.<20-letter project ref>');
  const ref = m[1];
  if (ref === PRODUCTION_PROJECT_REF) throw new StagingConfigError('project ref is PRODUCTION. Refusing');
  const database = decodeURIComponent(u.pathname.replace(/^\//, '')) || 'postgres';
  if (database !== 'postgres') throw new StagingConfigError('database name must be postgres');
  return { host, port: 5432, user, ref, database };
}

function maskRef(ref) {
  return `${ref.slice(0, 3)}…${ref.slice(-3)}`;
}

function fingerprint(ref) {
  return crypto.createHash('sha256').update(ref).digest('hex').slice(0, 8);
}

/**
 * @param {{ envPath?: string, pinPath?: string, requirePin?: boolean }} [opts]
 *   envPath/pinPath exist for unit tests only; the CLI never passes them.
 */
function loadStagingCredentials(opts = {}) {
  const envPath = opts.envPath || STAGING_ENV_PATH;
  const pinPath = opts.pinPath || PIN_PATH;
  if (path.resolve(envPath) === path.resolve(PRODUCTION_ENV_PATH)) {
    throw new StagingConfigError('refusing to load the production credentials file');
  }
  assertPrivateFile(envPath, 'staging-db.env');
  const vars = parseEnv(fs.readFileSync(envPath, 'utf8'));
  const password = vars.SUPABASE_DB_PASSWORD;
  const template = vars.SUPABASE_DB_URL_TEMPLATE;
  if (!password) throw new StagingConfigError('SUPABASE_DB_PASSWORD is empty');
  if (!template) throw new StagingConfigError('SUPABASE_DB_URL_TEMPLATE is empty');

  const target = parseTemplate(template);

  let pinned = false;
  if (fs.existsSync(pinPath)) {
    assertPrivateFile(pinPath, 'staging-expected-ref');
    const pin = fs.readFileSync(pinPath, 'utf8').trim();
    if (pin !== target.ref) throw new StagingConfigError('project ref does not match the pinned staging ref. Refusing');
    pinned = true;
  } else if (opts.requirePin) {
    throw new StagingConfigError('no pinned staging ref (run `staging-db.js pin` after confirming the masked ref in the dashboard)');
  }

  return {
    target: { ...target, masked: maskRef(target.ref), fingerprint: fingerprint(target.ref), pinned },
    password,
    /** Child-process environment. No URL, no password in argv, nothing inherited. */
    childEnv(extra = {}) {
      return {
        PATH: process.env.PATH || '/usr/bin:/bin',
        LANG: 'C.UTF-8',
        PGHOST: target.host,
        PGPORT: String(target.port),
        PGUSER: target.user,
        PGDATABASE: target.database,
        PGPASSWORD: password,
        PGSSLMODE: 'require',
        PGCONNECT_TIMEOUT: '15',
        PGAPPNAME: 'clearpass-staging-tool',
        ...extra,
      };
    },
    scrub(text) {
      if (!text) return text;
      let out = String(text);
      for (const s of [password, encodeURIComponent(password), target.ref, target.user, target.host]) {
        if (s) out = out.split(s).join('[REDACTED]');
      }
      return out;
    },
  };
}

function writePin(ref, pinPath = PIN_PATH) {
  fs.writeFileSync(pinPath, `${ref}\n`, { mode: 0o600 });
  fs.chmodSync(pinPath, 0o600);
}

module.exports = {
  loadStagingCredentials,
  parseTemplate,
  maskRef,
  writePin,
  StagingConfigError,
  PRODUCTION_PROJECT_REF,
  STAGING_ENV_PATH,
  PIN_PATH,
};

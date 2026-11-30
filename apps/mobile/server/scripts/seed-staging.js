#!/usr/bin/env node
'use strict';

// Batch B: synthetic accounts for hosted STAGING. Not for production, not for
// local (use seed-local.js). Hash-gated and pin-gated; see lib/stagingSeed.js.
//
//   node scripts/seed-staging.js plan                      no connection; prints the operations hash
//   node scripts/seed-staging.js apply --approved-hash <h> WRITE (needs CLEARPASS_STAGING_WRITES=yes)
//
// Credentials: ~/.config/clearpass/staging-api.env (mode 600) with
//   SUPABASE_URL=https://<staging ref>.supabase.co
//   SUPABASE_SERVICE_KEY=<staging service_role key>
// and the pin written by `staging-db.js pin`. The generated account passwords
// go only to ~/.config/clearpass/staging-seed-accounts.json (mode 600).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { ACCOUNTS } = require('./seed-local');
const { stagingAccounts, planOperations, planHash, assertStagingTarget, runSeed, SeedError } = require('../lib/stagingSeed');

const CONFIG_DIR = path.join(os.homedir(), '.config', 'clearpass');
const API_ENV = path.join(CONFIG_DIR, 'staging-api.env');
const PIN = path.join(CONFIG_DIR, 'staging-expected-ref');
const OUT = path.join(CONFIG_DIR, 'staging-seed-accounts.json');

function privateFile(file, label) {
  let st;
  try { st = fs.statSync(file); } catch { throw new SeedError(`${label} not found`); }
  if (!st.isFile() || (typeof process.getuid === 'function' && st.uid !== process.getuid()) || (st.mode & 0o077) !== 0) {
    throw new SeedError(`${label} must be a regular file you own with mode 600`);
  }
}

function readEnvFile(file) {
  const vars = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const t = line.trim();
    const eq = t.indexOf('=');
    if (!t || t.startsWith('#') || eq === -1) continue;
    vars[t.slice(0, eq).trim()] = t.slice(eq + 1).trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  return vars;
}

function writeCredentials(creds) {
  const tmp = `${OUT}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(creds, null, 2), { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, OUT);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const accounts = stagingAccounts(ACCOUNTS);
  const ops = planOperations(accounts);
  const hash = planHash(ops);
  if (cmd === 'plan') {
    console.log(`seed operations hash: ${hash}`);
    console.log(`accounts (${accounts.length}): ${accounts.map((a) => a.email).join(', ')}`);
    console.log('writes: auth users, profiles, user_progress, instructor_relationships, progress_sharing_consent');
    return 0;
  }
  if (cmd !== 'apply') { console.error('usage: seed-staging.js plan | apply --approved-hash <hash>'); return 2; }

  if (process.env.CLEARPASS_STAGING_WRITES !== 'yes') throw new SeedError('CLEARPASS_STAGING_WRITES=yes is required for a write');
  const i = rest.indexOf('--approved-hash');
  if (i === -1 || rest[i + 1] !== hash) throw new SeedError(`approved hash does not match this seed (${hash.slice(0, 12)}…). Refusing`);
  privateFile(API_ENV, 'staging-api.env');
  privateFile(PIN, 'staging-expected-ref');
  const vars = readEnvFile(API_ENV);
  const target = assertStagingTarget({ url: vars.SUPABASE_URL, serviceKey: vars.SUPABASE_SERVICE_KEY, pinnedRef: fs.readFileSync(PIN, 'utf8') });
  console.log(`[seed-staging] target ${target.ref.slice(0, 3)}…${target.ref.slice(-3)}, ${accounts.length} synthetic accounts`);

  const { createClient } = require('@supabase/supabase-js');
  const admin = createClient(vars.SUPABASE_URL, vars.SUPABASE_SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const res = await runSeed({ admin, accounts, writeCredentials, log: (s) => console.log(`[seed-staging] ${s}`) });
  console.log(`[seed-staging] done: ${res.count} accounts. Passwords written to the private credentials file (not shown).`);
  return 0;
}

main().then((c) => process.exit(c), (e) => {
  console.error(e instanceof SeedError ? e.message : `[seed-staging] FAILED: ${e.message || e}`);
  process.exit(1);
});

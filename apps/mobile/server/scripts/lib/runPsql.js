'use strict';

// Runs ONE read-only query via `psql` against the connection described by
// ~/.config/clearpass/db.env, for the migration "reality check" (does the
// object a migration claims to create actually exist, per information_schema/
// pg_catalog, independent of PostgREST's schema cache). Ad-hoc SQL against
// production is read-only (CLAUDE.md), and now this file enforces it.
//
// SEC-TOOL-1: no password, host, user or URL on the command line. Connection
// parameters (including the password) reach psql only through its strict
// allowlisted environment (lib/dbCreds.js); the SQL goes in on stdin.
//
//  - The query runs inside `begin read only` ... `rollback`.
//  - Text that could end or loosen that transaction, psql meta-commands, and
//    columns that hold authentication secrets are refused up front.
//  - The one non-SELECT the migration flow needs is a separate fixed function.

const { spawnSync } = require('child_process');
const { loadDbCredentials } = require('./dbCreds');

const TX_CONTROL = /\b(commit|end|rollback|abort|savepoint|set\s+(session|transaction|local)|reset|begin|start\s+transaction|prepare\s+transaction)\b|\\/i;
// Authentication material must never be read through this helper.
const SECRET_COLUMNS = /\b(recovery_token|confirmation_token|email_change_token(_new|_current)?|reauthentication_token|phone_change_token|encrypted_password)\b/i;

function assertReadOnlySql(sql) {
  if (typeof sql !== 'string' || !sql.trim()) throw new Error('[psql] empty SQL');
  if (TX_CONTROL.test(sql)) throw new Error('[psql] read-only SQL may not contain transaction control or psql meta-commands');
  if (SECRET_COLUMNS.test(sql)) throw new Error('[psql] reading authentication secret columns is not allowed');
}

function run(creds, input) {
  const r = spawnSync('psql', ['-X', '-w', '-q', '-v', 'ON_ERROR_STOP=1', '-At'], {   // -w: never prompt
    env: creds.childEnv('psql'),
    input,
    encoding: 'utf8',
    shell: false,
    timeout: 120000,
  });
  if (r.error) throw new Error(`[psql] could not run psql: ${creds.scrub(r.error.message)}`);
  return { status: r.status, stdout: creds.scrub(r.stdout || ''), stderr: creds.scrub(r.stderr || '') };
}

// Returns trimmed stdout lines (tuples-only, unaligned), one per row, fields
// joined with '|'. `creds` is injectable for tests only.
function runPsqlQuery(query, creds) {
  assertReadOnlySql(query);
  const c = creds || loadDbCredentials();
  const r = run(c, `begin read only;\n${query}\n;rollback;\n`);
  if (r.status !== 0) {
    throw new Error(`[psql] query failed: ${r.stderr.trim().split('\n').slice(0, 3).join(' | ') || '(no stderr)'}`);
  }
  return r.stdout.split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
}

// The only non-SELECT statement the migration flow needs. Fixed text, no input.
function reloadSchemaCache(creds) {
  const c = creds || loadDbCredentials();
  const r = run(c, "notify pgrst, 'reload schema';\n");
  if (r.status !== 0) {
    throw new Error(`[psql] schema reload failed: ${r.stderr.trim().split('\n').slice(0, 3).join(' | ') || '(no stderr)'}`);
  }
}

module.exports = { runPsqlQuery, reloadSchemaCache, assertReadOnlySql };

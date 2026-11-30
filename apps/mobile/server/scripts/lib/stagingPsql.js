'use strict';

// Runs SQL against the hosted STAGING database through psql, with the secret
// only in the child's environment (PG* variables): never in argv, never in a
// URL, and every captured byte scrubbed before it can be printed.
//
// Two modes:
//  - readOnly (default): the SQL runs inside `begin read only` ... `rollback`,
//    and text that could end or loosen that transaction is refused up front.
//  - write: only through applyBatch(), which needs the pinned staging ref and
//    the hash of the exact reviewed batch (see staging-db.js plan/apply).

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ESCAPES = /\b(commit|end|rollback|abort|savepoint|set\s+(session|transaction|local)|reset|begin|start\s+transaction|prepare\s+transaction|\\)\b|\\/i;

function assertReadOnlySql(sql) {
  if (typeof sql !== 'string' || !sql.trim()) throw new Error('[staging-db] empty SQL');
  if (ESCAPES.test(sql)) throw new Error('[staging-db] read-only SQL may not contain transaction control or psql meta-commands');
}

function run(creds, args, input) {
  const r = spawnSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', ...args], {
    env: creds.childEnv(),
    input,
    encoding: 'utf8',
    shell: false,
    timeout: 120000,
  });
  if (r.error) throw new Error(`[staging-db] could not run psql: ${creds.scrub(r.error.message)}`);
  return { status: r.status, stdout: creds.scrub(r.stdout || ''), stderr: creds.scrub(r.stderr || '') };
}

/** Returns trimmed output lines. Throws (scrubbed) on failure. */
function queryReadOnly(creds, sql) {
  assertReadOnlySql(sql);
  const r = run(creds, ['-At'], `begin read only;\n${sql}\n;rollback;\n`);
  if (r.status !== 0) throw new Error(`[staging-db] query failed: ${r.stderr.trim().split('\n').slice(0, 3).join(' | ') || '(no stderr)'}`);
  return r.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
}

/** Stable hash of an ordered list of SQL files (names + contents). */
function batchHash(files) {
  const h = crypto.createHash('sha256');
  for (const f of files) {
    h.update(path.basename(f));
    h.update('\0');
    h.update(fs.readFileSync(f));
    h.update('\0');
  }
  return h.digest('hex');
}

const FLAGGED = [/\bdrop\b/i, /\btruncate\b/i, /\bdelete\s+from\b/i, /alter\s+column[^;]*\btype\b/i, /disable\s+row\s+level\s+security/i, /\brevoke\b/i];

function planBatch(files) {
  const flags = [];
  for (const f of files) {
    const sql = fs.readFileSync(f, 'utf8').replace(/--[^\n]*/g, '');
    for (const re of FLAGGED) if (re.test(sql)) flags.push(`${path.basename(f)}: ${re.source}`);
  }
  return { hash: batchHash(files), files: files.map((f) => path.basename(f)), flags };
}

/** The only write path. Refuses without the pin, the opt-in variable and the exact hash. */
function applyBatch(creds, files, approvedHash, env = process.env) {
  if (!creds.target.pinned) throw new Error('[staging-db] writes require a pinned staging ref');
  if (env.CLEARPASS_STAGING_WRITES !== 'yes') throw new Error('[staging-db] set CLEARPASS_STAGING_WRITES=yes to allow a write');
  const plan = planBatch(files);
  if (!approvedHash || approvedHash !== plan.hash) {
    throw new Error('[staging-db] --approved-hash does not match the batch about to run. Refusing');
  }
  const sql = files.map((f) => fs.readFileSync(f, 'utf8')).join('\n;\n');
  const r = run(creds, ['--single-transaction', '-f', '-'], sql);
  if (r.status !== 0) throw new Error(`[staging-db] batch failed and was rolled back: ${r.stderr.trim().split('\n').slice(0, 3).join(' | ')}`);
  return { hash: plan.hash, files: plan.files };
}

module.exports = { queryReadOnly, assertReadOnlySql, batchHash, planBatch, applyBatch };

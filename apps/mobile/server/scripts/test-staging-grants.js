#!/usr/bin/env node
'use strict';

// Verifies supabase/staging/grants.sql on a THROWAWAY local Postgres:
//   stubs (roles, auth.*, storage.* with no default grants, like hosted
//   staging) -> schema.sql -> migrations -> grants.sql -> grants.test.sql.
// The container publishes no ports (everything goes through `docker exec`),
// uses tmpfs for data and is removed afterwards. Never connects to any
// hosted database and reads no credentials. Needs Docker and the
// postgres:17-alpine image (`docker pull postgres:17-alpine`).
//
//   node scripts/test-staging-grants.js

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const SUPA = path.join(__dirname, '..', '..', 'supabase');
const IMAGE = 'postgres:17-alpine';
const NAME = `cp-grants-test-${process.pid}`;

function docker(args, input) {
  return spawnSync('docker', args, { encoding: 'utf8', input, shell: false });
}

function psqlFile(file, { show = false } = {}) {
  const sql = fs.readFileSync(file, 'utf8');
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q'], sql);
  const lines = `${r.stdout || ''}${r.stderr || ''}`.split('\n');
  if (show) for (const l of lines) if (/PASS/.test(l)) console.log(l.replace(/^.*?NOTICE:\s*/, ''));
  if (r.status !== 0) {
    const errs = lines.filter((l) => /ERROR|FAIL|MISSING|EXTRA|DETAIL|CONTEXT/.test(l)).slice(0, 6);
    throw new Error(`${path.basename(file)} failed:\n  ${errs.join('\n  ') || lines.slice(-6).join('\n  ')}`);
  }
}

function main() {
  let r = docker(['run', '-d', '--rm', '--name', NAME, '--memory', '512m', '--tmpfs', '/var/lib/postgresql/data',
    '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', IMAGE]);
  if (r.status !== 0) throw new Error(`could not start ${IMAGE}: ${(r.stderr || '').trim()}`);
  try {
    let up = false;
    for (let i = 0; i < 60 && !up; i++) {
      const probe = docker(['exec', NAME, 'psql', '-U', 'postgres', '-Atc', 'select 1']);
      up = probe.status === 0 && probe.stdout.trim() === '1';
      if (!up) spawnSync('sleep', ['1']);
    }
    if (!up) throw new Error('postgres did not start');

    psqlFile(path.join(SUPA, 'staging', 'test', 'stubs.sql'));
    psqlFile(path.join(SUPA, 'schema.sql'));
    for (const f of fs.readdirSync(path.join(SUPA, 'migrations')).filter((n) => n.endsWith('.sql')).sort()) {
      psqlFile(path.join(SUPA, 'migrations', f));
    }
    psqlFile(path.join(SUPA, 'staging', 'grants.sql'));
    psqlFile(path.join(SUPA, 'staging', 'grants.sql')); // idempotent: second run must also succeed
    psqlFile(path.join(SUPA, 'staging', 'test', 'grants.test.sql'), { show: true });
    console.log('staging grants: ALL PASS');
  } finally {
    docker(['rm', '-f', NAME]);
  }
}

try {
  main();
} catch (e) {
  console.error(String(e.message || e));
  process.exit(1);
}

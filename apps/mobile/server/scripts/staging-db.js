#!/usr/bin/env node
'use strict';

// Staging database tool. Staging ONLY: credentials come from
// ~/.config/clearpass/staging-db.env (lib/stagingCreds.js refuses anything
// that is not the pinned, non-production staging project). Prints masked
// target info and PASS/FAIL lines; never a password, URL or full project ref.
//
//   node scripts/staging-db.js target             masked target, no connection
//   node scripts/staging-db.js check              read-only connectivity + target checks
//   node scripts/staging-db.js snapshot           read-only: tables, RLS, grants, migration names
//   node scripts/staging-db.js pin --confirm <fp> record the expected ref after the owner has checked it
//   node scripts/staging-db.js plan <sql files…>  hash + flagged statements (no connection)
//   node scripts/staging-db.js apply <sql files…> --approved-hash <hash>
//                                                 WRITE. Needs the pin, CLEARPASS_STAGING_WRITES=yes
//                                                 and the owner-approved hash. Not for use until a
//                                                 batch has been reviewed and approved.

const { loadStagingCredentials, writePin, StagingConfigError } = require('./lib/stagingCreds');
const { queryReadOnly, planBatch, applyBatch } = require('./lib/stagingPsql');

function line(ok, msg) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`);
  return ok;
}

function showTarget(c) {
  const t = c.target;
  console.log(`target: staging pooler, project ref ${t.masked} (fingerprint ${t.fingerprint}), port ${t.port}, pinned=${t.pinned}`);
}

function check(c) {
  let ok = true;
  const rows = queryReadOnly(c, `select current_user || '|' || current_database() || '|' || current_setting('transaction_read_only');`);
  const [user, db, ro] = (rows[0] || '').split('|');
  ok = line(Boolean(rows.length), 'connected over TLS with the session pooler') && ok;
  ok = line(user === c.target.user, 'connected role matches the target project') && ok;
  ok = line(db === 'postgres', 'database is postgres') && ok;
  ok = line(ro === 'on', 'session is read-only') && ok;
  ok = line(c.target.pinned, 'staging ref is pinned (writes stay refused until it is)') && ok;
  return ok;
}

function snapshot(c) {
  console.log('-- public tables (name | rls on)');
  for (const r of queryReadOnly(c, `select c.relname||' | '||c.relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p') order by 1;`)) console.log(r);
  console.log('-- table privileges held by API roles (role | count)');
  for (const r of queryReadOnly(c, `select grantee||' | '||count(*) from information_schema.role_table_grants where table_schema='public' and grantee in ('anon','authenticated','service_role') group by grantee order by 1;`)) console.log(r);
  console.log('-- applied migration names');
  try {
    for (const r of queryReadOnly(c, `select version||' '||coalesce(name,'') from supabase_migrations.schema_migrations order by 1;`)) console.log(r);
  } catch {
    console.log('(supabase_migrations.schema_migrations not present)');
  }
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  switch (cmd) {
    case 'target': {
      showTarget(loadStagingCredentials());
      return 0;
    }
    case 'check': {
      const c = loadStagingCredentials();
      showTarget(c);
      return check(c) ? 0 : 1;
    }
    case 'snapshot': {
      const c = loadStagingCredentials();
      showTarget(c);
      snapshot(c);
      return 0;
    }
    case 'pin': {
      const c = loadStagingCredentials();
      const i = rest.indexOf('--confirm');
      if (i === -1 || rest[i + 1] !== c.target.fingerprint) {
        showTarget(c);
        console.error('Compare the masked ref with the Supabase dashboard (clearpass-staging), then re-run with --confirm <fingerprint>.');
        return 1;
      }
      writePin(c.target.ref);
      console.log('pinned.');
      return 0;
    }
    case 'plan': {
      if (!rest.length) throw new Error('give the SQL files in the order they will run');
      const p = planBatch(rest);
      console.log(`batch hash: ${p.hash}`);
      console.log(`files: ${p.files.join(', ')}`);
      console.log(p.flags.length ? `FLAGGED statements (need explicit owner review): ${p.flags.join('; ')}` : 'no flagged statements');
      return 0;
    }
    case 'apply': {
      const i = rest.indexOf('--approved-hash');
      const files = rest.filter((_, k) => k !== i && k !== i + 1);
      const c = loadStagingCredentials({ requirePin: true });
      const res = applyBatch(c, files, i === -1 ? '' : rest[i + 1]);
      console.log(`applied batch ${res.hash.slice(0, 12)}: ${res.files.join(', ')}`);
      return 0;
    }
    default:
      console.error('usage: staging-db.js target | check | snapshot | pin --confirm <fp> | plan <files> | apply <files> --approved-hash <hash>');
      return 2;
  }
}

try {
  process.exit(main());
} catch (e) {
  console.error(e instanceof StagingConfigError || /^\[staging-db\]/.test(e.message) ? e.message : `[staging-db] ${e.message}`);
  process.exit(1);
}

'use strict';

// db-migrate.js runs `supabase db push`, which applies EVERY migration file that
// is not yet in the remote history. Some migrations are applied by the owner
// through reviewed owner batches (pre/post checks, approval gates) and must never
// be swept in by `db push`: the D1 profile-confidentiality hotfix (applied by hand
// in production, so its version may be missing from the remote history until the
// owner reconciles it) and the later security/integrity batches.
//
// Before anything is backed up or pushed, db-migrate.js lists the migrations and
// refuses if any of these versions would be applied. Unparseable output also
// refuses (fail closed). Ordinary new migrations are unaffected.

const OWNER_GATED_VERSIONS = [
  '20261130120000', // D1: profiles column privileges (hotfix applied by hand)
  '20261130150000', // aggregate stats validation
  '20261130160000', // leaderboard narrowing
  '20261201100000', // profiles integrity v2
  '20261201110000', // instructor relationships integrity v2
  '20261201120000', // challenges option A containment
  '20261201130000', // challenges option B participants only
];

// `supabase migration list` prints a table: LOCAL | REMOTE | TIME. A migration is
// pending when it has a local version and no remote one.
function pendingVersions(listOutput) {
  const pending = [];
  let rows = 0;
  for (const line of String(listOutput || '').split('\n')) {
    const m = /^\s*(\d{14})?\s*\|\s*(\d{14})?\s*\|/.exec(line);
    if (!m || (!m[1] && !m[2])) continue;
    rows++;
    if (m[1] && !m[2]) pending.push(m[1]);
  }
  if (rows === 0) throw new Error('[migration-guard] could not read the migration list; refusing to push');
  return pending;
}

function gatedPending(listOutput) {
  return pendingVersions(listOutput).filter((v) => OWNER_GATED_VERSIONS.includes(v));
}

module.exports = { OWNER_GATED_VERSIONS, pendingVersions, gatedPending };

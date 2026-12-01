'use strict';

// Runs the local `supabase` CLI (apps/mobile/server/node_modules/.bin/supabase)
// against the database in ~/.config/clearpass/db.env.
//
// SEC-TOOL-1: the CLI insists on a --db-url, so we give it a hostless stub
// ("postgresql:///postgres") that carries nothing. Host, port, user, database
// and PASSWORD come from the PG* variables of a strict allowlisted child
// environment (lib/dbCreds.js). No password, host, user or real URL is ever in
// argv, so nothing secret is visible in /proc/<pid>/cmdline. No account-wide
// SUPABASE_ACCESS_TOKEN is passed (the allowlist drops it).
//
// Never composed into a shell string, never passed through a shell, never
// logged: stdout/stderr are captured and scrubbed of the password (raw and
// encoded), user and host before anything is returned.

const path = require('path');
const { spawnSync } = require('child_process');
const { loadDbCredentials } = require('./dbCreds');

const SUPABASE_BIN = path.join(__dirname, '..', '..', 'node_modules', '.bin', 'supabase');

// args: CLI args BEFORE --db-url (e.g. ['migration', 'list']).
// workdir: apps/mobile (where supabase/migrations lives) by default.
// creds: injectable for tests only.
// Returns { status, stdout, stderr, error } - already scrubbed, safe to print.
function runSupabaseCli(args, { workdir, creds } = {}) {
  const c = creds || loadDbCredentials();
  const fullArgs = [...args, '--db-url', c.cliDbUrl];
  if (workdir) fullArgs.push('--workdir', workdir);

  const result = spawnSync(SUPABASE_BIN, fullArgs, {
    env: c.childEnv('supabase'),
    encoding: 'utf8',
    shell: false,
    timeout: 600000,
  });

  return {
    status: result.status,
    stdout: c.scrub(result.stdout),
    stderr: c.scrub(result.stderr),
    error: result.error ? new Error(c.scrub(result.error.message)) : undefined,
  };
}

module.exports = { runSupabaseCli };

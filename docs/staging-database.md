# Staging database: tooling and procedure

How ClearPass touches the hosted **staging** Supabase project. Staging only:
nothing here can reach production, and nothing here is applied without an
owner-approved, reviewed batch.

## Credentials

`~/.config/clearpass/staging-db.env` (mode 600, outside the repo) holds
`SUPABASE_DB_PASSWORD` and `SUPABASE_DB_URL_TEMPLATE` (the Supabase **session
pooler**, port 5432, with a literal `[YOUR-PASSWORD]` placeholder).

`server/scripts/lib/stagingCreds.js` loads it and fails closed when:

- the file is not owned by the current user or is readable by group/others;
- the URL is not `postgres.<ref>@*.pooler.supabase.com:5432/postgres`;
- the project ref is production's, or production's ref appears anywhere in
  the template;
- a pin file (`~/.config/clearpass/staging-expected-ref`) exists and the ref
  differs from it. Writes additionally require the pin.

The file path is fixed in code: no argument or environment variable can
redirect the loader at the production credentials file.

The password only ever travels in the child process environment (`PGPASSWORD`
and the other `PG*` variables): never in argv, never in a URL, never in a log.
Output from `psql` is scrubbed of the password, host, user and project ref
before it is printed, and the child inherits nothing else from the parent
environment.

## Commands (from `apps/mobile/server`)

| Command | What it does | Writes? |
|---|---|---|
| `node scripts/staging-db.js target` | Prints the masked project ref and fingerprint. No connection. | no |
| `node scripts/staging-db.js check` | Read-only connectivity and target checks (PASS/FAIL lines). | no |
| `node scripts/staging-db.js snapshot` | Read-only: public tables and RLS flags, privilege counts per API role, applied migration names. | no |
| `node scripts/staging-db.js pin --confirm <fingerprint>` | Records the expected ref after the owner has compared the masked ref with the dashboard. | local file only |
| `node scripts/staging-db.js plan <files…>` | Prints the batch hash and flags `DROP`, `TRUNCATE`, `DELETE FROM`, `ALTER COLUMN TYPE`, `DISABLE ROW LEVEL SECURITY`, `REVOKE`. No connection. | no |
| `CLEARPASS_STAGING_WRITES=yes node scripts/staging-db.js apply <files…> --approved-hash <hash>` | Runs the files in one transaction. Refuses without the pin, the variable and the exact hash of the reviewed batch. | **yes** |

Reads run inside `begin read only … rollback`, and text containing transaction
control or psql meta-commands is refused.

## Applying a batch to staging (needs owner approval of the batch)

1. Claude assembles the batch in order: `supabase/schema.sql`, then
   `supabase/migrations/*.sql` in filename order, then
   `supabase/staging/grants.sql`, plus any seed SQL.
2. `plan` prints the hash and flags. The owner reviews the files and the
   flags and approves **that hash**.
3. `apply … --approved-hash <hash>` runs it. Any change to any file changes the
   hash and the run is refused.
4. `snapshot` and the grants checks below confirm the result.

## Least-privilege grants

`supabase/staging/grants.sql` gives `anon`, `authenticated` and `service_role`
only what each table's RLS policies already allow (production instead relies
on Supabase's broad default grants plus RLS). `service_role` is data-only (no
TRUNCATE/REFERENCES/TRIGGER, no DDL).

Verify locally, with no hosted access:

```bash
docker pull postgres:17-alpine          # once
node scripts/test-staging-grants.js
```

It starts a throwaway Postgres (no published ports, tmpfs data, removed
afterwards), applies Supabase-compatible stubs with no default grants,
`schema.sql`, every migration, `grants.sql` twice (idempotency), then asserts
the exact privilege matrix (nothing missing, nothing extra) and behaviour
under each role: signed-out inserts, own-row-only writes, cross-user updates
filtered, server-only tables closed to clients, RPC execute rights, and
`service_role` unable to TRUNCATE or run DDL.

## Known production observation (not changed here)

`profiles` has a `SELECT USING (true)` policy, so every column, including
`expo_push_token`, is readable by any holder of the public anon key. Staging
grants mirror the policy, so staging reproduces production behaviour. Narrowing
it (column-level grants or a view) is a production change that needs approval
and app testing.

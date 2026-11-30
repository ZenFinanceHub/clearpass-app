-- Least-privilege table grants for the hosted STAGING Supabase project.
--
-- Why this exists: the staging project has no automatic table grants (new
-- Supabase projects can be created with the Data API default grants off), so
-- after schema.sql and the migrations nothing is reachable through the API
-- until grants are given. Production relies on Supabase's default convention
-- (broad grants to anon/authenticated, with RLS as the only gate); staging
-- deliberately grants only what each table's RLS policies already allow, so
-- a missing policy can never become an open table.
--
-- NEVER applied to production. Applied to staging only by the reviewed batch
-- in docs (staging tooling enforces the target); idempotent; safe to re-run.
-- Derived from the policies in schema.sql + migrations/ and verified by
-- server/scripts/test-staging-grants.js on a throwaway local Postgres.
--
-- Roles:
--   anon           signed-out visitors and sign-ups awaiting email confirmation
--   authenticated  signed-in users
--   service_role   the Railway server only (bypasses RLS; DML only, no DDL)

grant usage on schema public to anon, authenticated, service_role;

-- Start from nothing for the two client roles, then grant back exactly what
-- is listed below. (service_role is set explicitly further down.)
revoke all on all tables    in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke execute on all functions in schema public from public, anon, authenticated;

-- service_role is DML-only: schema.sql grants ALL on two reporting views, which
-- includes TRUNCATE/REFERENCES/TRIGGER. Take the non-DML privileges back.
revoke truncate, references, trigger on all tables in schema public from service_role;

-- ── anon ─────────────────────────────────────────────────────────────────
-- Only what a signed-out client legitimately does (policies that can pass
-- without auth.uid()): sign-up inserts its profile before email confirmation
-- gives it a session; funnel events from the taster; public aggregates.
grant select         on public.aggregate_stats to anon;
grant select         on public.challenges      to anon;  -- policy USING (true)
grant select         on public.pass_stories    to anon;  -- shared stories
grant select, insert on public.profiles        to anon;  -- policies USING/CHECK (true)
grant insert         on public.funnel_events   to anon;
grant usage          on sequence public.funnel_events_id_seq to anon;

-- ── authenticated ────────────────────────────────────────────────────────
-- Each grant is the union of commands the table's policies define; RLS then
-- narrows rows. Anything not listed here has no client access at all.
grant select                         on public.aggregate_stats             to authenticated;
grant select, insert, update         on public.challenges                  to authenticated;
grant insert                         on public.funnel_events               to authenticated;
grant usage                          on sequence public.funnel_events_id_seq to authenticated;
grant select                         on public.hazard_clips                to authenticated;
grant select                         on public.instructor_connect_accounts to authenticated;
grant select                         on public.instructor_earnings         to authenticated;
grant select, insert, update, delete on public.instructor_lesson_notes     to authenticated;
grant select, insert, update, delete on public.instructor_relationships    to authenticated;
grant select                         on public.instructor_seats            to authenticated;
grant select, insert, update, delete on public.parent_email_subscriptions  to authenticated;
grant select, insert                 on public.pass_stories                to authenticated;
grant select                         on public.payouts                     to authenticated;
grant select, insert, update         on public.profiles                    to authenticated;
grant select, insert, update         on public.progress_sharing_consent    to authenticated;
grant select, insert, update, delete on public.user_progress               to authenticated;
grant select                         on public.leaderboard                 to authenticated;

-- Functions the app calls over RPC (see schema.sql / migrations for bodies).
grant execute on function public.set_progress_sharing_consent(uuid, boolean) to authenticated;
grant execute on function public.update_aggregate_stats(text, integer, integer) to authenticated;

-- ── service_role (server only) ───────────────────────────────────────────
-- Data access for every table the server touches, including the tables that
-- are server-only (webhook dedupe, email log, verification, payouts proofs).
-- No TRUNCATE / REFERENCES / TRIGGER.
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select, update          on all sequences in schema public to service_role;
grant execute on function public.update_aggregate_stats(text, integer, integer) to service_role;
grant execute on function public.set_progress_sharing_consent(uuid, boolean) to service_role;

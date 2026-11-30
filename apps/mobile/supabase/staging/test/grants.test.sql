-- Run by server/scripts/test-staging-grants.js after stubs.sql, schema.sql,
-- the migrations and grants.sql, on a throwaway local Postgres. Any failure
-- raises and aborts (ON_ERROR_STOP).

create schema t;

-- 1. Exact privilege matrix for the client roles: nothing missing, nothing extra.
create table t.expected (grantee text, tbl text, priv text);
insert into t.expected
select g, tbl, priv from (values
  ('anon','aggregate_stats','SELECT'),('anon','challenges','SELECT'),('anon','pass_stories','SELECT'),
  ('anon','profiles','SELECT'),('anon','profiles','INSERT'),('anon','funnel_events','INSERT'),
  ('authenticated','aggregate_stats','SELECT'),
  ('authenticated','challenges','SELECT'),('authenticated','challenges','INSERT'),('authenticated','challenges','UPDATE'),
  ('authenticated','funnel_events','INSERT'),
  ('authenticated','hazard_clips','SELECT'),('authenticated','instructor_connect_accounts','SELECT'),
  ('authenticated','instructor_earnings','SELECT'),('authenticated','instructor_seats','SELECT'),
  ('authenticated','payouts','SELECT'),('authenticated','leaderboard','SELECT'),
  ('authenticated','pass_stories','SELECT'),('authenticated','pass_stories','INSERT'),
  ('authenticated','profiles','SELECT'),('authenticated','profiles','INSERT'),('authenticated','profiles','UPDATE'),
  ('authenticated','progress_sharing_consent','SELECT'),('authenticated','progress_sharing_consent','INSERT'),('authenticated','progress_sharing_consent','UPDATE')
) v(g, tbl, priv);
insert into t.expected
select 'authenticated', tbl, priv
from unnest(array['instructor_lesson_notes','instructor_relationships','parent_email_subscriptions','user_progress']) tbl,
     unnest(array['SELECT','INSERT','UPDATE','DELETE']) priv;

do $$
declare missing text; extra text;
begin
  select string_agg(e.grantee||' '||e.priv||' '||e.tbl, '; ') into missing
  from t.expected e
  where not exists (select 1 from information_schema.role_table_grants g
    where g.table_schema='public' and g.grantee=e.grantee and g.table_name=e.tbl and g.privilege_type=e.priv);
  select string_agg(g.grantee||' '||g.privilege_type||' '||g.table_name, '; ') into extra
  from information_schema.role_table_grants g
  where g.table_schema='public' and g.grantee in ('anon','authenticated')
    and not exists (select 1 from t.expected e where e.grantee=g.grantee and e.tbl=g.table_name and e.priv=g.privilege_type);
  if missing is not null then raise exception 'MISSING grants: %', missing; end if;
  if extra   is not null then raise exception 'EXTRA grants: %', extra; end if;
  -- service_role: DML on every base table, nothing else.
  if exists (select 1 from information_schema.role_table_grants g where g.table_schema='public' and g.grantee='service_role'
             and g.privilege_type not in ('SELECT','INSERT','UPDATE','DELETE')) then
    raise exception 'service_role holds a non-DML privilege';
  end if;
  if exists (select 1 from information_schema.tables x where x.table_schema='public' and x.table_type='BASE TABLE'
             and (select count(*) from information_schema.role_table_grants g where g.table_schema='public'
                  and g.grantee='service_role' and g.table_name=x.table_name) <> 4) then
    raise exception 'service_role is missing DML on a table';
  end if;
  -- No function in public is executable by PUBLIC/anon beyond the explicit list.
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
             where n.nspname='public' and p.prokind='f'
               and has_function_privilege('anon', p.oid, 'execute')) then
    raise exception 'anon can execute a public function';
  end if;
  raise notice 'PASS privilege matrix';
end $$;

-- 2. Behaviour under each role (RLS + grants together).
create function t.as_user(r text, sub text, stmt text, expect text) returns void language plpgsql as $$
declare outcome text := 'ok';
begin
  perform set_config('request.jwt.claim.sub', coalesce(sub,''), true);
  execute format('set local role %I', r);
  begin
    execute stmt;
  exception when insufficient_privilege then outcome := 'denied';
            when others then outcome := 'error:'||sqlstate;
  end;
  reset role;
  if outcome <> expect then
    raise exception 'FAIL [% as %]: expected %, got % -- %', r, coalesce(sub,'-'), expect, outcome, stmt;
  end if;
end $$;
create function t.rows_visible(r text, sub text, stmt text) returns bigint language plpgsql as $$
declare n bigint;
begin
  perform set_config('request.jwt.claim.sub', coalesce(sub,''), true);
  execute format('set local role %I', r);
  execute 'select count(*) from ('||stmt||') q' into n;
  reset role;
  return n;
end $$;
grant usage on schema t to public;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000000a','a@example.test'),
  ('00000000-0000-0000-0000-00000000000b','b@example.test');
insert into public.profiles (id, username) values
  ('00000000-0000-0000-0000-00000000000a','user_a'),('00000000-0000-0000-0000-00000000000b','user_b');
insert into public.user_progress (id, progress) values
  ('00000000-0000-0000-0000-00000000000a','{}'),('00000000-0000-0000-0000-00000000000b','{}');

do $$
declare a text := '00000000-0000-0000-0000-00000000000a'; b text := '00000000-0000-0000-0000-00000000000b';
begin
  -- funnel_events: insert-only, own rows only.
  perform t.as_user('anon', null, $q$insert into public.funnel_events (event, anon_id) values ('taster_started','anon-test-0001')$q$, 'ok');
  perform t.as_user('anon', null, format($q$insert into public.funnel_events (event, anon_id, user_id) values ('x','anon-test-0002','%s')$q$, a), 'denied');
  perform t.as_user('authenticated', a, format($q$insert into public.funnel_events (event, anon_id, user_id) values ('x','anon-test-0003','%s')$q$, a), 'ok');
  perform t.as_user('authenticated', a, format($q$insert into public.funnel_events (event, anon_id, user_id) values ('x','anon-test-0004','%s')$q$, b), 'denied');
  perform t.as_user('authenticated', a, 'select * from public.funnel_events', 'denied');
  perform t.as_user('anon', null, 'select * from public.funnel_events', 'denied');
  perform t.as_user('authenticated', a, 'update public.funnel_events set event = ''y''', 'denied');
  perform t.as_user('authenticated', a, 'delete from public.funnel_events', 'denied');
  -- user_progress: own row only.
  if t.rows_visible('authenticated', a, 'select * from public.user_progress') <> 1 then raise exception 'user_progress leaks rows'; end if;
  if t.rows_visible('anon', null, 'select 1') <> 1 then raise exception 'anon sanity'; end if;
  perform t.as_user('anon', null, 'select * from public.user_progress', 'denied');
  perform t.as_user('authenticated', a, format($q$update public.user_progress set progress = '{"x":1}' where id = '%s'$q$, b), 'ok'); -- RLS filters to 0 rows
  if (select progress from public.user_progress where id = b::uuid) <> '{}'::jsonb then raise exception 'cross-user update succeeded'; end if;
  -- server-only tables are closed to clients.
  perform t.as_user('authenticated', a, 'select * from public.email_log', 'denied');
  perform t.as_user('anon', null, 'select * from public.waitlist', 'denied');
  perform t.as_user('authenticated', a, 'insert into public.stripe_webhook_events default values', 'denied');
  perform t.as_user('authenticated', a, 'select * from public.revenuecat_webhook_events', 'denied');
  -- profiles sign-up path before email confirmation (anon insert), no anon update/delete.
  insert into auth.users (id, email) values ('00000000-0000-0000-0000-00000000000c','c@example.test');
  perform t.as_user('anon', null, $q$insert into public.profiles (id, username) values ('00000000-0000-0000-0000-00000000000c','user_c')$q$, 'ok');
  perform t.as_user('anon', null, 'update public.profiles set username = ''z''', 'denied');
  perform t.as_user('anon', null, 'delete from public.profiles', 'denied');
  -- RPC execute.
  perform t.as_user('anon', null, $q$select public.update_aggregate_stats('t', 1, 1)$q$, 'denied');
  perform t.as_user('authenticated', a, $q$select public.update_aggregate_stats('t', 1, 1)$q$, 'ok');
  perform t.as_user('anon', null, $q$select admin.verify_instructor('00000000-0000-0000-0000-00000000000a')$q$, 'denied');
  perform t.as_user('authenticated', a, $q$select admin.verify_instructor('00000000-0000-0000-0000-00000000000a')$q$, 'denied');
  -- service_role: data access yes, DDL / truncate no.
  perform t.as_user('service_role', null, 'select count(*) from public.email_log', 'ok');
  perform t.as_user('service_role', null, 'truncate public.email_log', 'denied');
  perform t.as_user('service_role', null, 'create table public.t_x (i int)', 'denied');
  raise notice 'PASS behaviour';
end $$;

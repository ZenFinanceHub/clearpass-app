'use strict';

/**
 * Synthetic seed data for hosted STAGING (batch B). Core logic only, with the
 * Supabase admin client, the clock-free password generator and the credential
 * writer injected, so every rule is unit-tested without a network.
 *
 * Rules:
 *  - Only @example.invalid accounts (a reserved domain that can never receive
 *    mail). Anything else in the fixture list is refused.
 *  - The target must be an https://<ref>.supabase.co URL whose ref is not
 *    production's and equals the pinned staging ref; the service key's
 *    (public) JWT claims must name the same ref and the service_role role.
 *  - One securely generated password PER ACCOUNT (24 chars of CSPRNG output),
 *    written only to a mode-600 file in ~/.config/clearpass, never printed,
 *    logged or put in argv. Re-running rotates them and rewrites the file.
 *  - Every account is flagged exclude_from_stats + account_class 'internal'
 *    and user_metadata { seeded_staging: true, e2e: true } so no stats post,
 *    email, or metric ever treats them as real learners.
 *  - Hash-gated: `plan` prints a hash of the exact operations; `apply` needs
 *    CLEARPASS_STAGING_WRITES=yes and that hash.
 */

const crypto = require('crypto');

const PRODUCTION_PROJECT_REF = 'secavejbaapapvvqbwed';
const SYNTHETIC_DOMAIN = '@example.invalid';

class SeedError extends Error {
  constructor(message) {
    super(`[seed-staging] ${message}`);
    this.name = 'SeedError';
  }
}

/** Fixtures reused from seed-local (same progress blobs), staging-safe subset. */
function stagingAccounts(allAccounts) {
  const accounts = allAccounts.filter((a) => a.email.endsWith(SYNTHETIC_DOMAIN));
  if (accounts.length === 0) throw new SeedError('no synthetic accounts in the fixture list');
  for (const a of accounts) {
    if (!/^[a-z0-9-]+@example\.invalid$/.test(a.email)) throw new SeedError(`unexpected account address: ${a.email}`);
  }
  return accounts;
}

/** Stable description of what apply will do (no passwords, no timestamps). */
function planOperations(accounts) {
  const ops = [];
  for (const a of accounts) {
    ops.push({
      op: 'auth-user', email: a.email, name: a.name, type: a.type,
      instructorCode: a.instructorCode || null, hasProgress: !!a.progress, authOnly: !!a.authOnly,
    });
  }
  for (const a of accounts.filter((x) => x.pupil)) ops.push({ op: 'link', instructor: 'instructor@example.invalid', pupil: a.email });
  return ops;
}

function planHash(ops) {
  return crypto.createHash('sha256').update(JSON.stringify(ops)).digest('hex');
}

function b64urlJson(part) {
  try {
    return JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

/** Validates URL + key + pin. Returns { ref, host }. Throws SeedError. Never includes the key in a message. */
function assertStagingTarget({ url, serviceKey, pinnedRef }) {
  if (!pinnedRef) throw new SeedError('no pinned staging ref (run `staging-db.js pin` first)');
  let u;
  try { u = new URL(String(url || '').trim()); } catch { throw new SeedError('SUPABASE_URL is missing or invalid'); }
  const m = /^([a-z]{20})\.supabase\.co$/.exec(u.hostname.toLowerCase());
  if (u.protocol !== 'https:' || !m) throw new SeedError('SUPABASE_URL must be https://<project-ref>.supabase.co');
  const ref = m[1];
  if (ref === PRODUCTION_PROJECT_REF || String(url).toLowerCase().includes(PRODUCTION_PROJECT_REF)) {
    throw new SeedError('target is PRODUCTION. Refusing');
  }
  if (ref !== pinnedRef.trim()) throw new SeedError('target ref does not match the pinned staging ref. Refusing');
  const parts = String(serviceKey || '').split('.');
  const claims = parts.length === 3 ? b64urlJson(parts[1]) : null;
  if (!claims) throw new SeedError('SUPABASE_SERVICE_KEY is not a Supabase JWT');
  if (claims.role !== 'service_role') throw new SeedError('SUPABASE_SERVICE_KEY is not a service_role key');
  if (claims.ref !== ref) throw new SeedError('SUPABASE_SERVICE_KEY belongs to a different project than SUPABASE_URL. Refusing');
  return { ref, host: u.hostname.toLowerCase() };
}

function generatePassword(randomBytes = crypto.randomBytes) {
  return randomBytes(18).toString('base64url'); // 24 chars, 144 bits
}

async function check(label, promise) {
  const { error } = await promise;
  if (error) throw new SeedError(`${label}: ${error.message || error}`);
}

async function findUserByEmail(admin, email) {
  for (let page = 1; ; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new SeedError(`list users: ${error.message}`);
    const match = data.users.find((u) => u.email?.toLowerCase() === email);
    if (match) return match;
    if (data.users.length < 200) return null;
  }
}

/**
 * @param {{ admin: any, accounts: any[], writeCredentials: (creds: Record<string,string>) => void,
 *           genPassword?: () => string, log?: (s: string) => void }} deps
 * @returns {Promise<{ count: number }>}
 */
async function runSeed({ admin, accounts, writeCredentials, genPassword = generatePassword, log = () => {} }) {
  const creds = {};
  const ids = {};
  for (const a of accounts) {
    const password = genPassword();
    if (typeof password !== 'string' || password.length < 20) throw new SeedError('generated password too short');
    creds[a.email] = password;
    const metadata = { account_class: 'internal', seeded_staging: true, e2e: true, display_name: a.name };
    let user = await findUserByEmail(admin, a.email);
    if (user) {
      const { error } = await admin.auth.admin.updateUserById(user.id, { password, user_metadata: metadata, email_confirm: true });
      if (error) throw new SeedError(`update ${a.email}: ${error.message}`);
    } else {
      const { data, error } = await admin.auth.admin.createUser({ email: a.email, password, email_confirm: true, user_metadata: metadata });
      if (error) throw new SeedError(`create ${a.email}: ${error.message}`);
      user = data.user;
    }
    ids[a.email] = user.id;

    if (a.authOnly) {
      await check(`clear progress ${a.email}`, admin.from('user_progress').delete().eq('id', user.id));
      await check(`clear profile ${a.email}`, admin.from('profiles').delete().eq('id', user.id));
      log(`${a.email} auth only`);
      continue;
    }
    await check(`profile ${a.email}`, admin.from('profiles').upsert({
      id: user.id, username: a.name, display_name: a.name, account_type: a.type,
      exclude_from_stats: true, account_class: 'internal',
      ...(a.instructorCode ? { instructor_code: a.instructorCode } : {}),
    }));
    if (a.progress) {
      await check(`progress ${a.email}`, admin.from('user_progress').upsert({
        id: user.id, progress: { userId: user.id, ...a.progress }, updated_at: new Date().toISOString(),
      }));
    }
    log(`${a.email} ${a.type}`);
  }

  // Credentials are written BEFORE the links, right after the accounts exist, so
  // a failure later never leaves accounts whose passwords were lost.
  writeCredentials(creds);

  const instructorId = ids['instructor@example.invalid'];
  if (instructorId) {
    await check('clear relationships', admin.from('instructor_relationships').delete().eq('instructor_id', instructorId));
    for (const a of accounts.filter((x) => x.pupil)) {
      await check(`relationship ${a.email}`, admin.from('instructor_relationships').insert({
        instructor_id: instructorId, learner_id: ids[a.email], learner_email: a.email, learner_name: a.name, status: 'accepted',
      }));
      await check(`consent ${a.email}`, admin.from('progress_sharing_consent')
        .upsert({ learner_id: ids[a.email], instructor_id: instructorId, consented: true }, { onConflict: 'learner_id,instructor_id' }));
    }
  }
  return { count: accounts.length };
}

module.exports = {
  SeedError, SYNTHETIC_DOMAIN, PRODUCTION_PROJECT_REF,
  stagingAccounts, planOperations, planHash, assertStagingTarget, generatePassword, runSeed,
};

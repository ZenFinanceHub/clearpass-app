'use strict';

/**
 * Account deletion for product-analytics rows (public.funnel_events).
 *
 * funnel_events.user_id cascades when the auth user is deleted, but rows
 * written BEFORE sign-up carry only the device's random anon_id (user_id is
 * null) and would survive. They are removed here, with these rules:
 *
 *  - The anon_ids to erase are derived on the server from the database: the
 *    anon_ids that appear on rows already tied to THIS account (user_id = the
 *    verified caller). Nothing from the request body is used, so a caller can
 *    never name someone else's identifier.
 *  - Only rows with no account (user_id IS NULL) are deleted by anon_id. Rows
 *    tied to a different account on a shared device are left alone.
 *  - Several devices are covered: every anon_id the account has ever logged
 *    from is collected.
 *  - Server-written billing markers (anon_id `revenuecat:<id>`) are not device
 *    identifiers; they go with the account via the user_id cascade.
 *  - Must run BEFORE the auth user is deleted (the cascade would remove the
 *    link). On failure the caller aborts so the account (and so the link)
 *    still exists for a retry.
 *
 * Limit: pre-sign-up events from a device that never logged a signed-in event
 * cannot be linked to the account. They are anonymous, are removed by the
 * retention period, and the device identifier is deleted on consent
 * withdrawal.
 */

const PAGE = 1000;
const MAX_PAGES = 50;
const CHUNK = 100;
const MISSING_TABLE = new Set(['42P01', 'PGRST205']);

function missingTable(error) {
  return !!error && MISSING_TABLE.has(error.code);
}

async function linkedAnonIds(admin, userId) {
  const ids = new Set();
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data, error } = await admin
      .from('funnel_events')
      .select('anon_id')
      .eq('user_id', userId)
      .order('id', { ascending: true })
      .range(page * PAGE, page * PAGE + PAGE - 1);
    if (error) return { error, ids };
    for (const row of data || []) {
      if (typeof row.anon_id === 'string' && !row.anon_id.startsWith('revenuecat:')) ids.add(row.anon_id);
    }
    if (!data || data.length < PAGE) return { error: null, ids };
  }
  return { error: null, ids }; // 50k rows: more than any single account produces
}

/**
 * @returns {Promise<{ ok: true, devices: number } | { ok: false, error: unknown }>}
 */
async function deleteAnalyticsForUser(admin, userId) {
  if (typeof userId !== 'string' || !userId) return { ok: false, error: new Error('userId required') };

  const linked = await linkedAnonIds(admin, userId);
  if (missingTable(linked.error)) return { ok: true, devices: 0 };
  if (linked.error) return { ok: false, error: linked.error };

  const all = [...linked.ids];
  for (let i = 0; i < all.length; i += CHUNK) {
    const { error } = await admin
      .from('funnel_events')
      .delete()
      .is('user_id', null)
      .in('anon_id', all.slice(i, i + CHUNK));
    if (error) return { ok: false, error };
  }

  const own = await admin.from('funnel_events').delete().eq('user_id', userId);
  if (own.error) return { ok: false, error: own.error };
  return { ok: true, devices: all.length };
}

module.exports = { deleteAnalyticsForUser };

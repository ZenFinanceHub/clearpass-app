'use strict';

/**
 * Retention for public.funnel_events (product analytics): rows older than
 * RETENTION_MONTHS are deleted. Called by POST /api/cron/purge-analytics
 * (cron-auth protected). NOT scheduled anywhere: activating it is a separate,
 * owner-approved step (docs: analytics retention).
 *
 * No marker exemption. The server-written markers (iap_sandbox_purchase,
 * iap_trial_*) are read only within the daily-stats look-back of days
 * (proxy.js: 24h for trial markers, FUNNEL_LOOKBACK_DAYS for the sandbox
 * exclusion), so 14 months is far longer than any use of them. Nothing reads
 * them for eligibility or fraud decisions. Billing records live in
 * RevenueCat/Stripe, not here.
 */

const RETENTION_MONTHS = 14;
const BATCH = 1000;
const MAX_BATCHES_PER_RUN = 50; // 50,000 rows per call; the next run continues

/** The instant `months` calendar months before `now` (UTC). Clamps 31 -> end of shorter month. */
function retentionCutoff(now, months = RETENTION_MONTHS) {
  const d = new Date(now.getTime());
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d;
}

/**
 * @returns {Promise<{ ok: boolean, deleted: number, cutoff: string, more: boolean, error?: unknown }>}
 */
async function purgeOldFunnelEvents(admin, now = new Date(), months = RETENTION_MONTHS) {
  const cutoff = retentionCutoff(now, months).toISOString();
  let deleted = 0;
  for (let i = 0; i < MAX_BATCHES_PER_RUN; i++) {
    const { data, error } = await admin
      .from('funnel_events')
      .select('id')
      .lt('created_at', cutoff)
      .order('id', { ascending: true })
      .limit(BATCH);
    if (error) return { ok: false, deleted, cutoff, more: false, error };
    if (!data || data.length === 0) return { ok: true, deleted, cutoff, more: false };
    const { error: delErr } = await admin.from('funnel_events').delete().in('id', data.map((r) => r.id));
    if (delErr) return { ok: false, deleted, cutoff, more: true, error: delErr };
    deleted += data.length;
    if (data.length < BATCH) return { ok: true, deleted, cutoff, more: false };
  }
  return { ok: true, deleted, cutoff, more: true };
}

module.exports = { RETENTION_MONTHS, retentionCutoff, purgeOldFunnelEvents };

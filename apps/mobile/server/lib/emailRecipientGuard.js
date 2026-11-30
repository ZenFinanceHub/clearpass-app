'use strict';

/**
 * Outside production, email may only go to an explicit allow-list, so a staging
 * or local server wired to a real email key can never reach a real learner,
 * parent or instructor. Production (including unset CLEARPASS_SERVER_ENV)
 * is unchanged: no restriction.
 *
 * EMAIL_ALLOWED_RECIPIENTS: comma-separated exact addresses, plus the
 * `@example.invalid` domain is never deliverable anyway. Empty/unset = nothing
 * is allowed (fail closed).
 */
const { resolveServerEnv } = require('./serverEnv');

function assertRecipientAllowed(to, env = process.env) {
  if (resolveServerEnv(env) === 'production') return;
  const allowed = String(env.EMAIL_ALLOWED_RECIPIENTS || '')
    .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const addr = String(to || '').trim().toLowerCase();
  if (!addr || !allowed.includes(addr)) {
    throw new Error('Email blocked: recipient is not in EMAIL_ALLOWED_RECIPIENTS (non-production server)');
  }
}

module.exports = { assertRecipientAllowed };

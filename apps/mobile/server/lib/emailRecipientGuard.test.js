'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { assertRecipientAllowed } = require('./emailRecipientGuard');

test('production and unset environments are unrestricted', () => {
  assertRecipientAllowed('anyone@example.com', {});
  assertRecipientAllowed('anyone@example.com', { CLEARPASS_SERVER_ENV: 'production' });
  assertRecipientAllowed('anyone@example.com', { CLEARPASS_SERVER_ENV: '' });
});

test('staging and local refuse everything unless allow-listed (fail closed)', () => {
  for (const CLEARPASS_SERVER_ENV of ['staging', 'local']) {
    assert.throws(() => assertRecipientAllowed('learner@gmail.com', { CLEARPASS_SERVER_ENV }), /blocked/);
    assert.throws(() => assertRecipientAllowed('learner@gmail.com', { CLEARPASS_SERVER_ENV, EMAIL_ALLOWED_RECIPIENTS: '' }), /blocked/);
  }
});

test('allow-list is exact and case-insensitive; no wildcards or domains', () => {
  const env = { CLEARPASS_SERVER_ENV: 'staging', EMAIL_ALLOWED_RECIPIENTS: 'delivered@resend.dev, Owner@Example.com' };
  assertRecipientAllowed('delivered@resend.dev', env);
  assertRecipientAllowed('OWNER@example.com', env);
  assert.throws(() => assertRecipientAllowed('other@resend.dev', env), /blocked/);
  assert.throws(() => assertRecipientAllowed('x@example.com', env), /blocked/);
  assert.throws(() => assertRecipientAllowed('', env), /blocked/);
  assert.throws(() => assertRecipientAllowed(undefined, env), /blocked/);
  assert.throws(() => assertRecipientAllowed('delivered@resend.dev.evil.com', env), /blocked/);
});

test('an invalid server env still throws (never guesses)', () => {
  assert.throws(() => assertRecipientAllowed('a@b.c', { CLEARPASS_SERVER_ENV: 'prod' }));
});

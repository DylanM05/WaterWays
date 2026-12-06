// Apple purchase ownership rules. Uses Xcode transactions, which Apple's library decodes without a
// signature when unsigned testing is enabled; appleSignatures.test.js covers the signed path.
process.env.NODE_ENV = 'test';
process.env.APPLE_ALLOW_UNSIGNED_TESTING = 'true';
delete process.env.APPLE_APP_ID;

const { test, beforeEach, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const AppleSubscription = require('../models/AppleSubscription');
const AppleSubscriptionAccount = require('../models/AppleSubscriptionAccount');
const controller = require('../controllers/appleSubscriptionController');
const { fakeModel, serve } = require('./helpers');

const MONTHLY = 'ca.waterways.native.premium.monthly';
const TOKEN_A = '11111111-1111-4111-8111-111111111111';
const TOKEN_B = '22222222-2222-4222-8222-222222222222';
const DAY = 24 * 60 * 60 * 1000;

function xcodePayload(payload) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'ES256', x5c: [] })}.${encode(payload)}.unsigned`;
}

function xcodeTransaction(fields) {
  return xcodePayload({
    bundleId: 'ca.waterways.native',
    environment: 'Xcode',
    productId: MONTHLY,
    type: 'Auto-Renewable Subscription',
    inAppOwnershipType: 'PURCHASED',
    signedDate: Date.now(),
    purchaseDate: Date.now() - DAY,
    expiresDate: Date.now() + 29 * DAY,
    ...fields
  });
}

let subscriptions;
let api;

before(async () => {
  // The controller logs each rejected transaction.
  console.warn = () => {};
  console.error = () => {};
  const app = express();
  app.use(express.json({ limit: '200kb' }));
  app.use((req, res, next) => {
    req.userId = req.headers['x-test-user'];
    next();
  });
  app.post('/verify', controller.verifyTransaction);
  app.post('/notify', controller.handleServerNotification);
  app.get('/account-token', controller.getAccountToken);
  api = await serve(app);
});

after(() => api.close());

beforeEach(() => {
  subscriptions = fakeModel(AppleSubscription);
  fakeModel(AppleSubscriptionAccount, [
    { userId: 'user_a', appAccountToken: TOKEN_A },
    { userId: 'user_b', appAccountToken: TOKEN_B }
  ]);
});

const verify = (user, fields) => api.request('/verify', {
  method: 'POST',
  headers: { 'x-test-user': user },
  body: { signedTransaction: xcodeTransaction(fields) }
});

test('stores a purchase made with the buyer\'s own app account token', async () => {
  const response = await verify('user_a', { transactionId: 't1', originalTransactionId: 'o1', appAccountToken: TOKEN_A });
  assert.equal(response.status, 200);
  assert.equal(subscriptions.length, 1);
  assert.equal(subscriptions[0].userId, 'user_a');
  assert.equal(subscriptions[0].productId, MONTHLY);
  assert.ok(subscriptions[0].expiresAt > new Date());
});

test('rejects a purchase made under another account\'s app account token', async () => {
  const response = await verify('user_a', { transactionId: 't1', originalTransactionId: 'o1', appAccountToken: TOKEN_B });
  assert.equal(response.status, 403);
  assert.equal(subscriptions.length, 0);
});

test('rejects a purchase without an app account token', async () => {
  const response = await verify('user_a', { transactionId: 't1', originalTransactionId: 'o1' });
  assert.equal(response.status, 403);
  assert.equal(subscriptions.length, 0);
});

test('rejects products that are not WaterWays subscriptions', async () => {
  const response = await verify('user_a', {
    transactionId: 't1', originalTransactionId: 'o1', appAccountToken: TOKEN_A, productId: 'com.example.other'
  });
  assert.equal(response.status, 400);
  assert.equal(subscriptions.length, 0);
});

test('rejects transactions for another app', async () => {
  const response = await verify('user_a', {
    transactionId: 't1', originalTransactionId: 'o1', appAccountToken: TOKEN_A, bundleId: 'com.example.app'
  });
  assert.equal(response.status, 400);
  assert.equal(subscriptions.length, 0);
});

test('refuses a subscription that is already linked to another account', async () => {
  subscriptions.push({ userId: 'user_b', originalTransactionId: 'o1', transactionId: 't1', purchaseDate: new Date(Date.now() - DAY) });
  const response = await verify('user_a', { transactionId: 't2', originalTransactionId: 'o1', appAccountToken: TOKEN_A });
  assert.equal(response.status, 409);
  assert.equal(subscriptions[0].userId, 'user_b');
});

test('ignores an older purchase that arrives after a newer one', async () => {
  subscriptions.push({
    userId: 'user_a', originalTransactionId: 'o1', transactionId: 't2', purchaseDate: new Date(Date.now() - DAY)
  });
  const response = await verify('user_a', {
    transactionId: 't1', originalTransactionId: 'o1', appAccountToken: TOKEN_A, purchaseDate: Date.now() - 40 * DAY
  });
  assert.equal(response.status, 200);
  assert.equal(subscriptions[0].transactionId, 't2');
});

test('a newer purchase (renewal or plan change) replaces the stored one', async () => {
  subscriptions.push({
    userId: 'user_a', originalTransactionId: 'o1', transactionId: 't1', purchaseDate: new Date(Date.now() - 40 * DAY)
  });
  const response = await verify('user_a', {
    transactionId: 't2', originalTransactionId: 'o1', appAccountToken: TOKEN_A, productId: 'ca.waterways.native.premium.annual'
  });
  assert.equal(response.status, 200);
  assert.equal(subscriptions[0].transactionId, 't2');
  assert.equal(subscriptions[0].productId, 'ca.waterways.native.premium.annual');
});

test('applies a refund to the buyer\'s own subscription even without an app account token', async () => {
  subscriptions.push({ userId: 'user_a', originalTransactionId: 'o1', transactionId: 't1', revocationDate: null });
  const response = await verify('user_a', { transactionId: 't1', originalTransactionId: 'o1', revocationDate: Date.now() });
  assert.equal(response.status, 200);
  assert.equal(response.body.revoked, true);
  assert.ok(subscriptions[0].revocationDate instanceof Date);
});

test('replaying the pre-refund transaction after a refund keeps it revoked', async () => {
  const purchase = { transactionId: 't1', originalTransactionId: 'o1', appAccountToken: TOKEN_A, signedDate: Date.now() - DAY };
  assert.equal((await verify('user_a', purchase)).status, 200);
  const refunded = await verify('user_a', { ...purchase, signedDate: Date.now(), revocationDate: Date.now() });
  assert.equal(refunded.status, 200);
  const revokedAt = subscriptions[0].revocationDate;
  assert.ok(revokedAt instanceof Date);

  const replay = await verify('user_a', purchase);
  assert.equal(replay.status, 200);
  assert.equal(subscriptions[0].revocationDate, revokedAt);
});

test('a same-transaction update never clears a refund, even when signed later', async () => {
  const revokedAt = new Date(Date.now() - DAY);
  subscriptions.push({
    userId: 'user_a', originalTransactionId: 'o1', transactionId: 't1', revocationDate: revokedAt,
    signedDate: new Date(Date.now() - DAY)
  });
  const response = await verify('user_a', { transactionId: 't1', originalTransactionId: 'o1', appAccountToken: TOKEN_A });
  assert.equal(response.status, 200);
  assert.equal(subscriptions[0].revocationDate, revokedAt);
});

test('an older payload for the stored transaction does not overwrite a newer one', async () => {
  const newer = new Date(Date.now() - DAY);
  const expiresAt = new Date(Date.now() + 60 * DAY);
  subscriptions.push({
    userId: 'user_a', originalTransactionId: 'o1', transactionId: 't1', signedDate: newer, expiresAt, revocationDate: null
  });
  const response = await verify('user_a', {
    transactionId: 't1', originalTransactionId: 'o1', appAccountToken: TOKEN_A,
    signedDate: Date.now() - 2 * DAY, expiresDate: Date.now() + 5 * DAY
  });
  assert.equal(response.status, 200);
  assert.equal(subscriptions[0].signedDate, newer);
  assert.equal(subscriptions[0].expiresAt, expiresAt);
});

test('a new purchase after a refund grants premium again', async () => {
  subscriptions.push({
    userId: 'user_a', originalTransactionId: 'o1', transactionId: 't1', purchaseDate: new Date(Date.now() - 40 * DAY),
    signedDate: new Date(Date.now() - 10 * DAY), revocationDate: new Date(Date.now() - 10 * DAY), environment: 'Xcode',
    expiresAt: new Date(Date.now() - 10 * DAY)
  });
  const response = await verify('user_a', { transactionId: 't2', originalTransactionId: 'o1', appAccountToken: TOKEN_A });
  assert.equal(response.status, 200);
  assert.equal(subscriptions[0].transactionId, 't2');
  assert.equal(subscriptions[0].revocationDate, null);
  assert.equal(await AppleSubscription.countDocuments(AppleSubscription.activeFilter('user_a')), 1);
});

test('a refund cannot touch another account\'s subscription', async () => {
  subscriptions.push({ userId: 'user_b', originalTransactionId: 'o1', transactionId: 't1', revocationDate: null });
  const response = await verify('user_a', { transactionId: 't1', originalTransactionId: 'o1', revocationDate: Date.now() });
  assert.equal(response.status, 403);
  assert.equal(subscriptions[0].revocationDate, null);
});

test('verifying a purchase requires sign-in', async () => {
  const response = await api.request('/verify', { method: 'POST', body: { signedTransaction: xcodeTransaction({}) } });
  assert.equal(response.status, 401);
});

test('each account gets one stable app account token', async () => {
  const accounts = fakeModel(AppleSubscriptionAccount);
  const first = await api.request('/account-token', { headers: { 'x-test-user': 'user_new' } });
  const second = await api.request('/account-token', { headers: { 'x-test-user': 'user_new' } });
  assert.equal(first.status, 200);
  assert.match(first.body.appAccountToken, /^[0-9a-f-]{36}$/);
  assert.equal(second.body.appAccountToken, first.body.appAccountToken);
  assert.equal(accounts.length, 1);
});

const notify = (notificationType, signedDate, fields) => api.request('/notify', {
  method: 'POST',
  body: {
    signedPayload: xcodePayload({
      notificationType,
      signedDate,
      data: { environment: 'Xcode', bundleId: 'ca.waterways.native', signedTransactionInfo: xcodeTransaction(fields) }
    })
  }
});

test('an ordinary purchase verification preserves a recorded refund', async () => {
  const transaction = { transactionId: 't1', originalTransactionId: 'o1', appAccountToken: TOKEN_A };
  const refundedAt = Date.now();
  assert.equal((await verify('user_a', { ...transaction, revocationDate: refundedAt })).status, 200);
  assert.equal((await verify('user_a', transaction)).status, 200);
  assert.equal(subscriptions[0].revocationDate.getTime(), refundedAt);
});

test('refund notifications keep their own order across ordinary verifications', async () => {
  const transaction = { transactionId: 't1', originalTransactionId: 'o1', appAccountToken: TOKEN_A };
  const now = Date.now();
  assert.equal((await verify('user_a', { ...transaction, signedDate: now - 3000 })).status, 200);
  const refund = { ...transaction, appAccountToken: undefined, revocationDate: now - 2000, signedDate: now - 2000 };
  assert.equal((await notify('REFUND', now - 2000, refund)).status, 200);
  assert.equal((await verify('user_a', { ...transaction, signedDate: now })).status, 200);
  assert.equal(subscriptions[0].revocationDate.getTime(), now - 2000);
  assert.equal((await notify('REFUND_REVERSED', now - 1000, transaction)).status, 200);
  assert.equal(subscriptions[0].revocationDate, null);
  assert.equal((await notify('REFUND', now - 2000, refund)).status, 200);
  assert.equal(subscriptions[0].revocationDate, null);
});

test('a legacy refund only accepts a reversal newer than its stored revocation', async () => {
  const now = Date.now();
  const transaction = { transactionId: 't1', originalTransactionId: 'o1', appAccountToken: TOKEN_A };
  subscriptions.push({
    userId: 'user_a', transactionId: 't1', originalTransactionId: 'o1', revocationDate: new Date(now - 1000)
  });

  assert.equal((await notify('REFUND_REVERSED', now - 2000, transaction)).status, 200);
  assert.equal(subscriptions[0].revocationDate.getTime(), now - 1000);
  assert.equal((await notify('REFUND_REVERSED', now, transaction)).status, 200);
  assert.equal(subscriptions[0].revocationDate, null);
});

test('acknowledges a first purchase already stored by a concurrent verification', async () => {
  const create = AppleSubscription.create;
  AppleSubscription.create = async values => {
    await create(values);
    const error = new Error('Duplicate key');
    error.code = 11000;
    throw error;
  };
  try {
    const transaction = { transactionId: 't1', originalTransactionId: 'o1', appAccountToken: TOKEN_A };
    assert.equal((await verify('user_a', transaction)).status, 200);
    assert.equal(subscriptions.length, 1);
  } finally {
    AppleSubscription.create = create;
  }
});

test('returns 503 when concurrent updates exhaust retries', async () => {
  const now = Date.now();
  subscriptions.push({
    userId: 'user_a', originalTransactionId: 'o1', transactionId: 't1', signedDate: new Date(now - 5000), revocationDate: null
  });
  const updateOne = AppleSubscription.updateOne;
  let attempts = 0;
  AppleSubscription.updateOne = async () => {
    attempts++;
    return { matchedCount: 0, modifiedCount: 0 };
  };
  try {
    const transaction = { transactionId: 't1', originalTransactionId: 'o1', appAccountToken: TOKEN_A, signedDate: now };
    const verifyResponse = await verify('user_a', transaction);
    assert.equal(verifyResponse.status, 503);
    assert.equal(attempts, 4);

    attempts = 0;
    const notifyResponse = await notify('DID_RENEW', now, transaction);
    assert.equal(notifyResponse.status, 503);
    assert.equal(attempts, 4);
  } finally {
    AppleSubscription.updateOne = updateOne;
  }
});

test('refuses a transaction ID already linked to another account', async () => {
  subscriptions.push({
    userId: 'user_b', originalTransactionId: 'o2', transactionId: 't1', purchaseDate: new Date(Date.now() - DAY)
  });
  const response = await verify('user_a', { transactionId: 't1', originalTransactionId: 'o1', appAccountToken: TOKEN_A });
  assert.equal(response.status, 409);
  assert.equal(subscriptions.length, 1);
  assert.equal(subscriptions[0].userId, 'user_b');
});

test('rejects oversized server notification payloads', async () => {
  const response = await api.request('/notify', {
    method: 'POST',
    body: { signedPayload: 'a'.repeat(100001) }
  });
  assert.equal(response.status, 400);
});

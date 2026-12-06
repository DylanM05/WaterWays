const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Environment, SignedDataVerifier } = require('@apple/app-store-server-library');
const AppleSubscription = require('../models/AppleSubscription');
const AppleSubscriptionAccount = require('../models/AppleSubscriptionAccount');

const DEFAULT_PRODUCTS = 'ca.waterways.native.premium.monthly,ca.waterways.native.premium.annual';
const DEFAULT_ROOT_CA = path.join(__dirname, '..', 'certs', 'AppleRootCA-G3.cer');
const appleDate = v => (Number.isFinite(v) && v > 0 ? new Date(v) : null);
const allowedProductIds = () => (process.env.APPLE_SUBSCRIPTION_PRODUCT_IDS || DEFAULT_PRODUCTS).split(',').map(v => v.trim()).filter(Boolean);

let cachedVerifiers;

async function getOrCreateAccount(userId) {
  const existing = await AppleSubscriptionAccount.findOne({ userId }).lean();
  if (existing) return existing;
  try {
    return await AppleSubscriptionAccount.create({ userId, appAccountToken: crypto.randomUUID() });
  } catch (error) {
    if (error.code !== 11000) throw error;
    return AppleSubscriptionAccount.findOne({ userId }).lean();
  }
}

function createVerifiers() {
  if (cachedVerifiers) return cachedVerifiers;
  const rootPath = process.env.APPLE_ROOT_CA_PATH || DEFAULT_ROOT_CA;
  const rootCert = fs.readFileSync(path.isAbsolute(rootPath) ? rootPath : path.resolve(process.cwd(), rootPath));
  const bundleId = process.env.APPLE_BUNDLE_ID || 'ca.waterways.native';
  const appAppleId = process.env.APPLE_APP_ID ? Number(process.env.APPLE_APP_ID) : undefined;

  const environments = [];
  if (Number.isInteger(appAppleId)) environments.push(Environment.PRODUCTION);
  else console.error('APPLE_APP_ID is not set; App Store (production) purchases will be rejected until it is configured.');
  environments.push(Environment.SANDBOX);
  if (AppleSubscription.allowsUnsignedTesting()) {
    console.warn('APPLE_ALLOW_UNSIGNED_TESTING is enabled; unsigned Xcode StoreKit transactions are accepted.');
    environments.push(Environment.XCODE, Environment.LOCAL_TESTING);
  }
  cachedVerifiers = environments.map(env =>
    new SignedDataVerifier([rootCert], true, env, bundleId, env === Environment.PRODUCTION ? appAppleId : undefined)
  );
  return cachedVerifiers;
}

async function verifyWithAnyEnvironment(verify) {
  let lastError;
  for (const verifier of createVerifiers()) {
    try { return await verify(verifier); } catch (err) { lastError = err; }
  }
  throw lastError || new Error('No Apple verifier is configured');
}

const verifyTransaction = jws => verifyWithAnyEnvironment(v => v.verifyAndDecodeTransaction(jws));
const verifyNotification = jws => verifyWithAnyEnvironment(v => v.verifyAndDecodeNotification(jws));

function refundState(transaction, notification) {
  const reversed = notification?.notificationType === 'REFUND_REVERSED';
  const revocationDate = reversed ? null : appleDate(transaction.revocationDate);
  if (!reversed && !revocationDate) return null;
  const refundEventAt = appleDate(notification?.signedDate) || appleDate(transaction.signedDate) || revocationDate;
  return refundEventAt ? { revocationDate, refundEventAt } : null;
}

async function updateRefund(filter, state) {
  const res = await AppleSubscription.updateOne({
    ...filter,
    $or: [
      { refundEventAt: { $type: 'date', $lt: state.refundEventAt } },
      { refundEventAt: null, $or: [{ revocationDate: null }, { revocationDate: { $lt: state.refundEventAt } }] }
    ]
  }, { $set: state });
  return res.matchedCount > 0;
}

async function persistVerifiedTransaction(tx, userId, account, notification) {
  if (!account || tx.appAccountToken?.toLowerCase() !== account.appAccountToken.toLowerCase()) {
    throw new Error('Transaction app account token mismatch');
  }
  if (!allowedProductIds().includes(tx.productId)) throw new Error('Unrecognized Apple subscription product');
  if (tx.bundleId !== (process.env.APPLE_BUNDLE_ID || 'ca.waterways.native')) throw new Error('Apple transaction bundle identifier mismatch');
  if (!tx.transactionId || !tx.originalTransactionId) throw new Error('Apple transaction is missing required identifiers');

  const { originalTransactionId, transactionId, productId, environment } = tx;
  const identity = { originalTransactionId, transactionId, userId };
  const purchaseDate = appleDate(tx.purchaseDate);
  const signedAt = appleDate(tx.signedDate);
  const state = refundState(tx, notification);
  const values = { ...identity, productId, appAccountToken: account.appAccountToken, purchaseDate, expiresAt: appleDate(tx.expiresDate), signedAt, environment };
  const initialRefund = state || { revocationDate: null, refundEventAt: null };

  for (let attempt = 0; attempt < 4; attempt++) {
    const existing = await AppleSubscription.findOne({ originalTransactionId }).lean();
    if (existing && existing.userId !== userId) throw new Error('Apple subscription is linked to another WaterWays account');
    try {
      if (!existing) {
        await AppleSubscription.create({ ...values, ...initialRefund });
        return;
      }
      const sameTx = existing.transactionId === transactionId;
      if (!sameTx && existing.purchaseDate && !(purchaseDate > existing.purchaseDate)) return;
      if (!sameTx || !existing.signedAt || signedAt > existing.signedAt) {
        const updated = await AppleSubscription.updateOne(
          { originalTransactionId, userId, transactionId: existing.transactionId, signedAt: existing.signedAt ?? null, purchaseDate: existing.purchaseDate ?? null },
          { $set: sameTx ? values : { ...values, ...initialRefund } },
          { runValidators: true }
        );
        if (!updated.matchedCount) continue;
      }
      if (sameTx && state) await updateRefund(identity, state);
      return;
    } catch (error) {
      if (error.code !== 11000) throw error;
      const owner = await AppleSubscription.findOne({ transactionId }).lean();
      if (owner && owner.userId !== userId) throw new Error('Apple transaction is linked to another WaterWays account');
      if (owner && owner.originalTransactionId !== originalTransactionId) throw error;
    }
  }
  throw Object.assign(new Error('Apple subscription changed during verification; retry'), { code: 'APPLE_SUBSCRIPTION_CONFLICT' });
}

async function revokeOwnedSubscription(tx, userId, notification) {
  const state = refundState(tx, notification);
  if (!state || !tx.originalTransactionId || !tx.transactionId) return false;
  const filter = { originalTransactionId: tx.originalTransactionId, transactionId: tx.transactionId, userId };
  return await updateRefund(filter, state) || Boolean(await AppleSubscription.exists(filter));
}

exports.handleServerNotification = async (req, res) => {
  try {
    const signedPayload = req.body?.signedPayload;
    if (typeof signedPayload !== 'string' || signedPayload.length > 100000) {
      return res.status(400).json({ error: 'Apple signedPayload is required' });
    }
    const notification = await verifyNotification(signedPayload);
    const signedTransaction = notification.data?.signedTransactionInfo;
    if (typeof signedTransaction !== 'string') return res.status(200).json({ received: true });

    const tx = await verifyTransaction(signedTransaction);
    const account = tx.appAccountToken
      ? await AppleSubscriptionAccount.findOne({ appAccountToken: tx.appAccountToken.toLowerCase() }).lean()
      : null;
    if (!account) {
      const owner = await AppleSubscription.findOne({ originalTransactionId: tx.originalTransactionId }).lean();
      if (owner) await revokeOwnedSubscription(tx, owner.userId, notification);
      return res.status(200).json({ received: true });
    }

    await persistVerifiedTransaction(tx, account.userId, account, notification);
    const signedRenewal = notification.data?.signedRenewalInfo;
    if (typeof signedRenewal === 'string') {
      const renewal = await verifyWithAnyEnvironment(v => v.verifyAndDecodeRenewalInfo(signedRenewal));
      if (renewal.originalTransactionId === tx.originalTransactionId && typeof renewal.autoRenewStatus === 'number') {
        await AppleSubscription.updateOne(
          { originalTransactionId: tx.originalTransactionId, userId: account.userId },
          { $set: { autoRenewEnabled: renewal.autoRenewStatus === 1 } }
        );
      }
    }
    return res.status(200).json({ received: true });
  } catch (error) {
    console.error('Apple server notification verification failed:', error);
    return res.status(error.code === 'APPLE_SUBSCRIPTION_CONFLICT' ? 503 : 400).json({ error: 'Apple notification could not be verified' });
  }
};

exports.getAccountToken = async (req, res) => {
  try {
    if (!req.userId) return res.status(401).json({ error: 'Authentication required' });
    const account = await getOrCreateAccount(req.userId);
    return res.json({ appAccountToken: account.appAccountToken });
  } catch (error) {
    console.error('Failed to create Apple account token:', error);
    return res.status(500).json({ error: 'Failed to prepare Apple subscription account' });
  }
};

exports.verifyTransaction = async (req, res) => {
  try {
    const userId = req.userId;
    const signedTransaction = req.body?.signedTransaction;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    if (typeof signedTransaction !== 'string' || signedTransaction.length > 30000) {
      return res.status(400).json({ error: 'A valid signed transaction is required' });
    }
    const tx = await verifyTransaction(signedTransaction);
    const account = await AppleSubscriptionAccount.findOne({ userId }).lean();
    if (!account || tx.appAccountToken?.toLowerCase() !== account.appAccountToken.toLowerCase()) {
      if (await revokeOwnedSubscription(tx, userId)) return res.json({ success: true, productId: tx.productId, revoked: true });
      console.warn(`Rejected Apple transaction ${tx.originalTransactionId} (${tx.environment}) for ${userId}: app account token ${tx.appAccountToken ? 'belongs to another account' : 'missing'}`);
      return res.status(403).json({ error: 'Transaction does not belong to this app account' });
    }
    try {
      await persistVerifiedTransaction(tx, userId, account);
    } catch (error) {
      if (/another WaterWays account/.test(error.message)) return res.status(409).json({ error: error.message });
      console.warn(`Could not store Apple transaction ${tx.transactionId} (${tx.environment}) for ${userId}: ${error.code === 11000 ? 'duplicate transaction ID' : error.message}`);
      return res.status(error.code === 'APPLE_SUBSCRIPTION_CONFLICT' ? 503 : 400).json({ error: 'Apple transaction could not be stored' });
    }
    return res.json({ success: true, productId: tx.productId });
  } catch (error) {
    console.error('Apple transaction verification failed:', error);
    return res.status(400).json({ error: 'Apple transaction could not be verified' });
  }
};

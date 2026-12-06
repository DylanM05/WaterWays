const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Environment, SignedDataVerifier } = require('@apple/app-store-server-library');
const AppleSubscription = require('../models/AppleSubscription');
const AppleSubscriptionAccount = require('../models/AppleSubscriptionAccount');

const DEFAULT_PRODUCT_IDS = [
  'ca.waterways.native.premium.monthly',
  'ca.waterways.native.premium.annual'
];
const MAX_SIGNED_PAYLOAD_LENGTH = 100000;
const MAX_SIGNED_TRANSACTION_LENGTH = 30000;
const MAX_CONFLICT_RETRIES = 4;

const appleDate = value => (Number.isFinite(value) && value > 0 ? new Date(value) : null);

function allowedProductIds() {
  return (process.env.APPLE_SUBSCRIPTION_PRODUCT_IDS || DEFAULT_PRODUCT_IDS.join(','))
    .split(',')
    .map(value => value.trim())
    .filter(Boolean);
}

async function getOrCreateAccount(userId) {
  const existing = await AppleSubscriptionAccount.findOne({ userId }).lean();
  if (existing) return existing;

  try {
    return await AppleSubscriptionAccount.create({
      userId,
      appAccountToken: crypto.randomUUID()
    });
  } catch (error) {
    if (error.code !== 11000) throw error;
    return AppleSubscriptionAccount.findOne({ userId }).lean();
  }
}

// Apple's public root certificate ships with the server; APPLE_ROOT_CA_PATH can override it.
const DEFAULT_ROOT_CA_PATH = path.join(__dirname, '..', 'certs', 'AppleRootCA-G3.cer');
let cachedVerifiers;

/**
 * Builds one verifier per environment Apple may sign for. Production is tried first when APPLE_APP_ID
 * is configured so live App Store purchases do not pay a failed Sandbox signature check first. The library
 * does not check signatures for Xcode and local-testing transactions, so those are only accepted when
 * explicitly enabled for local development; otherwise anyone could forge a transaction and grant themselves
 * premium.
 */
function createVerifiers() {
  if (cachedVerifiers) return cachedVerifiers;

  const rootPath = process.env.APPLE_ROOT_CA_PATH || DEFAULT_ROOT_CA_PATH;
  const rootCertificate = fs.readFileSync(path.isAbsolute(rootPath) ? rootPath : path.resolve(process.cwd(), rootPath));
  const bundleId = process.env.APPLE_BUNDLE_ID || 'ca.waterways.native';
  const appAppleId = process.env.APPLE_APP_ID ? Number(process.env.APPLE_APP_ID) : undefined;
  const allowUnsignedTesting = AppleSubscription.allowsUnsignedTesting();

  const environments = [];
  if (Number.isInteger(appAppleId)) {
    environments.push(Environment.PRODUCTION);
  } else {
    console.error('APPLE_APP_ID is not set; App Store (production) purchases will be rejected until it is configured.');
  }
  environments.push(Environment.SANDBOX);
  if (allowUnsignedTesting) {
    console.warn('APPLE_ALLOW_UNSIGNED_TESTING is enabled; unsigned Xcode StoreKit transactions are accepted.');
    environments.push(Environment.XCODE, Environment.LOCAL_TESTING);
  }

  cachedVerifiers = environments.map(environment => new SignedDataVerifier(
    [rootCertificate],
    true,
    environment,
    bundleId,
    environment === Environment.PRODUCTION ? appAppleId : undefined
  ));
  return cachedVerifiers;
}

async function verifyWithAnyEnvironment(verify) {
  let lastError;
  for (const verifier of createVerifiers()) {
    try {
      return await verify(verifier);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error('No Apple verifier is configured');
}

function verifyTransaction(signedTransaction) {
  return verifyWithAnyEnvironment(verifier => verifier.verifyAndDecodeTransaction(signedTransaction));
}

function verifyNotification(signedPayload) {
  return verifyWithAnyEnvironment(verifier => verifier.verifyAndDecodeNotification(signedPayload));
}

/**
 * Extracts a refund or refund-reversal update and its independent ordering timestamp (`refundEventAt`).
 * Ordinary purchase verifications without a revocation return null so they never clear or overwrite refund state.
 */
function refundState(transaction, notification) {
  const reversed = notification?.notificationType === 'REFUND_REVERSED';
  const revocationDate = reversed ? null : appleDate(transaction.revocationDate);
  if (!reversed && !revocationDate) return null;
  const refundEventAt = appleDate(notification?.signedDate) || appleDate(transaction.signedDate) || revocationDate;
  return refundEventAt ? { revocationDate, refundEventAt } : null;
}

/**
 * Applies a refund or refund-reversal only when its timestamp is strictly newer than the stored refund event,
 * or — for legacy rows without `refundEventAt` — newer than any stored `revocationDate`.
 */
async function updateRefund(filter, state) {
  const result = await AppleSubscription.updateOne(
    {
      ...filter,
      $or: [
        { refundEventAt: { $type: 'date', $lt: state.refundEventAt } },
        { refundEventAt: null, $or: [{ revocationDate: null }, { revocationDate: { $lt: state.refundEventAt } }] }
      ]
    },
    { $set: state }
  );
  return result.matchedCount > 0;
}

async function persistVerifiedTransaction(transaction, userId, account, notification) {
  if (!account || transaction.appAccountToken?.toLowerCase() !== account.appAccountToken.toLowerCase()) {
    throw new Error('Transaction app account token mismatch');
  }
  if (!allowedProductIds().includes(transaction.productId)) {
    throw new Error('Unrecognized Apple subscription product');
  }
  if (transaction.bundleId !== (process.env.APPLE_BUNDLE_ID || 'ca.waterways.native')) {
    throw new Error('Apple transaction bundle identifier mismatch');
  }
  if (!transaction.transactionId || !transaction.originalTransactionId) {
    throw new Error('Apple transaction is missing required identifiers');
  }

  const { originalTransactionId, transactionId, productId, environment } = transaction;
  const identity = { originalTransactionId, transactionId, userId };
  const purchaseDate = appleDate(transaction.purchaseDate);
  const signedDate = appleDate(transaction.signedDate);
  const expiresAt = appleDate(transaction.expiresDate);
  const state = refundState(transaction, notification);
  const fields = {
    ...identity,
    productId,
    appAccountToken: account.appAccountToken,
    purchaseDate,
    signedDate,
    expiresAt,
    environment
  };
  const initialRefund = state || { revocationDate: null, refundEventAt: null };

  for (let attempt = 0; attempt < MAX_CONFLICT_RETRIES; attempt++) {
    const existing = await AppleSubscription.findOne({ originalTransactionId }).lean();
    if (existing && existing.userId !== userId) {
      throw new Error('Apple subscription is linked to another WaterWays account');
    }

    const sameTransaction = existing?.transactionId === transactionId;
    if (!sameTransaction) {
      const existingTransaction = await AppleSubscription.findOne({ transactionId }).lean();
      if (existingTransaction && existingTransaction.userId !== userId) {
        throw new Error('Apple transaction is linked to another WaterWays account');
      }
    }

    try {
      // First purchase: insert directly and retry if a concurrent verification or notification inserted first.
      if (!existing) {
        await AppleSubscription.create({ ...fields, ...initialRefund });
        return;
      }

      // Apple keeps one original transaction ID per subscriber, across renewals, plan changes and resubscribing
      // after a refund, so the newest purchase decides access, not the latest expiry; older transactions arriving
      // late are ignored.
      if (!sameTransaction && existing.purchaseDate && !(purchaseDate > existing.purchaseDate)) {
        return;
      }

      // Optimistically pin the read row so concurrent updates retry cleanly. Same-transaction updates never
      // touch revocationDate/refundEventAt here so ordinary verifications can never clear a recorded refund.
      if (!sameTransaction || !existing.signedDate || signedDate > existing.signedDate) {
        const result = await AppleSubscription.updateOne(
          {
            originalTransactionId,
            userId,
            transactionId: existing.transactionId,
            signedDate: existing.signedDate ?? null,
            purchaseDate: existing.purchaseDate ?? null
          },
          { $set: sameTransaction ? fields : { ...fields, ...initialRefund } },
          { runValidators: true }
        );
        if (!result.matchedCount) continue;
      }

      if (sameTransaction && state) {
        await updateRefund(identity, state);
      }
      return;
    } catch (error) {
      if (error.code !== 11000) throw error;
      const owner = await AppleSubscription.findOne({ transactionId }).lean();
      if (owner && owner.userId !== userId) {
        throw new Error('Apple transaction is linked to another WaterWays account');
      }
      if (owner && owner.originalTransactionId !== originalTransactionId) {
        throw error;
      }
    }
  }

  throw Object.assign(
    new Error('Apple subscription changed during verification; retry'),
    { code: 'APPLE_SUBSCRIPTION_CONFLICT' }
  );
}

/**
 * Applies a refund or refund-reversal to a subscription this user already owns. Accepted even when the
 * transaction's app account token is missing (StoreKit testing omits it on refunds).
 */
async function revokeOwnedSubscription(transaction, userId, notification) {
  const state = refundState(transaction, notification);
  if (!state || !transaction.originalTransactionId || !transaction.transactionId) return false;
  // Match the exact transaction so a late refund of an older purchase can't revoke a newer one.
  const filter = { originalTransactionId: transaction.originalTransactionId, transactionId: transaction.transactionId, userId };
  return await updateRefund(filter, state) || Boolean(await AppleSubscription.exists(filter));
}

exports.handleServerNotification = async (req, res) => {
  try {
    const signedPayload = req.body?.signedPayload;
    if (typeof signedPayload !== 'string' || !signedPayload || signedPayload.length > MAX_SIGNED_PAYLOAD_LENGTH) {
      return res.status(400).json({ error: 'Apple signedPayload is required' });
    }

    const notification = await verifyNotification(signedPayload);
    const signedTransaction = notification.data?.signedTransactionInfo;
    if (typeof signedTransaction !== 'string' || !signedTransaction) {
      return res.status(200).json({ received: true });
    }

    const transaction = await verifyTransaction(signedTransaction);
    const account = transaction.appAccountToken
      ? await AppleSubscriptionAccount.findOne({ appAccountToken: transaction.appAccountToken.toLowerCase() }).lean()
      : null;
    if (!account) {
      const owner = await AppleSubscription.findOne({ originalTransactionId: transaction.originalTransactionId }).lean();
      if (owner) await revokeOwnedSubscription(transaction, owner.userId, notification);
      return res.status(200).json({ received: true });
    }

    await persistVerifiedTransaction(transaction, account.userId, account, notification);

    // Tracks whether the subscriber turned off auto-renew, so the app can show "access through" instead of "renews".
    const signedRenewalInfo = notification.data?.signedRenewalInfo;
    if (typeof signedRenewalInfo === 'string' && signedRenewalInfo) {
      const renewalInfo = await verifyWithAnyEnvironment(verifier => verifier.verifyAndDecodeRenewalInfo(signedRenewalInfo));
      if (renewalInfo.originalTransactionId === transaction.originalTransactionId && typeof renewalInfo.autoRenewStatus === 'number') {
        await AppleSubscription.updateOne(
          { originalTransactionId: transaction.originalTransactionId, userId: account.userId },
          { $set: { autoRenewEnabled: renewalInfo.autoRenewStatus === 1 } }
        );
      }
    }
    return res.status(200).json({ received: true });
  } catch (error) {
    console.error('Apple server notification verification failed:', error);
    return res.status(error.code === 'APPLE_SUBSCRIPTION_CONFLICT' ? 503 : 400).json({
      error: 'Apple notification could not be verified'
    });
  }
};

exports.getAccountToken = async (req, res) => {
  try {
    const userId = req.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const account = await getOrCreateAccount(userId);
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
    if (typeof signedTransaction !== 'string' || !signedTransaction || signedTransaction.length > MAX_SIGNED_TRANSACTION_LENGTH) {
      return res.status(400).json({ error: 'A valid signed transaction is required' });
    }

    const transaction = await verifyTransaction(signedTransaction);
    const account = await AppleSubscriptionAccount.findOne({ userId }).lean();
    if (!account || transaction.appAccountToken?.toLowerCase() !== account.appAccountToken.toLowerCase()) {
      if (await revokeOwnedSubscription(transaction, userId)) {
        return res.json({ success: true, productId: transaction.productId, revoked: true });
      }
      console.warn(
        `Rejected Apple transaction ${transaction.originalTransactionId} (${transaction.environment}) for ${userId}: ` +
        `app account token ${transaction.appAccountToken ? 'belongs to another account' : 'missing'}`
      );
      return res.status(403).json({ error: 'Transaction does not belong to this app account' });
    }
    try {
      await persistVerifiedTransaction(transaction, userId, account);
    } catch (error) {
      if (/another WaterWays account/.test(error.message)) {
        return res.status(409).json({ error: error.message });
      }
      const detail = error.code === 11000
        ? 'transaction ID is already stored for a different subscription (Xcode reuses IDs after test transactions are deleted)'
        : error.message;
      console.warn(`Could not store Apple transaction ${transaction.transactionId} (${transaction.environment}) for ${userId}: ${detail}`);
      return res.status(error.code === 'APPLE_SUBSCRIPTION_CONFLICT' ? 503 : 400).json({
        error: 'Apple transaction could not be stored'
      });
    }

    return res.json({ success: true, productId: transaction.productId });
  } catch (error) {
    console.error('Apple transaction verification failed:', error);
    return res.status(400).json({ error: 'Apple transaction could not be verified' });
  }
};

const mongoose = require('mongoose');

const UNSIGNED_TEST_ENVIRONMENTS = ['Xcode', 'LocalTesting'];
const appleSubscriptionSchema = new mongoose.Schema({
  userId: { type: String, required: true, index: true },
  originalTransactionId: { type: String, required: true, unique: true },
  transactionId: { type: String, required: true, unique: true },
  productId: { type: String, required: true },
  purchaseDate: { type: Date, default: null },
  appAccountToken: { type: String, required: true },
  expiresAt: { type: Date, default: null },
  revocationDate: { type: Date, default: null },
  signedAt: { type: Date, default: null },
  refundEventAt: { type: Date, default: null },
  autoRenewEnabled: { type: Boolean, default: null },
  environment: { type: String, required: true }
}, { timestamps: true });

appleSubscriptionSchema.index({ userId: 1, expiresAt: -1 });
appleSubscriptionSchema.statics.allowsUnsignedTesting = () =>
  process.env.APPLE_ALLOW_UNSIGNED_TESTING === 'true' && process.env.NODE_ENV !== 'production';
appleSubscriptionSchema.statics.activeFilter = function (userId) {
  const filter = { userId, expiresAt: { $gt: new Date() }, revocationDate: null };
  if (!this.allowsUnsignedTesting()) filter.environment = { $nin: UNSIGNED_TEST_ENVIRONMENTS };
  return filter;
};

module.exports = mongoose.model('AppleSubscription', appleSubscriptionSchema);

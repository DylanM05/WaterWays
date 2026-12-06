const LifetimePremium = require('../models/LifetimePremium');
const AppleSubscription = require('../models/AppleSubscription');
const CustomerMap = require('../models/CustomerMap');

const hasActiveStripeMembership = customerMap => Boolean(
  customerMap && customerMap.subscriptionStatus === 'active'
  && (!customerMap.currentPeriodEnd || customerMap.currentPeriodEnd > new Date())
);

async function hasPremiumAccess(userId) {
  const [lifetime, apple, customerMap] = await Promise.all([
    LifetimePremium.exists({ userId }),
    AppleSubscription.exists(AppleSubscription.activeFilter(userId)),
    CustomerMap.findOne({ userId }).select('subscriptionStatus currentPeriodEnd').lean()
  ]);
  return Boolean(lifetime || apple || hasActiveStripeMembership(customerMap));
}

const requirePremium = async (req, res, next) => {
  try {
    if (await hasPremiumAccess(req.userId)) return next();
    return res.status(403).json({ error: 'Premium membership required', code: 'premium_required' });
  } catch (error) {
    console.error('Error checking premium access:', error);
    return res.status(500).json({ error: 'Failed to check membership' });
  }
};

module.exports = { hasActiveStripeMembership, hasPremiumAccess, requirePremium };

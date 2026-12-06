const { verifyWebhook } = require('@clerk/express/webhooks');
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const CustomerMap = require('../models/CustomerMap');
const InviteLink = require('../models/InviteLink');

const USER_MODELS = [
  CustomerMap,
  require('../models/Favorite'),
  require('../models/UserSettings'),
  require('../models/UserVisits'),
  require('../models/LifetimePremium'),
  require('../models/Admin'),
  require('../models/AppleSubscription'),
  require('../models/AppleSubscriptionAccount')
];
const BILLABLE_STATUSES = new Set(['active', 'trialing', 'past_due', 'unpaid', 'incomplete']);

async function deleteUserData(userId) {
  const customerMap = await CustomerMap.findOne({ userId }).lean();
  if (customerMap?.subscriptionId && BILLABLE_STATUSES.has(customerMap.subscriptionStatus)) {
    try {
      await stripe.subscriptions.cancel(customerMap.subscriptionId);
    } catch (error) {
      if (error.code !== 'resource_missing') throw error;
    }
  }
  await Promise.all([
    ...USER_MODELS.map(Model => Model.deleteMany({ userId })),
    InviteLink.deleteMany({ createdBy: userId }),
    InviteLink.updateMany({ redeemedBy: userId }, { $set: { redeemedBy: null } })
  ]);
}

exports.handleClerkWebhook = async (req, res) => {
  if (!process.env.CLERK_WEBHOOK_SIGNING_SECRET) {
    console.error('CLERK_WEBHOOK_SIGNING_SECRET is not set');
    return res.status(500).json({ error: 'Webhook not configured' });
  }
  let event;
  try {
    event = await verifyWebhook(req);
  } catch {
    return res.status(400).json({ error: 'Webhook validation failed' });
  }
  if (event.type !== 'user.deleted') return res.json({ received: true });
  const userId = event.data?.id;
  if (typeof userId !== 'string' || !userId) return res.status(400).json({ error: 'Deleted user ID missing' });

  try {
    await deleteUserData(userId);
    console.log(`Deleted stored data for Clerk user ${userId}`);
    return res.json({ received: true });
  } catch (error) {
    console.error(`Failed to delete data for Clerk user ${userId}:`, error);
    return res.status(500).json({ error: 'Failed to delete user data' });
  }
};

exports.deleteUserData = deleteUserData;

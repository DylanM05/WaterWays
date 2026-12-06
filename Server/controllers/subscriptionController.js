const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const cron = require('node-cron');
const { clerkClient } = require('@clerk/express');
const CustomerMap = require('../models/CustomerMap');
const LifetimePremium = require('../models/LifetimePremium');
const AppleSubscription = require('../models/AppleSubscription');
const { hasActiveStripeMembership } = require('../middleware/premiumMiddleware');

const TRACKED_EVENTS = new Set([
  'checkout.session.completed', 'customer.subscription.created', 'customer.subscription.updated',
  'customer.subscription.deleted', 'customer.subscription.paused', 'customer.subscription.resumed',
  'customer.subscription.pending_update_applied', 'customer.subscription.trial_will_end',
  'invoice.paid', 'invoice.payment_failed', 'invoice.payment_action_required',
  'payment_intent.succeeded', 'payment_intent.payment_failed', 'payment_intent.canceled'
]);
const BILLING_PORTAL_URL = 'https://billing.stripe.com/p/login/8x26oH3Mi5FzcLz5ML2kw00';

async function primaryEmail(userId) {
  try {
    return (await clerkClient.users.getUser(userId)).primaryEmailAddress?.emailAddress || null;
  } catch (error) {
    console.error("Could not look up the user's email in Clerk:", error.message);
    return null;
  }
}

function subscriptionPeriodEnd(sub) {
  const itemEnd = sub?.items?.data?.[0]?.current_period_end;
  const seconds = Number.isFinite(itemEnd) && itemEnd ? itemEnd : sub?.current_period_end;
  return Number.isFinite(seconds) && seconds ? new Date(seconds * 1000) : null;
}

const checkoutSession = priceSetting => async (req, res) => {
  try {
    const userId = req.userId;
    let customerMap = await CustomerMap.findOne({ userId });
    let stripeCustomerId = customerMap?.stripeCustomerId;
    if (!stripeCustomerId) {
      const email = await primaryEmail(userId);
      const customer = await stripe.customers.create({ ...(email && { email }), metadata: { userId } });
      stripeCustomerId = customer.id;
      try {
        await CustomerMap.findOneAndUpdate({ userId }, { $set: { userId, stripeCustomerId } }, { upsert: true });
      } catch (err) {
        if (err.code !== 11000) throw err;
        stripeCustomerId = (await CustomerMap.findOne({ userId }).lean())?.stripeCustomerId || stripeCustomerId;
      }
    }
    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      mode: 'subscription',
      customer: stripeCustomerId,
      line_items: [{ price: process.env[priceSetting], quantity: 1 }],
      allow_promotion_codes: true,
      success_url: `${process.env.FRONTEND_URL}/settings?subscription=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${process.env.FRONTEND_URL}/pricing`,
      client_reference_id: userId,
      metadata: { userId }
    });
    return res.json({ url: session.url });
  } catch (error) {
    console.error('Error creating checkout session:', error);
    return res.status(500).json({ error: 'Failed to create checkout session' });
  }
};

exports.createMonthlyCheckoutSession = checkoutSession('STRIPE_PRICE_ID');
exports.createAnnualCheckoutSession = checkoutSession('STRIPE_ANUAL_PRICE_ID');

exports.checkSubscriptionStatus = async (req, res) => {
  try {
    const { userId } = req;
    const [lifetime, apple, customerMap] = await Promise.all([
      LifetimePremium.exists({ userId }),
      AppleSubscription.findOne(AppleSubscription.activeFilter(userId)).sort({ expiresAt: -1 }).lean(),
      CustomerMap.findOne({ userId }).lean()
    ]);
    if (lifetime) return res.json({ subscribed: true, plan: 'lifetime', source: 'lifetime' });
    if (apple) {
      const id = apple.productId.toLowerCase();
      return res.json({
        subscribed: true,
        plan: id.includes('annual') || id.includes('year') ? 'apple-annual' : 'apple-monthly',
        source: 'apple',
        expiresAt: apple.expiresAt.toISOString(),
        cancelAtPeriodEnd: apple.autoRenewEnabled === false
      });
    }
    if (!customerMap?.stripeCustomerId) return res.json({ subscribed: false, plan: 'free', source: 'none' });

    let membership = customerMap;
    try {
      membership = (await exports.syncStripeDataToDB(customerMap.stripeCustomerId)) || customerMap;
    } catch (error) {
      console.error('Stripe sync failed; answering from the stored membership:', error.message);
    }
    if (hasActiveStripeMembership(membership)) {
      return res.json({
        subscribed: true,
        plan: membership.plan || 'paid',
        source: 'stripe',
        expiresAt: membership.currentPeriodEnd ? new Date(membership.currentPeriodEnd).toISOString() : null,
        cancelAtPeriodEnd: Boolean(membership.cancelAtPeriodEnd)
      });
    }
    return res.json({ subscribed: false, plan: 'free', source: 'none' });
  } catch (error) {
    console.error('Error checking subscription:', error);
    return res.status(500).json({ error: 'Failed to check subscription status' });
  }
};

exports.handleStripeWebhook = async (req, res) => {
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET);
  } catch {
    return res.status(400).json({ error: 'Webhook validation failed' });
  }
  if (!await exports.processWebhookEvent(event)) return res.status(500).json({ error: 'Webhook processing failed' });
  return res.json({ received: true });
};

exports.processWebhookEvent = async event => {
  if (!TRACKED_EVENTS.has(event.type)) return true;
  try {
    const obj = event.data?.object || {};
    const customerId = obj.customer;
    if (customerId == null && event.type.startsWith('payment_intent.')) return true;
    if (!customerId || typeof customerId !== 'string') {
      console.error(`Missing or invalid customer ID in webhook event type: ${event.type}`);
      return false;
    }
    if (event.type === 'checkout.session.completed') {
      const userId = obj.client_reference_id || obj.metadata?.userId;
      if (typeof userId === 'string' && userId) {
        await CustomerMap.findOneAndUpdate({ userId }, { $set: { userId, stripeCustomerId: customerId } }, { upsert: true });
      }
    }
    await exports.syncStripeDataToDB(customerId);
    return true;
  } catch (err) {
    console.error('Stripe webhook processing failed', { type: event.type, code: err.code });
    return false;
  }
};

exports.syncStripeDataToDB = async customerId => {
  if (!await CustomerMap.exists({ stripeCustomerId: customerId })) return null;
  const { data: [sub] } = await stripe.subscriptions.list({ customer: customerId, limit: 1, status: 'all' });
  return CustomerMap.findOneAndUpdate(
    { stripeCustomerId: customerId },
    {
      $set: {
        subscriptionStatus: sub?.status ?? 'none',
        subscriptionId: sub?.id ?? null,
        currentPeriodEnd: subscriptionPeriodEnd(sub),
        plan: sub ? sub.items?.data?.[0]?.price?.nickname || 'standard' : 'free',
        cancelAtPeriodEnd: Boolean(sub?.cancel_at_period_end)
      }
    },
    { new: true }
  ).lean();
};

exports.handleSubscriptionSuccess = async (req, res) => {
  try {
    const customerMap = await CustomerMap.findOne({ userId: req.userId }).lean();
    if (!customerMap?.stripeCustomerId) {
      return res.status(404).json({ error: 'Customer mapping not found', details: 'Could not find a Stripe customer record for this user' });
    }
    const updated = await exports.syncStripeDataToDB(customerMap.stripeCustomerId);
    let periodEnd = updated?.currentPeriodEnd;
    if (updated?.subscriptionStatus !== 'active') {
      const active = await stripe.subscriptions.list({ customer: customerMap.stripeCustomerId, status: 'active', limit: 1 });
      periodEnd = subscriptionPeriodEnd(active.data[0]);
    }
    return res.json({
      success: true,
      subscription: {
        status: updated?.subscriptionStatus || 'unknown',
        plan: updated?.plan || 'free',
        currentPeriodEnd: Number.isFinite(periodEnd?.getTime()) ? periodEnd.toISOString() : null,
        cancelAtPeriodEnd: Boolean(updated?.cancelAtPeriodEnd)
      }
    });
  } catch (error) {
    console.error('Error syncing subscription data:', { code: error.code });
    return res.status(500).json({ error: 'Failed to sync subscription data' });
  }
};

exports.cancelSubscription = async (req, res) => {
  try {
    if (!req.userId) return res.status(400).json({ success: false, error: 'User ID is required' });
    const customerMap = await CustomerMap.findOne({ userId: req.userId }).lean();
    if (!customerMap?.stripeCustomerId) return res.status(404).json({ success: false, error: 'No active subscription found' });

    const { data: [sub] } = await stripe.subscriptions.list({ customer: customerMap.stripeCustomerId, status: 'active', limit: 1 });
    if (!sub) return res.status(404).json({ success: false, error: 'No active subscription found' });

    const rawReason = req.body?.reason;
    const reason = typeof rawReason === 'string' && rawReason.trim() ? rawReason.trim().slice(0, 500) : 'Not provided';
    const updated = await stripe.subscriptions.update(sub.id, { cancel_at_period_end: true, metadata: { cancellation_reason: reason } });
    await exports.syncStripeDataToDB(customerMap.stripeCustomerId);
    const periodEnd = subscriptionPeriodEnd(updated) || subscriptionPeriodEnd(sub);
    return res.json({
      success: true,
      message: 'Subscription cancelled successfully',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: periodEnd ? periodEnd.toISOString() : null
    });
  } catch (error) {
    console.error('Error cancelling subscription:', { code: error.code });
    return res.status(500).json({ success: false, error: 'Failed to cancel subscription' });
  }
};

exports.reactivateSubscription = async (req, res) => {
  try {
    if (!req.userId) return res.status(400).json({ success: false, error: 'User ID is required' });
    const customerMap = await CustomerMap.findOne({ userId: req.userId }).lean();
    if (!customerMap?.stripeCustomerId || !customerMap.subscriptionId) {
      return res.status(404).json({ success: false, error: 'No subscription found to reactivate' });
    }
    await stripe.subscriptions.update(customerMap.subscriptionId, { cancel_at_period_end: false });
    await exports.syncStripeDataToDB(customerMap.stripeCustomerId);
    return res.json({ success: true, message: 'Subscription reactivated successfully' });
  } catch (error) {
    console.error('Error reactivating subscription:', { code: error.code });
    return res.status(500).json({ success: false, error: 'Failed to reactivate subscription' });
  }
};

exports.createBillingPortalSession = async (req, res) => {
  if (!req.userId) return res.status(400).json({ success: false, error: 'User ID is required' });
  return res.json({ success: true, url: BILLING_PORTAL_URL });
};

exports.syncAllSubscriptions = async () => {
  const customerMaps = await CustomerMap.find({ stripeCustomerId: { $ne: null } }).select('stripeCustomerId').lean();
  let success = 0, errors = 0;
  for (const { stripeCustomerId } of customerMaps) {
    try { await exports.syncStripeDataToDB(stripeCustomerId); success++; }
    catch (error) { console.error(`Error syncing customer ${stripeCustomerId}:`, error); errors++; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  console.log(`Completed manual sync. Success: ${success}, Errors: ${errors}`);
  return { success, errors };
};

exports.startSubscriptionSync = () => {
  cron.schedule('0 */6 * * *', () => exports.syncAllSubscriptions().catch(err => console.error('Error running scheduled subscription sync:', err)));
  exports.syncAllSubscriptions().catch(err => console.error('Error running initial subscription sync:', err));
};

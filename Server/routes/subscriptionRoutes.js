const router = require('express').Router();
const sub = require('../controllers/subscriptionController');
const apple = require('../controllers/appleSubscriptionController');
const { requireAuth } = require('../middleware/authMiddleware');
const { strictLimiter, defaultLimiter, webhookLimiter } = require('../utilities/ratelimiter');

router.post('/cmcs', strictLimiter, requireAuth, sub.createMonthlyCheckoutSession);
router.post('/cacs', strictLimiter, requireAuth, sub.createAnnualCheckoutSession);
router.get('/status', requireAuth, sub.checkSubscriptionStatus);
router.get('/apple/account-token', strictLimiter, requireAuth, apple.getAccountToken);
router.post('/apple/verify-transaction', defaultLimiter, requireAuth, apple.verifyTransaction);
router.post('/apple/notifications', webhookLimiter, apple.handleServerNotification);
router.get('/success', defaultLimiter, requireAuth, sub.handleSubscriptionSuccess);
router.post('/cancel', strictLimiter, requireAuth, sub.cancelSubscription);
router.post('/reactivate', strictLimiter, requireAuth, sub.reactivateSubscription);
router.get('/billing-portal', strictLimiter, requireAuth, sub.createBillingPortalSession);

module.exports = router;

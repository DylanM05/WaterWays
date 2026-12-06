const router = require('express').Router();
const logging = require('../controllers/loggingController');
const { requireApiKey } = require('../utilities/requireApi');
const { defaultLimiter, strictLimiter } = require('../utilities/ratelimiter');

router.post('/u', defaultLimiter, logging.logUserVisit);
router.get('/daily', strictLimiter, requireApiKey, logging.getUniqueVisitorsToday);
router.get('/weekly', strictLimiter, requireApiKey, logging.getUniqueVisitorsWeekly);
router.get('/all', strictLimiter, requireApiKey, logging.getUniqueVisitorsAllTime);
router.get('/stats', strictLimiter, requireApiKey, logging.getAllVisitorStats);

module.exports = router;

const rateLimit = require('express-rate-limit');

const makeLimiter = (max, message, windowMs = 15 * 60 * 1000) => rateLimit({
  windowMs, max, standardHeaders: true, legacyHeaders: false, message
});

module.exports = {
  defaultLimiter: makeLimiter(500, 'Too many requests from this IP, please try again after 15 minutes'),
  strictLimiter: makeLimiter(30, 'Too many requests for this sensitive endpoint, please try again after 15 minutes'),
  lenientLimiter: makeLimiter(1500, 'Too many requests from this IP, please try again after 15 minutes'),
  webhookLimiter: makeLimiter(300, 'Too many webhook requests', 60 * 1000)
};

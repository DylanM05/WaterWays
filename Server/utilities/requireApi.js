const crypto = require('crypto');
require('dotenv').config();

const sha256 = value => crypto.createHash('sha256').update(value).digest();

const requireApiKey = (req, res, next) => {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey || typeof apiKey !== 'string') return res.status(401).json({ error: 'API Key is missing' });
  const expected = process.env.LOGGING_API_KEY;
  if (!expected) {
    console.error('LOGGING_API_KEY is not set in the environment variables.');
    return res.status(500).json({ error: 'Server configuration error' });
  }
  if (!crypto.timingSafeEqual(sha256(apiKey), sha256(expected))) return res.status(403).json({ error: 'Invalid API Key' });
  next();
};

module.exports = { requireApiKey };

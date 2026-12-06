require('dotenv').config();
const { Sentry, enabled: monitoringEnabled } = require('./utilities/monitoring');
const express = require('express');
const cors = require('cors');
const compression = require('compression');
const { connectWithRetry, databaseState } = require('./utilities/database');
const { lenientLimiter, webhookLimiter } = require('./utilities/ratelimiter');
const { handleStripeWebhook } = require('./controllers/subscriptionController');
const { handleClerkWebhook } = require('./controllers/clerkWebhookController');

const mongoUri = process.env.MONGO_URI || process.env.MONGODB_URI;
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

const webhookBody = limit => express.raw({ type: 'application/json', limit, inflate: false });
app.post('/subscription/webhook', webhookLimiter, webhookBody('256kb'), handleStripeWebhook);
app.post('/clerk/webhook', webhookLimiter, webhookBody('100kb'), handleClerkWebhook);

if (!mongoUri) {
  console.error('MONGO_URI is not set, so the server has no database. Add it to Server/.env (in CI: the MONGO_URI secret).');
} else {
  connectWithRetry(mongoUri, {
    onConnected: () => {
      if (process.env.ENABLE_SCHEDULER !== 'false') {
        require('./utilities/scheduler').startScheduler().catch(err => console.error('Unable to start hydrometric scheduler:', err));
        require('./controllers/subscriptionController').startSubscriptionSync();
      }
    }
  });
}

const allowedOrigins = new Set([
  'https://water-ways.ca', 'https://waterways.dylansserver.top', 'https://backend.water-ways.ca',
  'https://beta.water-ways.ca', 'http://localhost:3000', 'http://localhost:5173',
  'http://localhost', 'https://localhost', 'capacitor://localhost', 'ionic://localhost',
  ...(process.env.EXTRA_CORS_ORIGINS || '').split(',').map(o => o.trim()).filter(Boolean)
]);

app.use(compression());
app.use(cors({
  origin: (origin, cb) => cb(null, !origin || allowedOrigins.has(origin)),
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

app.use(lenientLimiter);
app.use(express.json({ limit: '100kb', inflate: false }));
app.use('/details', require('./routes/DetailsRoute'));
app.use('/search', require('./routes/SearchRoute'));
app.use('/s', require('./routes/settingsRoutes'));
app.use('/l', require('./routes/LoggingRoute'));
app.use('/u/favorites', require('./routes/favoritesRoutes'));
app.use('/sub', require('./routes/subscriptionRoutes'));
app.use('/inv', require('./routes/inviteRoutes'));
app.use('/admin', require('./routes/adminRoutes'));

app.get('/health', (req, res) => res.status(200).json({ status: 'ok', database: mongoUri ? databaseState() : 'not configured' }));

if (monitoringEnabled) Sentry.setupExpressErrorHandler(app);
app.use((err, req, res, next) => {
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'Request payload too large' });
  if (err?.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400)) {
    return res.status(400).json({ error: 'Invalid JSON payload' });
  }
  console.error('Unhandled request error:', err?.message || err);
  return res.status(500).json({ error: 'Internal server error' });
});

const port = 42069;
const server = app.listen(port, '0.0.0.0', () => console.log(`Server is running on http://0.0.0.0:${port}`));
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
server.requestTimeout = 30000;

const Sentry = require('@sentry/node');

const enabled = Boolean(process.env.SENTRY_DSN);
if (enabled) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'development',
    integrations: [Sentry.captureConsoleIntegration({ levels: ['error'] })],
    tracesSampleRate: 0,
    sendDefaultPii: false
  });
}

const reportError = message => { if (enabled) Sentry.captureMessage(String(message), 'error'); };
module.exports = { Sentry, enabled, reportError };

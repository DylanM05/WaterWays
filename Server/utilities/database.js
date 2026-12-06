const path = require('path');
const mongoose = require('mongoose');
const { logMongoTarget } = require('./mongoTarget');

/**
 * Connects to MongoDB, retrying until it succeeds. Mongoose doesn't retry a failed first connection, so
 * one failed attempt at startup (say, the database restarting) would leave every request timing out until
 * the server was restarted. Once connected, the driver reconnects by itself after later drops.
 */
async function connectWithRetry(uri, {
  onConnected = () => {},
  connect = target => mongoose.connect(target),
  delayFor = attempt => Math.min(30, 5 * attempt) * 1000,
  wait = ms => new Promise(resolve => setTimeout(resolve, ms))
} = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      await connect(uri);
      console.log(attempt === 1 ? 'Connected to MongoDB' : `Connected to MongoDB after ${attempt} attempts`);
      await onConnected();
      return attempt;
    } catch (error) {
      const delay = delayFor(attempt);
      console.error(`MongoDB connection attempt ${attempt} failed; retrying in ${delay / 1000}s: ${error.message}`);
      await wait(delay);
    }
  }
}

const STATES = ['disconnected', 'connected', 'connecting', 'disconnecting'];
const databaseState = () => STATES[mongoose.connection.readyState] || 'unknown';

/** Runs `task` over `items` with at most `concurrency` executions in flight at once. */
async function runPool(items, concurrency, task) {
  let index = 0;
  const worker = async () => {
    while (index < items.length) await task(items[index++]);
  };
  const workers = Math.min(Math.max(1, Number(concurrency) || 1), items.length);
  await Promise.all(Array.from({ length: workers }, worker));
}

/** Unique non-empty station IDs from StationCoordinates matching an optional filter. */
async function allStationIds(StationCoordinates, filter = {}) {
  const docs = await StationCoordinates.find({ station_id: { $exists: true, $ne: '' }, ...filter })
    .select('station_id')
    .lean();
  return [...new Set(docs.map(station => station.station_id))];
}

/**
 * Runs a CLI script against MongoDB: loads Server/.env, validates CLI arguments via `prepare` before
 * connecting, prints the sanitized target host/database when `logTarget` is set, connects, runs
 * `main(db, context)`, and always disconnects cleanly.
 */
function runScript(main, { errorPrefix = '', logTarget = false, apply = true, prepare } = {}) {
  require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
  return Promise.resolve().then(async () => {
    const context = prepare ? prepare() : undefined;
    const mongoUri = process.env.MONGO_URI || process.env.MONGODB_URI;
    if (!mongoUri) throw new Error('Set MONGO_URI or MONGODB_URI before running this script.');
    if (logTarget) {
      const resolvedApply = typeof apply === 'function' ? apply(context) : apply;
      logMongoTarget(mongoUri, { apply: resolvedApply });
    }
    await mongoose.connect(mongoUri);
    await main(mongoose.connection.db, context);
  }).catch(error => {
    console.error(errorPrefix ? `${errorPrefix}: ${error.message}` : error.message);
    process.exitCode = 1;
  }).finally(() => (mongoose.connection.readyState !== 0 ? mongoose.disconnect() : undefined));
}

module.exports = { allStationIds, connectWithRetry, databaseState, runPool, runScript };

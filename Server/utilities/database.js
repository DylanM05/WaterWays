const path = require('path');
const mongoose = require('mongoose');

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

async function runPool(items, concurrency, task) {
  let index = 0;
  const worker = async () => {
    while (index < items.length) await task(items[index++]);
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
}

function runScript(main, errorPrefix = '') {
  require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
  Promise.resolve().then(async () => {
    const mongoUri = process.env.MONGO_URI || process.env.MONGODB_URI;
    if (!mongoUri) throw new Error('Set MONGO_URI or MONGODB_URI before running this script.');
    await mongoose.connect(mongoUri);
    await main(mongoose.connection.db);
  }).catch(error => {
    console.error(errorPrefix ? `${errorPrefix}: ${error.message}` : error.message);
    process.exitCode = 1;
  }).finally(() => (mongoose.connection.readyState ? mongoose.disconnect() : undefined));
}

async function allStationIds(StationCoordinates, filter = {}) {
  const docs = await StationCoordinates.find({ station_id: { $exists: true, $ne: '' }, ...filter }).select('station_id').lean();
  return [...new Set(docs.map(s => s.station_id))];
}

module.exports = { allStationIds, connectWithRetry, databaseState, runPool, runScript };

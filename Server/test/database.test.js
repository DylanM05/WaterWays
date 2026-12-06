const { test } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const StationCoordinates = require('../models/StationCoordinates');
const { allStationIds, connectWithRetry, runPool, runScript } = require('../utilities/database');
const { fakeModel } = require('./helpers');

test('retries the first connection with capped backoff until it succeeds, then runs onConnected once', async () => {
  const originalLog = console.log;
  const originalError = console.error;
  console.log = () => {};
  console.error = () => {};
  try {
    let attempts = 0;
    let started = 0;
    const waits = [];
    const connected = await connectWithRetry('mongodb://example', {
      connect: async () => { if (++attempts < 8) throw new Error('down'); },
      onConnected: () => { started++; },
      wait: async ms => { waits.push(ms); }
    });
    assert.equal(connected, 8);
    assert.equal(started, 1);
    assert.deepEqual(waits, [5000, 10000, 15000, 20000, 25000, 30000, 30000]);
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
});

test('runPool bounds concurrency and processes every item', async () => {
  let active = 0;
  let peak = 0;
  const seen = [];
  await runPool([1, 2, 3, 4, 5, 6], 2, async item => {
    active++;
    peak = Math.max(peak, active);
    await new Promise(resolve => setImmediate(resolve));
    seen.push(item);
    active--;
  });
  assert.equal(peak, 2);
  assert.deepEqual(seen.sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);
  await runPool([], 4, async () => { throw new Error('should not run'); });
});

test('allStationIds deduplicates non-empty station IDs and respects optional filters', async () => {
  fakeModel(StationCoordinates, [
    { station_id: '08MF005', realtime: true },
    { station_id: '08MF005', realtime: true },
    { station_id: '05BH004', realtime: false },
    { station_id: '' },
    {}
  ]);
  assert.deepEqual((await allStationIds(StationCoordinates)).sort(), ['05BH004', '08MF005']);
  assert.deepEqual(await allStationIds(StationCoordinates, { realtime: { $ne: false } }), ['08MF005']);
});

test('runScript logs sanitized Mongo target before connecting and validates CLI args first', async () => {
  const originalUri = process.env.MONGO_URI;
  const originalConnect = mongoose.connect;
  const originalDisconnect = mongoose.disconnect;
  const originalLog = console.log;
  const originalError = console.error;
  const logs = [];
  const events = [];
  process.env.MONGO_URI = 'mongodb+srv://admin:s3cret@cluster0.example.net/waterways?retryWrites=true';
  console.log = line => { logs.push(line); events.push('log'); };
  console.error = () => {};
  mongoose.connect = async () => { events.push('connect'); };
  mongoose.disconnect = async () => { events.push('disconnect'); };
  try {
    await runScript(async (_db, ctx) => { events.push(`main:${ctx.flag}`); }, {
      logTarget: true,
      prepare: () => ({ flag: 'ok', apply: false }),
      apply: ctx => ctx.apply
    });
    assert.deepEqual(events, ['log', 'connect', 'main:ok']);
    assert.equal(logs[0], 'Database: cluster0.example.net/waterways (dry run; nothing will be written)');
    assert.doesNotMatch(logs[0], /s3cret|admin/);

    // prepare() errors fail fast before logging target or connecting.
    events.length = 0;
    const prevExitCode = process.exitCode;
    await runScript(async () => { events.push('should-not-run'); }, {
      logTarget: true,
      prepare: () => { throw new Error('bad usage'); }
    });
    assert.deepEqual(events, []);
    assert.equal(process.exitCode, 1);
    process.exitCode = prevExitCode;
  } finally {
    if (originalUri === undefined) delete process.env.MONGO_URI;
    else process.env.MONGO_URI = originalUri;
    mongoose.connect = originalConnect;
    mongoose.disconnect = originalDisconnect;
    console.log = originalLog;
    console.error = originalError;
  }
});

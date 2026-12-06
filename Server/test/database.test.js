const { test } = require('node:test');
const assert = require('node:assert/strict');
const { connectWithRetry } = require('../utilities/database');

test('retries the first connection with capped backoff until it succeeds, then runs onConnected once', async () => {
  console.log = () => {};
  console.error = () => {};
  let attempts = 0, started = 0;
  const waits = [];
  const connected = await connectWithRetry('mongodb://example', {
    connect: async () => { if (++attempts < 8) throw new Error('down'); },
    onConnected: () => { started++; },
    wait: async ms => { waits.push(ms); }
  });
  assert.equal(connected, 8);
  assert.equal(started, 1);
  assert.deepEqual(waits, [5000, 10000, 15000, 20000, 25000, 30000, 30000]);
});

// Security invariants not covered by domain suites: API-key timing-safe check, bounded cache, input guards.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { LruCache, isValidStationId } = require('../utilities/cache');
const { requireApiKey } = require('../utilities/requireApi');
const { getWaterHistory } = require('../controllers/historyController');
const { getWaterData, getCoordinates, getLatestWaterDataBatch } = require('../controllers/detailsController');

test('requireApiKey enforces timing-safe equality and rejects malformed headers', () => {
  const prev = process.env.LOGGING_API_KEY;
  process.env.LOGGING_API_KEY = 'super-secret-logging-key-1234';
  const run = headers => {
    let statusCode = 200, nextCalled = false;
    requireApiKey({ headers }, { status(c) { statusCode = c; return this; }, json() {} }, () => { nextCalled = true; });
    return { statusCode, nextCalled };
  };
  try {
    assert.equal(run({}).statusCode, 401);
    assert.equal(run({ 'x-api-key': ['a', 'b'] }).statusCode, 401);
    assert.equal(run({ 'x-api-key': 'wrong' }).statusCode, 403);
    assert.equal(run({ 'x-api-key': 'super-secret-logging-key-1235' }).statusCode, 403);
    assert.equal(run({ 'x-api-key': 'super-secret-logging-key-1234' }).nextCalled, true);
    delete process.env.LOGGING_API_KEY;
    assert.equal(run({ 'x-api-key': 'anything' }).statusCode, 500);
  } finally {
    if (prev === undefined) delete process.env.LOGGING_API_KEY;
    else process.env.LOGGING_API_KEY = prev;
  }
});

test('LruCache bounds memory via LRU eviction and shares in-flight loads', async () => {
  const cache = new LruCache({ maxEntries: 3 });
  cache.set('a', 1, 60);
  cache.set('b', 2, 60);
  cache.set('c', 3, 60);
  assert.equal(cache.get('a'), 1);
  cache.set('d', 4, 60);
  assert.equal(cache.get('b'), undefined);
  assert.deepEqual([cache.get('a'), cache.get('c'), cache.get('d')], [1, 3, 4]);

  let calls = 0;
  const loader = async () => { calls++; await new Promise(r => setImmediate(r)); return 'ok'; };
  assert.deepEqual(await Promise.all([cache.cached('k', 60, loader), cache.cached('k', 60, loader)]), ['ok', 'ok']);
  assert.equal(calls, 1);
});

test('public and history endpoints reject malformed station IDs and invalid calendar dates', async () => {
  assert.equal(isValidStationId('08MF005'), true);
  assert.equal(isValidStationId('../etc/passwd'), false);
  assert.equal(isValidStationId('A'.repeat(33)), false);

  const call = (fn, req) => new Promise(resolve => {
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json() { resolve(this.statusCode); } };
    fn(req, res);
  });
  assert.equal(await call(getCoordinates, { params: { id: '../bad' } }), 400);
  assert.equal(await call(getWaterData, { params: { id: '../bad', days: '7' } }), 400);
  assert.equal(await call(getLatestWaterDataBatch, { query: { ids: '08MF005,../bad' } }), 400);
  assert.equal(await call(getWaterHistory, { params: { id: '../bad' }, query: {} }), 400);
  assert.equal(await call(getWaterHistory, { params: { id: '08MF005' }, query: { from: '2026-02-31', to: '2026-03-01' } }), 400);
});

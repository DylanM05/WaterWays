const { test } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const express = require('express');
const StationCoordinates = require('../models/StationCoordinates');
const { fakeModel, serve } = require('./helpers');
const { summarizeTurbidity, sensorsFor, clarityReading } = require('../utilities/grcaMonitors');

const doon = {
  station_id: '02GA048', stationName: 'GRAND RIVER NEAR DOON', province: 'ON',
  latitude: '43.41277777777778', longitude: '-80.41694444444445'
};
const hour = 3600000;
const iso = t => new Date(t).toISOString();
const now = Date.parse('2026-11-01T12:10:00Z');

test('turbidity uses the same instant 24 hours earlier across DST and leaves gaps intact', () => {
  const result = summarizeTurbidity([
    [iso(now - 24 * hour), 9, 106],
    [iso(now - hour), 5, 106],
    [iso(now - hour / 6), 4, 106],
    [iso(now), 0, 106],
    [iso(now - hour * 25), 900, 106]
  ], now);
  assert.equal(result.observedAt, iso(now));
  assert.equal(result.hourlyNtu.length, 25);
  assert.deepEqual(result.hourlyNtu, [9, ...Array(22).fill(null), 5, 0]);
  const partial = summarizeTurbidity([[iso(now), 1, 106], [iso(now - 23 * hour), 7, 106]], now);
  assert.equal(partial.hourlyNtu[0], null);
});

test('rejects stale, future, missing, invalid and suspect samples without suppressing a valid earlier sample', () => {
  const bad = [
    null, [], ['invalid', 2, 106], ['2026-11-01T12:00:00', 4, 106],
    [iso(now - 3 * hour - 1), 7, 106], [iso(now + hour), 2, 106],
    [iso(now), 28, 120], [iso(now), 2, -1],
    ...[NaN, Infinity, null, 'no value', '4', -99, -100, -0.1].map(v => [iso(now), v, 106])
  ];
  assert.equal(summarizeTurbidity(bad, now), null);
  assert.equal(summarizeTurbidity([...bad, [iso(now - hour), 4, 106]], now).hourlyNtu[24], 4);
});

test('only curated station associations supply sensor locations or initiate requests', async t => {
  const mock = t.mock.method(axios, 'get', () => { throw new Error('unexpected network call'); });
  assert.deepEqual(sensorsFor({ ...doon, station_id: '02GA024' }), {});
  assert.equal(await clarityReading('02GA024'), null);
  assert.equal(await clarityReading('toString'), null);
  assert.equal(mock.mock.callCount(), 0);
  assert.deepEqual(sensorsFor(doon).claritySensor, { name: 'Blair', distanceKm: 4.2 });
  assert.equal(sensorsFor({ ...doon, latitude: null }).claritySensor.distanceKm, null);
  assert.equal(sensorsFor({ station_id: '02GA015', latitude: 43.53361, longitude: -80.25222 }).claritySensor.distanceKm, 0);
});

test('station and river metadata agree, without a feed request, and concurrent clarity requests share one fetch', async t => {
  fakeModel(StationCoordinates, [doon]);
  const observedAt = iso(Date.now() - hour);
  const mock = t.mock.method(axios, 'get', async (url, { params }) => {
    assert.equal(new URL(url).hostname, 'waterdata.grandriver.ca');
    assert.equal(params.ts_id, '16386042');
    assert.equal(params.period, 'P2D');
    assert.equal(params.timezone, 'UTC');
    return { data: [{ ts_id: params.ts_id, columns: 'Timestamp,Value,Quality Code', data: [[observedAt, 4.5, 106]] }] };
  });
  const app = express();
  app.use('/details', require('../routes/DetailsRoute'));
  const api = await serve(app);
  t.after(() => api.close());
  const station = await api.request('/details/coordinates/02ga048');
  const rivers = await api.request('/details/rivers/on');
  assert.deepEqual(station.body.claritySensor, { name: 'Blair', distanceKm: 4.2 });
  assert.deepEqual(rivers.body['GRAND RIVER'][0].claritySensor, station.body.claritySensor);
  assert.deepEqual((await api.request('/details/clarity/02EC011')).body, { reading: null });
  assert.equal(mock.mock.callCount(), 0);
  const [first, second] = await Promise.all([clarityReading('02GA048'), clarityReading('02GA048')]);
  assert.deepEqual(first, second);
  const response = await api.request('/details/clarity/02ga048');
  assert.equal(response.status, 200);
  assert.equal(response.body.reading.observedAt, observedAt);
  assert.equal(response.body.reading.hourlyNtu[24], 4.5);
  assert.equal(mock.mock.callCount(), 1);
});

test('a wrong series or failed provider is never shown as a reading and gets a short retry delay', async t => {
  const mock = t.mock.method(axios, 'get', async () => ({
    data: [{ ts_id: 'other', columns: 'Timestamp,Value,Quality Code', data: [[iso(Date.now()), 100, 106]] }]
  }));
  await assert.rejects(clarityReading('02GB001'), /Unexpected GRCA/);
  assert.equal(await clarityReading('02GB001'), null);
  assert.equal(mock.mock.callCount(), 1);
});

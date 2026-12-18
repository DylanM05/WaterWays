const { test } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const express = require('express');
const StationCoordinates = require('../models/StationCoordinates');
const { fakeModel, serve } = require('./helpers');
const { summarizeTemperature, waterTemperatureReading, clarityReading } = require('../utilities/grcaMonitors');

const hour = 3600000;
const iso = t => new Date(t).toISOString();
const series = (id, rows) => ({ data: [{ ts_id: id, columns: 'Timestamp,Value,Quality Code', data: rows }] });

async function detailsAPI(t) {
  const app = express();
  app.use('/details', require('../routes/DetailsRoute'));
  const api = await serve(app);
  t.after(() => api.close());
  return api;
}

test('water temperature keeps real zero and subzero readings, aligned to the latest sample', () => {
  const now = Date.parse('2026-03-08T18:00:00Z');
  const reading = summarizeTemperature([
    [iso(now - hour), -0.3, 106], [iso(now - 24 * hour), 0.2, 106],
    [iso(now), 0, 106], [iso(now + hour), 8, 106]
  ], now);
  assert.equal(reading.observedAt, iso(now));
  assert.deepEqual(reading.hourlyCelsius, [0.2, ...Array(22).fill(null), -0.3, 0]);
  const partial = summarizeTemperature([[iso(now - hour), -0.3, 106], [iso(now), null, -1]], now);
  assert.equal(partial.hourlyCelsius[0], null);
  assert.equal(partial.hourlyCelsius[24], -0.3);
});

test('temperature excludes missing, suspect, stale and implausible readings and unrelated telemetry codes', () => {
  const now = Date.now();
  const invalid = [
    [iso(now - 3 * hour - 1), 7, 106], [iso(now + 1), 7, 106],
    ...[90, 95, -1, 120, null, '106'].map(code => [iso(now), 1.5, code]),
    ...[NaN, Infinity, null, '4', -99.9, -99.1, -100, 999].map(value => [iso(now), value, 106])
  ];
  assert.equal(summarizeTemperature(invalid, now), null);
  const latest = iso(now - 3 * hour);
  assert.equal(summarizeTemperature([...invalid, [latest, 2, 106]], now).observedAt, latest);
});

test('Mount Vernon has only temperature, accepting WSC SODA and GOES independently of the six SCADA monitors', async t => {
  fakeModel(StationCoordinates, [{
    station_id: '02GB008', stationName: 'WHITEMANS CREEK NEAR MOUNT VERNON', province: 'ON',
    latitude: '43.12611111', longitude: '-80.38361111'
  }]);
  const now = Date.now();
  const mock = t.mock.method(axios, 'get', async (_, { params }) => {
    assert.equal(params.ts_id, '24412042');
    return series(params.ts_id, [
      [iso(now - 3 * hour), 1.6, 120], [iso(now - 2 * hour), 1.7, 95],
      [iso(now - hour), 1.9, 90], [iso(now), 2, 106]
    ]);
  });
  const api = await detailsAPI(t);
  const station = (await api.request('/details/coordinates/02gb008')).body;
  const rivers = (await api.request('/details/rivers/on')).body;
  assert.deepEqual(station.waterTemperatureSensor, { name: 'Mount Vernon', distanceKm: 0 });
  assert.deepEqual(rivers['WHITEMANS CREEK'][0].waterTemperatureSensor, station.waterTemperatureSensor);
  assert.equal(station.claritySensor, undefined);
  assert.equal(await clarityReading('02GB008'), null);
  assert.deepEqual((await api.request('/details/water-temperature/02EC011')).body, { reading: null });
  assert.equal(mock.mock.callCount(), 0);
  const response = await api.request('/details/water-temperature/02gb008');
  assert.equal(response.status, 200);
  assert.equal(response.headers['cache-control'], 'public, max-age=300');
  assert.equal(response.body.reading.observedAt, iso(now - hour));
  assert.deepEqual(response.body.reading.hourlyCelsius.slice(-3), [null, 1.7, 1.9]);
  assert.equal(mock.mock.callCount(), 1);
});

test('Bridgeport fetches separate series, coalesces concurrent requests and rechecks age on cache hits', async t => {
  const now = Date.now();
  const mock = t.mock.method(axios, 'get', async (_, { params }) => {
    assert.equal(params.period, 'P2D');
    assert.equal(params.timezone, 'UTC');
    const isTemperature = params.ts_id === '16155042';
    if (!isTemperature) assert.equal(params.ts_id, '29848042');
    return series(params.ts_id, [[iso(now - (isTemperature ? 3 * hour - 10000 : hour)), isTemperature ? 0 : 12, 106]]);
  });
  const [temp, copy, clarity] = await Promise.all([
    waterTemperatureReading('02GA034'), waterTemperatureReading('02GA034'), clarityReading('02GA034')
  ]);
  assert.deepEqual(temp, copy);
  assert.equal(temp.hourlyCelsius[24], 0);
  assert.equal(clarity.hourlyNtu[24], 12);
  t.mock.method(Date, 'now', () => now + 15000);
  assert.equal(await waterTemperatureReading('02GA034'), null);
  assert.deepEqual(await clarityReading('02GA034'), clarity);
  assert.equal(mock.mock.callCount(), 2);
});

test('a temperature outage leaves clarity usable and limits retries for the failed series', async t => {
  const mock = t.mock.method(axios, 'get', async (_, { params }) => {
    if (params.ts_id === '16159042') throw new Error('upstream offline');
    assert.equal(params.ts_id, '16386042');
    return series(params.ts_id, [[iso(Date.now() - hour), 7.1, 106]]);
  });
  const api = await detailsAPI(t);
  const failed = await api.request('/details/water-temperature/02GA048');
  assert.equal(failed.status, 502);
  assert.equal(failed.headers['cache-control'], undefined);
  assert.equal(await waterTemperatureReading('02GA048'), null);
  assert.equal((await clarityReading('02GA048')).hourlyNtu[24], 7.1);
  assert.equal(mock.mock.callCount(), 2);
});

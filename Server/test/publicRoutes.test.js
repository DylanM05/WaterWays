// Public data routes: cache headers, search and batch readings, with the database replaced by fakes.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const StationCoordinates = require('../models/StationCoordinates');
const StationData = require('../models/StationData');
const { cacheFor } = require('../middleware/cacheControl');
const { fakeModel, serve } = require('./helpers');

let api;

before(async () => {
  console.error = () => {};
  fakeModel(StationCoordinates, [
    { stationName: 'FRASER RIVER AT HOPE', station_id: '08MF005', province: 'BC' },
    { stationName: 'FRASER RIVER NEAR MARGUERITE', station_id: '08MC018', province: 'BC' },
    { stationName: 'RED RIVER AT EMERSON', station_id: '05OC001', province: 'MB' },
    { stationName: 'RED RIVER NEAR NORTH BAY', station_id: '02DD999', province: 'ON' }
  ]);
  const now = Date.now();
  // Stored out of order, rising 1 cm every 5 minutes; the latest reading is 3.61 m.
  // 08TREND: a reading every 30 minutes for 26 hours up to the hour, rising 1 cm and 1 m³/s an hour.
  const hour = 60 * 60 * 1000;
  const newestOnTheHour = Math.floor(now / hour) * hour;
  const trendReadings = Array.from({ length: 53 }, (_, index) => ({
    station_id: '08TREND',
    date_time: new Date(newestOnTheHour - (52 - index) * hour / 2),
    water_level: Math.round((2 + index * 0.005) * 1000) / 1000,
    discharge: 100 + index / 2
  }));
  fakeModel(StationData, [...Array.from({ length: 12 }, (_, index) => ({
    station_id: '08MF005',
    date_time: new Date(now - (11 - index) * 5 * 60 * 1000),
    water_level: Math.round((3.5 + index * 0.01) * 100) / 100,
    discharge: 1200
  })).reverse(), ...trendReadings]);

  const app = express();
  app.use(require('compression')());
  app.get('/ok', cacheFor(60), (req, res) => res.json({ ok: true }));
  app.get('/missing', cacheFor(60), (req, res) => res.status(404).json({ error: 'not found' }));
  app.get('/broken', cacheFor(60), (req, res) => res.status(500).json({ error: 'failed' }));
  app.use('/details', require('../routes/DetailsRoute'));
  app.use('/search', require('../routes/SearchRoute'));
  api = await serve(app);
});

after(() => api.close());

test('successful public responses are cacheable; errors are not', async () => {
  assert.equal((await api.request('/ok')).headers['cache-control'], 'public, max-age=60');
  assert.equal((await api.request('/missing')).headers['cache-control'], undefined);
  assert.equal((await api.request('/broken')).headers['cache-control'], undefined);
});

test('a revalidated response keeps its cache header', async () => {
  const first = await api.request('/ok');
  const second = await api.request('/ok', { headers: { 'If-None-Match': first.headers.etag } });
  assert.equal(second.status, 304);
  assert.equal(second.headers['cache-control'], 'public, max-age=60');
});

test('premium history is never publicly cacheable', async () => {
  const response = await api.request('/details/water-history/08MF005');
  assert.equal(response.status, 401);
  assert.equal(response.headers['cache-control'], undefined);
});

test('search groups stations by river, keeping same-named rivers in different provinces apart', async () => {
  const fraser = await api.request('/search/search-all-rivers?query=fraser');
  assert.deepEqual(fraser.body, [{ stationName: 'FRASER RIVER', station_id: '08MF005', province: 'BC' }]);
  const red = await api.request('/search/search-all-rivers?query=red%20river');
  assert.deepEqual(red.body.map(result => result.province).sort(), ['MB', 'ON']);
});

test('search treats regular-expression characters as plain text', async () => {
  const response = await api.request(`/search/search-all-rivers?query=${encodeURIComponent('(a+)+$')}`);
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, []);
});

test('search answers 400 without a query and an empty list for a blank one', async () => {
  assert.equal((await api.request('/search/search-all-rivers')).status, 400);
  assert.deepEqual((await api.request('/search/search-all-rivers?query=%20%20')).body, []);
});

test('river lists use the same river names as search', async () => {
  const response = await api.request('/details/rivers/bc');
  assert.deepEqual(Object.keys(response.body), ['FRASER RIVER']);
  assert.deepEqual(response.body['FRASER RIVER'].map(station => station.section).sort(), ['AT HOPE', 'NEAR MARGUERITE']);
});

test('province counts use the same river names as the river lists', async () => {
  const response = await api.request('/details/province-counts');
  assert.deepEqual(response.body, {
    BC: { rivers: 1, stations: 2 },
    MB: { rivers: 1, stations: 1 },
    ON: { rivers: 1, stations: 1 }
  });
  assert.equal(response.headers['cache-control'], 'public, max-age=3600');
});

test('batch readings return one entry per station that has data', async () => {
  const response = await api.request('/details/latest-water-data?ids=08MF005,08MC018,08MF005');
  assert.equal(response.status, 200);
  assert.deepEqual(Object.keys(response.body), ['08MF005']);
  assert.equal(response.body['08MF005'].water_level, 3.61);
  assert.match(response.body['08MF005'].date_time, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal(response.headers['cache-control'], 'public, max-age=300');
});

test('batch readings reject empty and oversized requests', async () => {
  assert.equal((await api.request('/details/latest-water-data')).status, 400);
  const ids = Array.from({ length: 101 }, (_, index) => `S${index}`).join(',');
  assert.equal((await api.request(`/details/latest-water-data?ids=${ids}`)).status, 400);
});

test('station IDs that aren\'t station numbers are rejected before any lookup', async () => {
  const axios = require('axios');
  const originalGet = axios.get;
  let upstreamCalls = 0;
  axios.get = async () => { upstreamCalls++; return { data: { features: [] } }; };
  try {
    for (const path of [
      '/details/water-data/abc/7',
      `/details/water-data/${'A'.repeat(11)}/7`,
      '/details/water-data/08MF005%20OR%201/7',
      '/details/weather/08-MF-005',
      '/details/weather/hourly/x',
      '/details/coordinates/%24where',
      '/details/latest-water-data/1234',
      '/details/water-history/abc'
    ]) {
      const response = await api.request(path);
      assert.equal(response.status, 400, path);
      assert.equal(response.body.error, 'Invalid station ID', path);
    }
    assert.equal(upstreamCalls, 0);

    // Lower case is accepted and looked up as the upper-case station number.
    assert.equal((await api.request('/details/latest-water-data/08mf005')).body.water_level, 3.61);
    assert.deepEqual(Object.keys((await api.request('/details/latest-water-data?ids=08mf005,08MF005')).body), ['08MF005']);

    // In a batch, an id that can't be a station number is skipped, so one odd saved id can't empty the list.
    const batch = await api.request('/details/latest-water-data?ids=08MF005,not-a-station,%24ne');
    assert.equal(batch.status, 200);
    assert.deepEqual(Object.keys(batch.body), ['08MF005']);
    assert.deepEqual((await api.request('/details/latest-water-data?ids=not-a-station')).body, {});
    assert.equal((await api.request(`/details/latest-water-data?ids=${Array(101).fill('08MF005').join(',')}`)).status, 400);
  } finally {
    axios.get = originalGet;
  }
});

test('the Environment Canada fallback only runs for listed stations', async () => {
  const axios = require('axios');
  const originalGet = axios.get;
  fakeModel(require('../models/StationArchive'));
  const fetched = [];
  axios.get = async (url, { params }) => { fetched.push(params.STATION_NUMBER); return { data: { features: [] } }; };
  try {
    const unknown = await api.request('/details/water-data/09ZZ999/7');
    assert.equal(unknown.status, 200);
    assert.deepEqual(unknown.body, []);
    assert.deepEqual(fetched, [], 'no upstream call for a station that isn\'t listed');

    // A listed station with no stored readings is still filled from the API, once per cooldown.
    await api.request('/details/water-data/08MC018/7');
    await api.request('/details/water-data/08MC018/8');
    assert.deepEqual(fetched, ['08MC018']);
  } finally {
    axios.get = originalGet;
  }
});

test('river lists only answer for real provinces, without a database lookup otherwise', async () => {
  const originalFind = StationCoordinates.find;
  let lookups = 0;
  StationCoordinates.find = (...args) => { lookups++; return originalFind(...args); };
  try {
    for (const province of ['zz', 'bc%20', 'constructor', 'x'.repeat(200)]) {
      const response = await api.request(`/details/rivers/${province}`);
      assert.equal(response.status, 400, province);
      assert.equal(response.headers['cache-control'], undefined, 'errors are not cacheable');
    }
    assert.equal(lookups, 0);
    assert.equal((await api.request('/details/rivers/mb')).status, 200);
    assert.equal(lookups, 1);
  } finally {
    StationCoordinates.find = originalFind;
  }
});

test('archived figures leave out database bookkeeping', async () => {
  const StationArchive = require('../models/StationArchive');
  const { getArchivedWaterData } = require('../controllers/detailsController');
  fakeModel(StationArchive, [{
    _id: 'abc', __v: 0, source: 'hydat', createdAt: new Date(), updatedAt: new Date(),
    station_id: '08MF005', period: 'daily', date_time: new Date('2026-09-30T00:00:00Z'),
    water_level: 3.2, water_level_min: 3.1, water_level_max: 3.3, sample_count: 288
  }]);
  let sent;
  await getArchivedWaterData({ params: { id: '08MF005', period: 'daily' }, query: {} }, { json: body => { sent = body; } });
  assert.deepEqual(sent, [{
    station_id: '08MF005', period: 'daily', date_time: '2026-09-30 00:00:00',
    water_level: 3.2, water_level_min: 3.1, water_level_max: 3.3, sample_count: 288
  }]);
});

test('official records are premium, like History', async () => {
  const response = await api.request('/details/water-records/08MF005');
  assert.equal(response.status, 401);
  assert.equal(response.headers['cache-control'], undefined);
});

test('alerts for a station are public and briefly cacheable', async () => {
  const { resetAlertCache } = require('../utilities/weatherAlerts');
  resetAlertCache();
  const axios = require('axios');
  axios.get = async () => ({ data: { features: [{
    geometry: { type: 'Polygon', coordinates: [[[-122, 49], [-121, 49], [-121, 50], [-122, 50], [-122, 49]]] },
    properties: { alert_name_en: 'rainfall warning', alert_type: 'warning', expiration_datetime: new Date(Date.now() + 3600e3).toISOString(), status_en: 'issued' }
  }] } });
  StationCoordinates.findOne = (filter) => ({ lean: async () => (filter.station_id === '08MF005' ? { latitude: '49.38', longitude: '-121.45' } : null) });
  const response = await api.request('/details/alerts/08MF005');
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.alerts.map(alert => alert.name), ['rainfall warning']);
  assert.equal(response.headers['cache-control'], 'public, max-age=300');
  assert.equal((await api.request('/details/alerts/09ZZ999')).status, 404);
  assert.equal((await api.request('/details/alerts/NOPE')).status, 400, 'not a station number');
});

test('batch readings can include when silent stations last reported', async () => {
  const StationArchive = require('../models/StationArchive');
  fakeModel(StationArchive, [
    { station_id: '05SEASON', period: 'daily', date_time: new Date('2026-09-30T00:00:00Z') },
    { station_id: '05SEASON', period: 'monthly', date_time: new Date('2026-08-01T00:00:00Z') },
    { station_id: '05PAUSED', period: 'hourly', date_time: new Date('2026-10-18T14:00:00Z') },
    { station_id: '05PAUSED', period: 'hourly', date_time: new Date('2026-10-12T09:00:00Z') },
    { station_id: '05OLDONE', period: 'monthly', date_time: new Date('2024-08-01T00:00:00Z') }
  ]);
  const plain = await api.request('/details/latest-water-data?ids=08MF005,05SEASON');
  assert.deepEqual(Object.keys(plain.body), ['08MF005'], 'unchanged without the option');

  const response = await api.request('/details/latest-water-data?ids=08MF005,05SEASON,05PAUSED,05OLDONE,05NEVER&includeLastReported=true');
  assert.equal(response.status, 200);
  assert.deepEqual(Object.keys(response.body.readings), ['08MF005']);
  assert.deepEqual(response.body.lastReported, { '05SEASON': '2026-09-30', '05PAUSED': '2026-10-18', '05OLDONE': '2024-08' });
});

test('batch readings can include each station\'s last day for trend lines', async () => {
  const response = await api.request('/details/latest-water-data?ids=08TREND,08MF005,05NEVER&includeTrend=true');
  assert.equal(response.status, 200);
  assert.deepEqual(Object.keys(response.body.readings).sort(), ['08MF005', '08TREND']);
  assert.deepEqual(response.body.lastReported, {}, 'only filled in with includeLastReported');
  assert.deepEqual(Object.keys(response.body.trends).sort(), ['08MF005', '08TREND'], 'no trend without readings');

  const trend = response.body.trends['08TREND'];
  assert.deepEqual(trend.change, { water_level: 0.24, discharge: 24 }, 'newest minus 24 hours earlier');
  // Hourly means (to 3 decimals) of the readings at :00 and :30, for the 24 hours up to and including the newest one.
  assert.equal(trend.hourly.length, 25);
  assert.deepEqual(trend.hourly[0], {
    date_time: new Date(Math.floor(Date.now() / 3600000) * 3600000 - 24 * 3600000).toISOString().slice(0, 19).replace('T', ' '),
    water_level: 2.023,
    discharge: 102.25
  });
  assert.equal(trend.hourly.at(-1).water_level, 2.26);
  assert.ok(trend.hourly.every((point, index) => index === 0 || point.date_time > trend.hourly[index - 1].date_time), 'oldest first');

  const short = response.body.trends['08MF005'];
  assert.deepEqual(short.change, { water_level: null, discharge: null }, 'under 20 hours of readings');
  assert.equal(short.hourly.at(-1).discharge, 1200);
});

test('a trend that fails leaves out only that trend, not the readings', async () => {
  // A station nothing has asked for yet, so neither its reading nor its trend comes from the cache.
  const now = Date.now();
  fakeModel(StationData, Array.from({ length: 6 }, (_, index) => ({
    station_id: '08FRESH', date_time: new Date(now - index * 5 * 60 * 1000), water_level: 1.5, discharge: 40
  })));
  // The trend lookup is the only query with limit(320); make just that one fail.
  const originalFind = StationData.find;
  StationData.find = (...args) => {
    const query = originalFind(...args);
    const limit = query.limit.bind(query);
    query.limit = (count) => {
      if (count === 320) throw new Error('trend query failed');
      return limit(count);
    };
    return query;
  };
  try {
    const response = await api.request('/details/latest-water-data?ids=08FRESH&includeTrend=true');
    assert.equal(response.status, 200);
    assert.equal(response.body.readings['08FRESH'].water_level, 1.5, 'readings still returned');
    assert.deepEqual(response.body.trends, {}, 'no trend for the station that failed');
  } finally {
    StationData.find = originalFind;
  }
});

test('per-station results are cached for listed stations only, so made-up ids can\'t fill the cache', async () => {
  const StationArchive = require('../models/StationArchive');
  fakeModel(StationArchive, []);
  let lookups = 0;
  const originalFindOne = StationArchive.findOne;
  StationArchive.findOne = (...args) => { lookups++; return originalFindOne(...args); };
  try {
    const lastReported = id => api.request(`/details/latest-water-data?ids=${id}&includeLastReported=true`);
    await lastReported('09ZZ999');
    await lastReported('09ZZ999');
    assert.equal(lookups, 6, 'an unlisted id is looked up each time (three tiers, twice)');

    lookups = 0;
    await lastReported('02DD999');
    await lastReported('02DD999');
    assert.equal(lookups, 3, 'a listed, silent station is cached after the first look');
  } finally {
    StationArchive.findOne = originalFindOne;
  }
});

function loadChart(id) {
  const { getWaterData } = require('../controllers/detailsController');
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    type() { return this; },
    json(body) { this.body = body; },
    send(body) { this.body = JSON.parse(body); }
  };
  return getWaterData({ params: { id, days: '1' } }, res).then(() => [res.statusCode, res.body]);
}

test('cached compressed charts preserve decoded data, negotiation and revalidation', async () => {
  const StationArchive = require('../models/StationArchive');
  const now = Date.now();
  fakeModel(StationData, Array.from({ length: 50 }, (_, index) => ({
    station_id: '08TREND',
    date_time: new Date(now - (49 - index) * 30 * 60 * 1000),
    water_level: Math.round((2 + index * 0.01) * 100) / 100,
    discharge: 100 + index
  })));
  fakeModel(StationArchive);
  const path = '/details/water-data/08TREND/1';
  const gzipped = await api.request(path, { headers: { 'Accept-Encoding': 'gzip' } });
  const brotli = await api.request(path, { headers: { 'Accept-Encoding': 'br, gzip' } });
  const plain = await api.request(path);
  assert.equal(gzipped.headers['content-encoding'], 'gzip');
  assert.equal(brotli.headers['content-encoding'], 'br');
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(gzipped.headers.vary, 'Accept-Encoding');
  assert.equal(gzipped.headers.etag, plain.headers.etag);
  assert.equal(brotli.headers.etag, plain.headers.etag);
  assert.deepEqual(gzipped.body, plain.body);
  assert.deepEqual(brotli.body, plain.body);
  const revalidated = await api.request(path, { headers: { 'Accept-Encoding': 'br, gzip', 'If-None-Match': gzipped.headers.etag } });
  assert.equal(revalidated.status, 304);
  assert.equal(revalidated.headers['cache-control'], 'public, max-age=300');
});

test('overlapping chart loads share database reads and retry after a failed load', async () => {
  const StationArchive = require('../models/StationArchive');
  const load = () => loadChart('08CHART');
  const originalRaw = StationData.find;
  const originalArchive = StationArchive.find;
  let reads = 0;
  let archiveReads = 0;
  let fail = true;
  const point = { date_time: new Date(Date.now() - 23 * 3600e3), water_level: 1.5, discharge: 40 };
  StationData.find = () => ({
    select() { return this; },
    sort() { return this; },
    async lean() {
      reads++;
      if (fail) throw new Error('database unavailable');
      return [point];
    }
  });
  StationArchive.find = () => ({
    select() { return this; },
    sort() { return this; },
    async lean() { archiveReads++; return []; }
  });
  try {
    const failed = await Promise.all([load(), load()]);
    assert.deepEqual(failed, Array(2).fill([500, { error: 'Failed to fetch water data' }]));
    assert.equal(reads, 1);
    assert.equal(archiveReads, 1);

    fail = false;
    const recovered = await Promise.all([load(), load()]);
    const expected = [200, [{
      ...point,
      date_time: point.date_time.toISOString().slice(0, 19).replace('T', ' '),
      station_id: '08CHART'
    }]];
    assert.deepEqual(recovered, [expected, expected]);
    assert.deepEqual(await load(), expected);
    assert.equal(reads, 2);
    assert.equal(archiveReads, 2);
  } finally {
    StationData.find = originalRaw;
    StationArchive.find = originalArchive;
  }
});

test('overlapping requests get the stored chart while the first request backfills it', async () => {
  const axios = require('axios');
  const StationArchive = require('../models/StationArchive');
  const originalGet = axios.get;
  const originalArchive = StationArchive.find;
  // 05OC001 is a listed station from before() with no readings yet.
  const station_id = '05OC001';
  const date_time = new Date(Date.now() - 5 * 3600e3);
  const earlier = new Date(date_time.getTime() - 3600e3);
  fakeModel(StationData, [{ station_id, date_time, water_level: 1.5, discharge: 40 }]);
  StationArchive.find = () => ({
    select() { return this; },
    sort() { return this; },
    async lean() { return []; }
  });

  let release;
  let calls = 0;
  const upstream = new Promise(resolve => { release = resolve; });
  axios.get = async () => {
    calls++;
    await upstream;
    return { data: { features: [{ properties: { STATION_NUMBER: station_id, DATETIME: earlier.toISOString(), LEVEL: 1.4, DISCHARGE: 39 } }] } };
  };

  const first = loadChart(station_id);
  try {
    let overlapping;
    const second = loadChart(station_id).then(result => { overlapping = result; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1);
    assert.equal(overlapping?.[0], 200, 'the second request finished before the upstream reply');
    assert.deepEqual(overlapping[1].map(point => point.water_level), [1.5]);

    release();
    await second;
    const [status, body] = await first;
    assert.equal(status, 200);
    assert.deepEqual(body.map(point => point.water_level), [1.4, 1.5]);
    assert.deepEqual(await loadChart(station_id), [200, body]);
  } finally {
    release();
    await first;
    axios.get = originalGet;
    StationArchive.find = originalArchive;
  }
});

test('coordinates are cached with singleflight and 404s are not cached', async () => {
  const originalFindOne = StationCoordinates.findOne;
  let lookups = 0;
  StationCoordinates.findOne = (filter) => ({
    async lean() {
      lookups++;
      await new Promise(resolve => setImmediate(resolve));
      return filter.station_id === '08MF005'
        ? { station_id: '08MF005', stationName: 'FRASER RIVER AT HOPE', latitude: '49.38', longitude: '-121.45', province: 'BC' }
        : null;
    }
  });
  try {
    const [first, second] = await Promise.all([
      api.request('/details/coordinates/08MF005'),
      api.request('/details/coordinates/08MF005')
    ]);
    assert.equal(first.status, 200);
    assert.deepEqual(second.body, first.body);
    assert.equal(lookups, 1, 'concurrent lookups share one query');

    const cached = await api.request('/details/coordinates/08MF005', { headers: { 'If-None-Match': first.headers.etag } });
    assert.equal(cached.status, 304);
    assert.equal(lookups, 1);

    assert.equal((await api.request('/details/coordinates/09ZZ999')).status, 404);
    assert.equal((await api.request('/details/coordinates/09ZZ999')).status, 404);
    assert.equal(lookups, 3, '404 responses are not cached');
  } finally {
    StationCoordinates.findOne = originalFindOne;
  }
});

test('empty weather responses are retried and formatted weather views are cached', async () => {
  const axios = require('axios');
  const originalGet = axios.get;
  const originalFind = StationCoordinates.findOne;
  StationCoordinates.findOne = () => ({ lean: async () => ({ latitude: '49.38', longitude: '-121.45' }) });
  let calls = 0;
  const forecast = {
    utc_offset_seconds: -28800,
    timezone: 'America/Vancouver',
    daily: {
      time: Array.from({ length: 7 }, (_, i) => `2026-11-0${i + 1}`),
      sunrise: Array.from({ length: 7 }, (_, i) => `2026-11-0${i + 1}T07:00`),
      sunset: Array.from({ length: 7 }, (_, i) => `2026-11-0${i + 1}T16:30`),
      weather_code: Array(7).fill(0),
      daylight_duration: Array(7).fill(34200),
      temperature_2m_max: Array(7).fill(12),
      temperature_2m_min: Array(7).fill(4),
      apparent_temperature_max: Array(7).fill(11),
      apparent_temperature_min: Array(7).fill(3),
      uv_index_max: Array(7).fill(2),
      uv_index_clear_sky_max: Array(7).fill(3),
      precipitation_sum: Array(7).fill(0),
      rain_sum: Array(7).fill(0),
      showers_sum: Array(7).fill(0),
      snowfall_sum: Array(7).fill(0),
      precipitation_probability_max: Array(7).fill(10),
      wind_speed_10m_max: Array(7).fill(15),
      wind_gusts_10m_max: Array(7).fill(25),
      wind_direction_10m_dominant: Array(7).fill(180)
    },
    daily_units: { temperature_2m_max: '°C', apparent_temperature_max: '°C', rain_sum: 'mm', snowfall_sum: 'cm', wind_speed_10m_max: 'km/h' }
  };
  axios.get = async () => ({ data: ++calls === 1 ? '' : forecast });
  try {
    const empty = await api.request('/details/weather/weekly/08RETRY');
    assert.equal(empty.status, 500);
    assert.deepEqual(empty.body, { error: 'Error fetching weekly weather data' });

    const gzipped = await api.request('/details/weather/weekly/08RETRY', { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(gzipped.status, 200);
    assert.equal(gzipped.headers['content-encoding'], 'gzip');
    assert.deepEqual(gzipped.body.temperature.max, Array(7).fill(12));
    assert.equal(calls, 2);

    const revalidated = await api.request('/details/weather/weekly/08RETRY', {
      headers: { 'Accept-Encoding': 'gzip', 'If-None-Match': gzipped.headers.etag }
    });
    assert.equal(revalidated.status, 304);
    assert.equal(calls, 2);
  } finally {
    axios.get = originalGet;
    StationCoordinates.findOne = originalFind;
  }
});

// Five-minute readings to hourly figures to daily figures, and the nightly roll-up that applies them.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { gunzipSync } = require('node:zlib');
const express = require('express');
const compression = require('compression');
const StationData = require('../models/StationData');
const StationArchive = require('../models/StationArchive');
const { dailyFromHourly, hourlyFromReadings, readingsWithHourly } = require('../utilities/rollups');
const { rollupDailyToMonthly, rollupHourlyToDaily, rollupRawToHourly } = require('../utilities/scheduler');
const { fakeModel, serve } = require('./helpers');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const START = Date.UTC(2026, 9, 1);

// A day of five-minute readings with a mid-afternoon peak and some missing discharge values.
function dayOfReadings(dayStart = START, stationId = '08MF005') {
  return Array.from({ length: 288 }, (_, index) => {
    const time = dayStart + index * 5 * MINUTE;
    const hour = index / 12;
    return {
      station_id: stationId,
      date_time: new Date(time),
      water_level: Math.round((3 + Math.max(0, 1 - Math.abs(hour - 15) / 3)) * 1000) / 1000,
      discharge: index % 7 === 0 ? null : 1000 + index
    };
  });
}

const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} vs ${expected}`);

test('hourly figures keep each hour\'s mean, high, low and reading counts', () => {
  const readings = dayOfReadings();
  const hours = hourlyFromReadings(readings);
  assert.equal(hours.length, 24);
  const peakHour = hours[15];
  assert.deepEqual(peakHour.date_time, new Date(START + 15 * HOUR));
  assert.equal(peakHour.water_level_max, 4);
  assert.equal(peakHour.sample_count, 12);
  const hourReadings = readings.slice(15 * 12, 16 * 12);
  close(peakHour.water_level, mean(hourReadings.map(r => r.water_level)));
  assert.equal(peakHour.discharge_count, hourReadings.filter(r => r.discharge !== null).length);
});

test('a daily figure built from hours equals one built from every reading', () => {
  const readings = dayOfReadings();
  const [day] = dailyFromHourly(hourlyFromReadings(readings));
  close(day.water_level, mean(readings.map(r => r.water_level)));
  close(day.discharge, mean(readings.filter(r => r.discharge !== null).map(r => r.discharge)));
  assert.equal(day.water_level_max, 4);
  assert.equal(day.water_level_min, 3);
  assert.equal(day.sample_count, 288);
});

test('hours with no value for a metric are left out of that metric\'s daily mean', () => {
  const hours = [
    { date_time: new Date(START), water_level: 2, water_level_min: 2, water_level_max: 2, water_level_count: 12, discharge: null, discharge_count: 0, sample_count: 12 },
    { date_time: new Date(START + HOUR), water_level: 4, water_level_min: 3, water_level_max: 5, water_level_count: 4, discharge: 10, discharge_min: 9, discharge_max: 11, discharge_count: 4, sample_count: 4 }
  ];
  const [day] = dailyFromHourly(hours);
  close(day.water_level, (2 * 12 + 4 * 4) / 16);
  assert.equal(day.discharge, 10);
  assert.equal(day.water_level_max, 5);
});

test('charts get hourly figures at the middle of each hour, only where readings are gone', () => {
  const readings = [{ date_time: new Date(START + 2 * HOUR + 5 * MINUTE), water_level: 3, discharge: 1 }];
  const hours = [0, 1, 2].map(hour => ({ date_time: new Date(START + hour * HOUR), water_level: hour, discharge: hour }));
  const series = readingsWithHourly(readings, hours);
  assert.deepEqual(series.map(point => [point.date_time.toISOString().slice(11, 16), point.water_level]), [['00:30', 0], ['01:30', 1], ['02:05', 3]]);
});

let raw;
let archive;
beforeEach(() => {
  raw = fakeModel(StationData);
  archive = fakeModel(StationArchive);
  console.error = () => {};
});

test('the nightly roll-up turns readings past the cutoff into hours and deletes only those readings', async () => {
  raw.push(...dayOfReadings(START), ...dayOfReadings(START + DAY), ...dayOfReadings(START, '05BH004'));
  const cutoff = new Date(START + DAY);
  const result = await rollupRawToHourly(cutoff);
  assert.deepEqual(result, { stations: 2, written: 48 });
  assert.equal(raw.length, 288, 'readings after the cutoff are kept');
  assert.ok(raw.every(reading => reading.date_time >= cutoff));
  assert.ok(archive.every(figure => figure.period === 'hourly' && figure.source === 'realtime-rollup'));
});

test('a spike is removed before it can become an hour\'s high', async () => {
  const readings = dayOfReadings();
  readings[30].water_level = 9.75;
  raw.push(...readings);
  await rollupRawToHourly(new Date(START + DAY));
  assert.ok(archive.every(figure => figure.water_level_max < 9));
});

test('running the roll-up again changes nothing', async () => {
  raw.push(...dayOfReadings());
  await rollupRawToHourly(new Date(START + DAY));
  const before = JSON.stringify(archive);
  raw.push(...dayOfReadings().map(reading => ({ ...reading, water_level: 7 }))); // the same hours fetched again later
  const again = await rollupRawToHourly(new Date(START + DAY));
  assert.equal(again.written, 0);
  assert.equal(JSON.stringify(archive), before);
  assert.equal(raw.length, 0);
});

test('hours past 30 days become daily figures; nearer hours and existing days are kept', async () => {
  raw.push(...dayOfReadings(START), ...dayOfReadings(START + DAY), ...dayOfReadings(START + 2 * DAY));
  await rollupRawToHourly(new Date(START + 3 * DAY));
  archive.push({ station_id: '08MF005', period: 'daily', date_time: new Date(START + DAY), water_level: 9.99, source: 'wateroffice-provisional' });

  const result = await rollupHourlyToDaily(new Date(START + 2 * DAY));
  assert.deepEqual(result, { stations: 1, written: 1 }, 'only the day without a figure is written');
  const days = archive.filter(figure => figure.period === 'daily').sort((a, b) => a.date_time - b.date_time);
  assert.deepEqual(days.map(day => day.source), ['hourly-rollup', 'wateroffice-provisional']);
  close(days[0].water_level, mean(dayOfReadings().map(r => r.water_level)));
  assert.equal(archive.filter(figure => figure.period === 'hourly').length, 24, 'the last day stays hourly');
});

test('the History tab builds days 8–30 from hourly figures', async () => {
  const { getWaterHistory } = require('../controllers/historyController');
  raw.push(...dayOfReadings(START), ...dayOfReadings(START + DAY));
  await rollupRawToHourly(new Date(START + DAY)); // day one is hourly, day two is still raw
  const body = await new Promise(resolve => {
    const res = { status() { return this; }, json: resolve };
    getWaterHistory({ params: { id: '08MF005' }, query: { metric: 'water_level', interval: 'day', from: '2026-10-01', to: '2026-10-02' } }, res);
  });
  assert.deepEqual(body.points.map(point => point.date), ['2026-10-01', '2026-10-02']);
  const expected = Math.round(mean(dayOfReadings().map(r => r.water_level)) * 1000) / 1000;
  assert.equal(body.points[0].average, expected);
  assert.equal(body.points[0].high, 4);
});

test('every roll-up query starts with a station, so no date-only index is needed', async () => {
  raw.push(...dayOfReadings(START), ...dayOfReadings(START, '05BH004'));
  archive.push({ station_id: '08MF005', period: 'daily', date_time: new Date(START - 400 * DAY), water_level: 1 });
  const queries = [];
  const watch = (model, method) => {
    const original = model[method];
    model[method] = (filter, ...rest) => { queries.push({ method, filter }); return original.call(model, filter, ...rest); };
    return () => { model[method] = original; };
  };
  // The fake model has no aggregation, so the monthly stage's pipeline is recorded and answered here.
  StationArchive.aggregate = pipeline => {
    queries.push({ method: 'aggregate', filter: pipeline[0].$match });
    return { cursor: () => (async function* () {})() };
  };
  const restore = [watch(StationData, 'find'), watch(StationData, 'deleteMany'), watch(StationArchive, 'find'), watch(StationArchive, 'deleteMany')];
  try {
    await rollupRawToHourly(new Date(START + DAY));
    await rollupHourlyToDaily(new Date(START + DAY));
    await rollupDailyToMonthly(new Date(START));
  } finally {
    restore.forEach(undo => undo());
    delete StationArchive.aggregate;
  }
  assert.ok(queries.length >= 6);
  for (const { method, filter } of queries) assert.equal(typeof filter.station_id, 'string', `${method} ${JSON.stringify(filter)}`);
  assert.equal(archive.some(figure => figure.period === 'daily' && figure.date_time < new Date(START)), false, 'old days deleted after their month is written');
});

const callHistory = (id, query) => new Promise(resolve => {
  const { getWaterHistory } = require('../controllers/historyController');
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { resolve({ status: this.statusCode, body }); }
  };
  getWaterHistory({ params: { id }, query }, res);
});

test('water history rejects rollover calendar dates and non-string date inputs', async () => {
  for (const query of [
    { interval: 'month', from: '2026-02-31', to: '2026-03-10' },
    { interval: 'month', from: '2026-02-01', to: '2026-02-29' },
    { interval: 'month', from: '2026-04-31', to: '2026-05-01' },
    { interval: 'month', from: ['2026-01-01'], to: '2026-03-01' }
  ]) {
    const res = await callHistory('08MF091', query);
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(query)}`);
  }

  const leap = await callHistory('08MF091', { interval: 'month', from: '2024-02-29', to: '2024-03-01' });
  assert.equal(leap.status, 200);
  assert.equal(leap.body.from, '2024-02-29');
  assert.equal(leap.body.to, '2024-03-01');
});

test('water history computes monthly, yearly and seasonal summaries and queries monthly archives in parallel', async () => {
  const stationId = '08MF092';
  archive.push(
    { station_id: stationId, period: 'monthly', date_time: new Date('2024-01-01T00:00:00.000Z'), water_level: 2.0, water_level_min: 1.5, water_level_max: 2.5, sample_count: 31 },
    { station_id: stationId, period: 'monthly', date_time: new Date('2024-06-01T00:00:00.000Z'), water_level: 5.0, water_level_min: 4.0, water_level_max: 6.2, sample_count: 30 },
    { station_id: stationId, period: 'monthly', date_time: new Date('2025-01-01T00:00:00.000Z'), water_level: 3.0, water_level_min: 2.2, water_level_max: 3.6, sample_count: 31 },
    { station_id: stationId, period: 'monthly', date_time: new Date('2025-06-01T00:00:00.000Z'), water_level: 4.0, water_level_min: 3.5, water_level_max: 4.8, sample_count: 30 },
    // Daily points fill in 2025-07 which has no monthly archive row yet.
    { station_id: stationId, period: 'daily', date_time: new Date('2025-07-01T00:00:00.000Z'), water_level: 3.0, water_level_min: 2.8, water_level_max: 3.4, sample_count: 288 },
    { station_id: stationId, period: 'daily', date_time: new Date('2025-07-02T00:00:00.000Z'), water_level: 5.0, water_level_min: 4.2, water_level_max: 5.4, sample_count: 288 }
  );

  // Hold the daily query open until the monthly query has also been dispatched: proves Promise.all parallelism.
  const originalFind = StationArchive.find;
  let releaseDaily;
  const dailyGate = new Promise(resolve => { releaseDaily = resolve; });
  let monthlySeenBeforeDailyResolved = false;
  let dailyResolved = false;
  StationArchive.find = (filter) => {
    const base = originalFind(filter);
    if (filter.period === 'monthly') {
      if (!dailyResolved) monthlySeenBeforeDailyResolved = true;
      releaseDaily();
      return base;
    }
    if (filter.period === 'daily') {
      return {
        lean: async () => {
          await dailyGate;
          dailyResolved = true;
          return base.lean();
        }
      };
    }
    return base;
  };

  let monthlyRes;
  try {
    monthlyRes = await callHistory(stationId, { metric: 'water_level', interval: 'month', from: '2024-01-01', to: '2025-07-31' });
  } finally {
    StationArchive.find = originalFind;
  }

  assert.equal(monthlySeenBeforeDailyResolved, true, 'monthly archive query starts in parallel with daily query');
  assert.equal(monthlyRes.status, 200);
  assert.deepEqual(monthlyRes.body.coverage, { earliest: '2024-01-01', latest: '2025-07-02' });
  assert.deepEqual(monthlyRes.body.points.map(p => [p.date, p.average, p.low, p.high, p.count]), [
    ['2024-01-01', 2, 1.5, 2.5, 31],
    ['2024-06-01', 5, 4, 6.2, 30],
    ['2025-01-01', 3, 2.2, 3.6, 31],
    ['2025-06-01', 4, 3.5, 4.8, 30],
    ['2025-07-01', 4, 2.8, 5.4, 2]
  ]);
  assert.deepEqual(monthlyRes.body.summary, {
    average: 3.6,
    low: 1.5,
    lowDate: '2024-01-01',
    high: 6.2,
    highDate: '2024-06-01'
  });

  const seasonalRes = await callHistory(stationId, { metric: 'water_level', interval: 'season', from: '2024-01-01', to: '2025-07-31' });
  assert.equal(seasonalRes.status, 200);
  assert.deepEqual(seasonalRes.body.points, [
    { month: 1, average: 2.5, low: 2, high: 3, lowYear: 2024, highYear: 2025, count: 2 },
    { month: 6, average: 4.5, low: 4, high: 5, lowYear: 2025, highYear: 2024, count: 2 },
    { month: 7, average: 4, low: 4, high: 4, lowYear: 2025, highYear: 2025, count: 1 }
  ]);
  assert.deepEqual(seasonalRes.body.recent.map(p => p.date), ['2025-01-01', '2025-06-01', '2025-07-01']);

  const yearlyRes = await callHistory(stationId, { metric: 'water_level', interval: 'year', from: '2024-01-01', to: '2025-07-31' });
  assert.equal(yearlyRes.status, 200);
  assert.deepEqual(yearlyRes.body.points, [
    { date: '2024-01-01', average: 3.5, low: 1.5, high: 6.2, count: 2 },
    { date: '2025-01-01', average: 3.667, low: 2.2, high: 5.4, count: 3 }
  ]);
});

test('concurrent cold water history requests share one singleflight query batch', async () => {
  const stationId = '08MF093';
  archive.push({ station_id: stationId, period: 'monthly', date_time: new Date('2025-01-01T00:00:00.000Z'), water_level: 3.25, water_level_min: 2.9, water_level_max: 3.7, sample_count: 31 });

  const originalFind = StationArchive.find;
  let monthlyQueries = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  StationArchive.find = (filter) => {
    const base = originalFind(filter);
    if (filter.period === 'monthly') {
      monthlyQueries++;
      return {
        lean: async () => {
          await gate;
          return base.lean();
        }
      };
    }
    return base;
  };

  try {
    const pending = Promise.all(
      Array.from({ length: 5 }, () => callHistory(stationId, { metric: 'water_level', interval: 'month', from: '2025-01-01', to: '2025-01-31' }))
    );
    release();
    const responses = await pending;
    assert.equal(monthlyQueries, 1, 'all concurrent callers share one in-flight query batch');
    for (const response of responses) {
      assert.equal(response.status, 200);
      assert.equal(response.body.points.length, 1);
      assert.equal(response.body.points[0].average, 3.25);
    }
  } finally {
    StationArchive.find = originalFind;
  }
});

test('water history serves pre-encoded gzipped responses with ETag and 304 fast-path over HTTP', async () => {
  const stationId = '08MF094';
  for (let year = 2020; year <= 2024; year++) {
    for (let month = 0; month < 12; month++) {
      archive.push({
        station_id: stationId,
        period: 'monthly',
        date_time: new Date(Date.UTC(year, month, 1)),
        water_level: 2 + month * 0.25,
        water_level_min: 1.5 + month * 0.2,
        water_level_max: 2.5 + month * 0.3,
        sample_count: 30
      });
    }
  }

  const { getWaterHistory } = require('../controllers/historyController');
  const app = express();
  app.use(compression());
  app.get('/details/water-history/:id', getWaterHistory);
  const server = await serve(app);

  const rawGet = (path, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request(server.base + path, { method: 'GET', headers }, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });

  try {
    const path = `/details/water-history/${stationId}?metric=water_level&interval=month&from=2020-01-01&to=2024-12-31`;
    const first = await rawGet(path, { 'Accept-Encoding': 'gzip' });
    assert.equal(first.status, 200);
    assert.equal(first.headers['content-encoding'], 'gzip');
    assert.match(first.headers['content-type'], /^application\/json/);
    assert.ok(first.headers.etag, 'response includes ETag');
    assert.match(first.headers.vary || '', /Accept-Encoding/i);
    const parsed = JSON.parse(gunzipSync(first.buf).toString('utf8'));
    assert.equal(parsed.points.length, 60);

    const notModified = await rawGet(path, { 'Accept-Encoding': 'gzip', 'If-None-Match': first.headers.etag });
    assert.equal(notModified.status, 304);
    assert.equal(notModified.buf.length, 0);
  } finally {
    await server.close();
  }
});

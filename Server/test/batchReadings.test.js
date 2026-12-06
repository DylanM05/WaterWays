// Batch latest readings: singleflight deduplication, parallel lastReported/trends, single-pass trends, and cache-churn protection.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const StationCoordinates = require('../models/StationCoordinates');
const StationData = require('../models/StationData');
const StationArchive = require('../models/StationArchive');
const { fakeModel, serve } = require('./helpers');

const HOUR_MS = 60 * 60 * 1000;
let api;

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function wrapQueryWithDelay(query, ms, onRun) {
  const originalThen = query.then.bind(query);
  query.then = (resolve, reject) => {
    if (onRun) onRun();
    return delay(ms).then(() => originalThen(resolve, reject));
  };
  return query;
}

before(async () => {
  console.error = () => {};
  fakeModel(StationCoordinates, [
    { stationName: 'BOW RIVER AT BANFF', station_id: '05BB001', province: 'AB' },
    { stationName: 'BOW RIVER AT CALGARY', station_id: '05BH004', province: 'AB' },
    { stationName: 'OLDMAN RIVER NEAR BROCKET', station_id: '05AA024', province: 'AB' }
  ]);
  fakeModel(StationData, []);
  fakeModel(StationArchive, []);

  const app = express();
  app.use('/details', require('../routes/DetailsRoute'));
  api = await serve(app);
});

after(() => api.close());

test('concurrent batch requests deduplicate in-flight latest, lastReported, and trend queries', async () => {
  const now = Date.now();
  const baseHour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const reportingReadings = Array.from({ length: 26 }, (_, index) => ({
    station_id: '05SF001',
    date_time: new Date(baseHour - (25 - index) * HOUR_MS),
    water_level: 1 + index * 0.01,
    discharge: 50 + index
  }));
  fakeModel(StationData, reportingReadings);
  fakeModel(StationArchive, [
    { station_id: '05SF002', period: 'daily', date_time: new Date('2026-09-15T00:00:00Z') }
  ]);

  let latestQueries = 0;
  let trendQueries = 0;
  let archiveQueries = 0;

  const originalFind = StationData.find;
  const originalFindOne = StationArchive.findOne;
  StationData.find = (filter) => {
    const query = originalFind(filter);
    const originalLimit = query.limit.bind(query);
    let capturedLimit = null;
    query.limit = (count) => {
      capturedLimit = count;
      return originalLimit(count);
    };
    return wrapQueryWithDelay(query, 15, () => {
      if (capturedLimit === 144) latestQueries++;
      if (capturedLimit === 320) trendQueries++;
    });
  };
  StationArchive.findOne = (filter) => wrapQueryWithDelay(originalFindOne(filter), 15, () => {
    archiveQueries++;
  });

  try {
    const responses = await Promise.all(
      Array.from({ length: 20 }, () =>
        api.request('/details/latest-water-data?ids=05SF001,05SF002&includeLastReported=true&includeTrend=true')
      )
    );
    for (const res of responses) {
      assert.equal(res.status, 200);
      assert.equal(res.body.readings['05SF001'].water_level, 1.25);
      assert.equal(res.body.lastReported['05SF002'], '2026-09-15');
      assert.equal(res.body.trends['05SF001'].change.water_level, 0.24);
      assert.equal(res.body.trends['05SF001'].change.discharge, 24);
    }
    // 2 stations in latest lookup (1 each), 1 reporting station in trend, and 2 tiers (hourly miss + daily hit) for 05SF002.
    assert.equal(latestQueries, 2, 'concurrent callers share one latest query per station');
    assert.equal(trendQueries, 1, 'concurrent callers share one trend query per station');
    assert.equal(archiveQueries, 2, 'concurrent callers share one archive lookup sequence per silent station');
  } finally {
    StationData.find = originalFind;
    StationArchive.findOne = originalFindOne;
  }
});

test('failed in-flight queries clear singleflight state so subsequent requests can succeed', async () => {
  const now = Date.now();
  fakeModel(StationData, [
    { station_id: '05ERR01', date_time: new Date(now), water_level: 2.5, discharge: 75 }
  ]);

  const originalFind = StationData.find;
  let attempts = 0;
  StationData.find = (filter) => {
    attempts++;
    if (attempts === 1) {
      const chain = {
        sort: () => chain,
        limit: () => chain,
        select: () => chain,
        lean: () => Promise.reject(new Error('transient db failure'))
      };
      return chain;
    }
    return originalFind(filter);
  };

  try {
    const failed = await api.request('/details/latest-water-data/05ERR01');
    assert.equal(failed.status, 500);

    const recovered = await api.request('/details/latest-water-data/05ERR01');
    assert.equal(recovered.status, 200);
    assert.equal(recovered.body.water_level, 2.5);
  } finally {
    StationData.find = originalFind;
  }
});

test('batch endpoint runs lastReported and trend lookups in parallel', async () => {
  const now = Date.now();
  const baseHour = Math.floor(now / HOUR_MS) * HOUR_MS;
  fakeModel(StationData, Array.from({ length: 4 }, (_, index) => ({
    station_id: '05PAR01',
    date_time: new Date(baseHour - (3 - index) * HOUR_MS),
    water_level: 3.0 + index * 0.1,
    discharge: 120 + index
  })));
  fakeModel(StationArchive, [
    { station_id: '05PAR02', period: 'hourly', date_time: new Date('2026-10-01T12:00:00Z') }
  ]);

  let archiveInFlight = false;
  let trendStartedWhileArchiveInFlight = false;

  const originalFind = StationData.find;
  const originalFindOne = StationArchive.findOne;

  StationArchive.findOne = (filter) => {
    const query = originalFindOne(filter);
    const originalThen = query.then.bind(query);
    query.then = (resolve, reject) => {
      archiveInFlight = true;
      return delay(40).then(() => {
        archiveInFlight = false;
        return originalThen(resolve, reject);
      });
    };
    return query;
  };

  StationData.find = (filter) => {
    const query = originalFind(filter);
    const originalLimit = query.limit.bind(query);
    let capturedLimit = null;
    query.limit = (count) => {
      capturedLimit = count;
      return originalLimit(count);
    };
    const originalThen = query.then.bind(query);
    query.then = (resolve, reject) => {
      if (capturedLimit === 320 && archiveInFlight) {
        trendStartedWhileArchiveInFlight = true;
      }
      return delay(capturedLimit === 320 ? 40 : 0).then(() => originalThen(resolve, reject));
    };
    return query;
  };

  try {
    const res = await api.request('/details/latest-water-data?ids=05PAR01,05PAR02&includeLastReported=true&includeTrend=true');
    assert.equal(res.status, 200);
    assert.equal(res.body.lastReported['05PAR02'], '2026-10-01');
    assert.ok(res.body.trends['05PAR01']);
    assert.equal(trendStartedWhileArchiveInFlight, true, 'findTrend must run concurrently with lastReportedDate');
  } finally {
    StationData.find = originalFind;
    StationArchive.findOne = originalFindOne;
  }
});

test('single-pass trend handles zero values, sparse nulls, 24h cutoff, and 20h span threshold accurately', async () => {
  const baseHour = Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
  const readings = [
    // Outside 24h window (25h ago): must be excluded from both hourly buckets and 24h change.
    { station_id: '05SP001', date_time: new Date(baseHour - 25 * HOUR_MS), water_level: 9.99, discharge: 999 },
    // Exactly at 24h cutoff: water_level is 0 (falsy numeric value), discharge is null.
    { station_id: '05SP001', date_time: new Date(baseHour - 24 * HOUR_MS), water_level: 0, discharge: null },
    // Same hour, 30 min later: water_level 0.2 -> hour mean is 0.1; discharge null -> hour discharge is null.
    { station_id: '05SP001', date_time: new Date(baseHour - 24 * HOUR_MS + 30 * 60 * 1000), water_level: 0.2, discharge: null },
    // 10h ago: discharge starts here (span to newest is 10h < 20h, so discharge change must be null).
    { station_id: '05SP001', date_time: new Date(baseHour - 10 * HOUR_MS), water_level: 0.5, discharge: 10 },
    // Newest reading: water_level spans 24h (0 -> 1.234 = +1.234), discharge spans 10h (< 20h -> null).
    { station_id: '05SP001', date_time: new Date(baseHour), water_level: 1.234, discharge: 25 }
  ];
  fakeModel(StationData, readings);

  const res = await api.request('/details/latest-water-data?ids=05SP001&includeTrend=true');
  assert.equal(res.status, 200);
  const trend = res.body.trends['05SP001'];
  assert.deepEqual(trend.change, { water_level: 1.234, discharge: null });
  assert.equal(trend.hourly.length, 3);
  assert.equal(trend.hourly[0].water_level, 0.1);
  assert.equal(trend.hourly[0].discharge, null);
  assert.equal(trend.hourly[1].water_level, 0.5);
  assert.equal(trend.hourly[1].discharge, 10);
  assert.equal(trend.hourly[2].water_level, 1.234);
  assert.equal(trend.hourly[2].discharge, 25);
  assert.ok(trend.hourly[0].date_time < trend.hourly[1].date_time && trend.hourly[1].date_time < trend.hourly[2].date_time);
});

test('missing station IDs do not cache null in latest, lastReported (unlisted), or trend lookups', async () => {
  const now = Date.now();
  fakeModel(StationArchive, []);

  // 1. Unlisted missing station in latest + lastReported: neither caches null.
  let latestLookups = 0;
  let archiveLookups = 0;
  fakeModel(StationData, []);
  const originalFind = StationData.find;
  const originalFindOne = StationArchive.findOne;

  StationData.find = (filter) => { latestLookups++; return originalFind(filter); };
  StationArchive.findOne = (filter) => { archiveLookups++; return originalFindOne(filter); };

  try {
    await api.request('/details/latest-water-data?ids=09RAND1&includeLastReported=true');
    await api.request('/details/latest-water-data?ids=09RAND1&includeLastReported=true');
    assert.equal(latestLookups, 2, 'missing latest reading is not cached');
    assert.equal(archiveLookups, 6, 'missing lastReported for unlisted ID is not cached');
  } finally {
    StationData.find = originalFind;
    StationArchive.findOne = originalFindOne;
  }

  // 2. Trend returning null (no readings during trend query) does not cache null.
  let trendLookups = 0;
  let returnEmptyTrend = true;
  const stationDataDocs = [
    { station_id: '05NUL01', date_time: new Date(now - 24 * HOUR_MS), water_level: 2.0, discharge: 80 },
    { station_id: '05NUL01', date_time: new Date(now), water_level: 2.5, discharge: 90 }
  ];
  fakeModel(StationData, stationDataDocs);
  const baseFind = StationData.find;
  StationData.find = (filter) => {
    const query = baseFind(filter);
    const originalLimit = query.limit.bind(query);
    query.limit = (count) => {
      if (count === 320) {
        trendLookups++;
        if (returnEmptyTrend) {
          const empty = {
            sort: () => empty,
            limit: () => empty,
            select: () => empty,
            lean: async () => []
          };
          return empty;
        }
      }
      return originalLimit(count);
    };
    return query;
  };

  try {
    const first = await api.request('/details/latest-water-data?ids=05NUL01&includeTrend=true');
    assert.equal(first.status, 200);
    assert.deepEqual(first.body.trends, {}, 'empty trend is omitted');
    assert.equal(trendLookups, 1);

    // If null had been cached, this second request would skip the DB and still return {}.
    returnEmptyTrend = false;
    const second = await api.request('/details/latest-water-data?ids=05NUL01&includeTrend=true');
    assert.equal(second.status, 200);
    assert.equal(trendLookups, 2, 'null trend was not cached, so the station is queried again');
    assert.equal(second.body.trends['05NUL01'].change.water_level, 0.5);
  } finally {
    StationData.find = baseFind;
  }
});

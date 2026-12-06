// Search controller caching, singleflight deduplication, lean/projection queries, ETag/compression, and safety.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const zlib = require('node:zlib');
const express = require('express');
const compression = require('compression');
const StationCoordinates = require('../models/StationCoordinates');
const { resetSearchCache } = require('../controllers/searchController');
const { fakeModel, serve } = require('./helpers');

let api;
let baseFind;
let originalConsoleError;

const STATIONS = [
  { stationName: 'FRASER RIVER AT HOPE', station_id: '08MF005', province: 'BC', latitude: '49.38', longitude: '-121.45' },
  { stationName: 'FRASER RIVER NEAR MARGUERITE', station_id: '08MC018', province: 'BC', latitude: '52.53', longitude: '-122.44' },
  { stationName: 'RED RIVER AT EMERSON', station_id: '05OC001', province: 'MB', latitude: '49.00', longitude: '-97.21' },
  { stationName: 'RED RIVER NEAR NORTH BAY', station_id: '02DD999', province: 'ON', latitude: '46.31', longitude: '-79.46' },
  { stationName: 'CONSTRUCTOR AT BRIDGE', station_id: '01PP001', province: '__proto__', latitude: '45.00', longitude: '-65.00' },
  { stationName: 'TOSTRING NEAR FALLS', station_id: '01PP002', province: 'constructor', latitude: '45.10', longitude: '-65.10' },
  ...Array.from({ length: 30 }, (_, index) => ({
    stationName: `COLUMBIA RIVER AT REACH ${String(index + 1).padStart(2, '0')} HYDROLOGICAL MONITORING SITE`,
    station_id: `08ND${String(index + 1).padStart(3, '0')}`,
    province: index < 15 ? 'BC' : 'AB',
    latitude: '50.00',
    longitude: '-118.00'
  }))
];

function rawRequest(base, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(base + path, { method: 'GET', headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        buffer: Buffer.concat(chunks)
      }));
    });
    req.on('error', reject);
    req.end();
  });
}

before(async () => {
  originalConsoleError = console.error;
  console.error = () => {};
  fakeModel(StationCoordinates, STATIONS);
  baseFind = StationCoordinates.find;

  const app = express();
  app.use(compression());
  app.use('/search', require('../routes/SearchRoute'));
  api = await serve(app);
});

beforeEach(() => {
  StationCoordinates.find = baseFind;
  resetSearchCache();
});

after(async () => {
  console.error = originalConsoleError;
  await api.close();
});

test('singleflight coalesces concurrent identical queries and caches subsequent hits', async () => {
  let lookups = 0;
  let releaseQuery;
  const gate = new Promise(resolve => { releaseQuery = resolve; });

  StationCoordinates.find = (...args) => {
    lookups++;
    const query = baseFind(...args);
    const then = query.then.bind(query);
    query.then = (resolve, reject) => gate.then(() => then(resolve, reject));
    return query;
  };

  const pendingRivers = Promise.all([
    api.request('/search/search-all-rivers?query=fraser'),
    api.request('/search/search-all-rivers?query=FRASER'),
    api.request('/search/search-all-rivers?query=%20Fraser%20')
  ]);
  // Give all three HTTP requests time to reach the controller before releasing the DB query.
  await new Promise(resolve => setTimeout(resolve, 25));
  releaseQuery();

  const responses = await pendingRivers;
  assert.equal(lookups, 1, 'concurrent requests share a single DB lookup');
  for (const response of responses) {
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, [{ stationName: 'FRASER RIVER', station_id: '08MF005', province: 'BC' }]);
  }

  // Subsequent warm hit does not touch the DB.
  const cached = await api.request('/search/search-all-rivers?query=fraser');
  assert.equal(cached.status, 200);
  assert.deepEqual(cached.body, [{ stationName: 'FRASER RIVER', station_id: '08MF005', province: 'BC' }]);
  assert.equal(lookups, 1, 'warm cache hit avoids repeated DB queries');

  // Station search uses a separate cache namespace (`s:` vs `r:`).
  const stations = await api.request('/search/search?query=fraser');
  assert.equal(stations.status, 200);
  assert.equal(stations.body.length, 2);
  assert.equal(lookups, 2, 'station search has its own cache key');

  const stationsCached = await api.request('/search/search?query=FRASER');
  assert.equal(stationsCached.status, 200);
  assert.equal(stationsCached.body.length, 2);
  assert.equal(lookups, 2, 'station search cache hit avoids DB lookup');
});

test('searchStationByName uses .lean() and searchAllRivers uses .select() + .lean()', async () => {
  const calls = [];
  StationCoordinates.find = (...args) => {
    const record = { filter: args[0], selectArg: null, limitArg: null, leanCalled: false };
    calls.push(record);
    const query = baseFind(...args);
    const origSelect = query.select.bind(query);
    const origLimit = query.limit.bind(query);
    const origLean = query.lean.bind(query);
    query.select = (fields) => { record.selectArg = fields; return origSelect(fields); };
    query.limit = (n) => { record.limitArg = n; return origLimit(n); };
    query.lean = () => { record.leanCalled = true; return origLean(); };
    return query;
  };

  const stationRes = await api.request('/search/search?query=fraser');
  assert.equal(stationRes.status, 200);
  assert.equal(stationRes.body[0].latitude, '49.38');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].leanCalled, true, 'searchStationByName must call .lean()');
  assert.equal(calls[0].limitArg, 20);
  assert.equal(calls[0].selectArg, null);

  const riverRes = await api.request('/search/search-all-rivers?query=fraser');
  assert.equal(riverRes.status, 200);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].leanCalled, true, 'searchAllRivers must call .lean()');
  assert.equal(calls[1].selectArg, 'stationName station_id province');
  assert.equal(calls[1].limitArg, 100);
});

test('regex metacharacters are escaped and queries are capped at 100 characters', async () => {
  const filters = [];
  StationCoordinates.find = (filter) => {
    filters.push(filter);
    return baseFind(filter);
  };

  const tricky = '(a+)+$[.*]?';
  const regexRes = await api.request(`/search/search?query=${encodeURIComponent(tricky)}`);
  assert.equal(regexRes.status, 200);
  assert.deepEqual(regexRes.body, []);
  assert.equal(filters[0].stationName instanceof RegExp, true);
  assert.equal(filters[0].stationName.test(tricky), true);
  assert.equal(filters[0].stationName.test('aaaa'), false);

  const longQuery = 'a'.repeat(150);
  await api.request(`/search/search-all-rivers?query=${longQuery}`);
  assert.equal(filters[1].stationName.source.length, 100);
});

test('Map grouping handles Object.prototype keys safely without collisions', async () => {
  const protoRes = await api.request('/search/search-all-rivers?query=constructor');
  assert.equal(protoRes.status, 200);
  assert.deepEqual(protoRes.body, [{
    stationName: 'CONSTRUCTOR',
    station_id: '01PP001',
    province: '__proto__'
  }]);

  const toStringRes = await api.request('/search/search-all-rivers?query=tostring');
  assert.equal(toStringRes.status, 200);
  assert.deepEqual(toStringRes.body, [{
    stationName: 'TOSTRING',
    station_id: '01PP002',
    province: 'constructor'
  }]);
});

test('ETag 304 fast-path and pre-compressed brotli/gzip responses work cleanly', async () => {
  const first = await rawRequest(api.base, '/search/search?query=columbia', { 'Accept-Encoding': 'identity' });
  assert.equal(first.status, 200);
  assert.match(first.headers['content-type'], /^application\/json/i);
  assert.equal(first.headers['cache-control'], 'public, max-age=3600');
  assert.ok(first.headers.etag, 'response includes ETag');
  assert.ok(first.buffer.length >= 1024, 'fixture payload exceeds compression threshold');
  const parsed = JSON.parse(first.buffer.toString('utf8'));
  assert.equal(parsed.length, 20);

  const revalidated = await rawRequest(api.base, '/search/search?query=columbia', {
    'If-None-Match': first.headers.etag
  });
  assert.equal(revalidated.status, 304);
  assert.equal(revalidated.buffer.length, 0);
  assert.equal(revalidated.headers['cache-control'], 'public, max-age=3600');

  const gzipped = await rawRequest(api.base, '/search/search?query=columbia', { 'Accept-Encoding': 'gzip' });
  assert.equal(gzipped.status, 200);
  assert.equal(gzipped.headers['content-encoding'], 'gzip');
  assert.match(gzipped.headers.vary || '', /Accept-Encoding/i);
  assert.deepEqual(JSON.parse(zlib.gunzipSync(gzipped.buffer).toString('utf8')), parsed);

  const brotli = await rawRequest(api.base, '/search/search?query=columbia', { 'Accept-Encoding': 'br, gzip' });
  assert.equal(brotli.status, 200);
  assert.equal(brotli.headers['content-encoding'], 'br');
  assert.deepEqual(JSON.parse(zlib.brotliDecompressSync(brotli.buffer).toString('utf8')), parsed);
});

test('failed queries are not cached and subsequent requests recover', async () => {
  let failNext = true;
  StationCoordinates.find = (...args) => {
    if (failNext) {
      failNext = false;
      throw new Error('temporary database error');
    }
    return baseFind(...args);
  };

  const failed = await api.request('/search/search?query=fraser');
  assert.equal(failed.status, 500);
  assert.deepEqual(failed.body, { error: 'An error occurred while searching' });
  assert.equal(failed.headers['cache-control'], undefined);

  const recovered = await api.request('/search/search?query=fraser');
  assert.equal(recovered.status, 200);
  assert.equal(recovered.body.length, 2);
});

test('missing or blank queries keep exact status codes and responses', async () => {
  const missingStation = await api.request('/search/search');
  assert.equal(missingStation.status, 400);
  assert.deepEqual(missingStation.body, { error: 'query is required' });

  const blankStation = await api.request('/search/search?query=%20%20');
  assert.equal(blankStation.status, 200);
  assert.deepEqual(blankStation.body, []);
});

test('bounded cache serves cleanly past maxKeys without failing requests', async () => {
  for (let i = 0; i < 510; i++) {
    const res = await api.request(`/search/search-all-rivers?query=nomatch_${i}`);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, []);
  }
});

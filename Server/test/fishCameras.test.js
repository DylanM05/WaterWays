const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const StationCoordinates = require('../models/StationCoordinates');
const { fishCamerasFor } = require('../utilities/fishCameras');
const { fakeModel, serve } = require('./helpers');

const clarksburg = {
  station_id: '02FB009', stationName: 'BEAVER RIVER NEAR CLARKSBURG', province: 'ON',
  latitude: '44.51972222222222', longitude: '-80.46777777777778'
};

test('station details and river lists agree, including for a different Beaver River', async t => {
  fakeModel(StationCoordinates, [
    clarksburg,
    { station_id: '02EC011', stationName: 'BEAVER RIVER NEAR BEAVERTON', province: 'ON' }
  ]);
  const app = express();
  app.use('/details', require('../routes/DetailsRoute'));
  const api = await serve(app);
  t.after(() => api.close());

  const { body } = await api.request('/details/coordinates/02fb009');
  assert.equal(body.stationName, clarksburg.stationName);
  assert.deepEqual(body.fishCameras, [{
    station: '02FB009', province: 'ON', river: 'Beaver River', kind: 'fish',
    latitude: 44.561327, longitude: -80.451492,
    name: 'Thornbury Fishway', format: 'Seasonal stream',
    url: 'https://www.biotactic.com/bravo-node-10/', distanceKm: 4.8
  }]);
  const rivers = await api.request('/details/rivers/on');
  const beaver = rivers.body['BEAVER RIVER'];
  assert.deepEqual(beaver.find(s => s.station_id === '02FB009').fishCameras, body.fishCameras);
  assert.deepEqual(beaver.find(s => s.station_id === '02EC011').fishCameras, []);
  assert.deepEqual((await api.request('/details/coordinates/02EC011')).body.fishCameras, []);
  assert.equal((await api.request('/details/coordinates/02GA048')).status, 404);
});

test('camera links distinguish stream formats and recordings and use the gauge location', () => {
  for (const [station_id, latitude, longitude, format, km] of [
    ['02GA048', 43.41278, -80.41694, 'Live stream', 2],
    ['09AB001', 60.74444, -135.06389, 'Summer stream', 5.8],
    ['02HD012', 43.99083, -78.32806, 'Fish passage clips', 3.6],
    ['02FC001', 44.45639, -81.32639, 'Archived footage', 5.3]
  ]) {
    const [camera] = fishCamerasFor({ station_id, latitude, longitude });
    assert.equal(new URL(camera.url).protocol, 'https:');
    assert.equal(camera.format, format);
    assert.equal(camera.distanceKm, km);
  }
  assert.equal(fishCamerasFor({ ...clarksburg, latitude: 44.561327, longitude: -80.451492 })[0].distanceKm, 0);
});

test('missing or invalid coordinates leave a usable camera link without a distance', () => {
  for (const value of [null, undefined, '', ' ', '45x', NaN, Infinity, 181, -181]) {
    for (const field of ['latitude', 'longitude']) {
      const [camera] = fishCamerasFor({ ...clarksburg, [field]: value });
      assert.equal(camera.distanceKm, null);
      assert.equal(camera.name, 'Thornbury Fishway');
    }
  }
});

test('public camera map includes all curated sites, even those without a matching gauge', async t => {
  const app = express();
  app.use('/details', require('../routes/DetailsRoute'));
  const api = await serve(app);
  t.after(() => api.close());

  const { body, status } = await api.request('/details/cameras');
  assert.equal(status, 200);
  assert.equal(body.filter(site => site.kind === 'fish').length, 13);
  assert.equal(body.filter(site => site.kind === 'river').length, 5);
  assert.equal(new Set(body.map(site => site.url)).size, 18);
  assert.deepEqual(body.filter(site => !site.station).map(site => site.name), ['Little Campbell River', 'Boiestown']);
  assert.deepEqual(fishCamerasFor({ station_id: null }), []);
  for (const site of body) {
    assert.ok(site.name && site.format && site.river && site.province);
    assert.ok(Number.isFinite(site.latitude) && Math.abs(site.latitude) <= 90);
    assert.ok(Number.isFinite(site.longitude) && Math.abs(site.longitude) <= 180);
    assert.equal(new URL(site.url).protocol, 'https:');
    if (site.station) {
      const matches = fishCamerasFor({ station_id: site.station });
      assert.deepEqual(matches.find(camera => camera.url === site.url), { ...site, distanceKm: null });
    }
  }
});

test('station maps can show two cameras, colocated cameras and area-only pins', () => {
  const doon = fishCamerasFor({ station_id: '02GA048', latitude: 43.41278, longitude: -80.41694 });
  assert.deepEqual(doon.map(site => [site.name, site.distanceKm]), [['Doon South', 2], ['Mannheim Weir', 0]]);
  const [whitby] = fishCamerasFor({ station_id: '02HC018', latitude: 43.875278, longitude: -78.960278 });
  assert.equal(whitby.kind, 'river');
  assert.equal(whitby.distanceKm, 0);
  const [adams] = fishCamerasFor({ station_id: '08LD001', latitude: 50.9375, longitude: -119.6561 });
  assert.equal(adams.approximate, true);
  assert.equal(adams.distanceKm, null);
  const [bigFalls] = fishCamerasFor({ station_id: '02YS005', latitude: 48.6625, longitude: -54.015 });
  assert.equal(bigFalls.distanceKm, 18);
});

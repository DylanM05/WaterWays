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

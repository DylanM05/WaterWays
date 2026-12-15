const { test } = require('node:test');
const assert = require('node:assert/strict');
const { splitStationName } = require('../utilities/riverNames');
const { formatDate, formatDateTime, formatTime } = require('../utilities/dateFormat');
const { cleanReadings, plausibleDischarge, plausibleLevel } = require('../utilities/waterQuality');
const { boundedCache } = require('../utilities/boundedCache');
const { encodeJson, sendEncoded } = require('../utilities/responseCache');
const express = require('express');
const { serve } = require('./helpers');

test('splits station names into the waterbody and the station\'s place on it', () => {
  const cases = {
    'LITTLE QUALICUM RIVER NEAR QUALICUM BEACH': ['LITTLE QUALICUM RIVER', 'NEAR QUALICUM BEACH'],
    'CHURCHILL RIVER 6.15 KMS BELOW LOWER MUSKRAT FALLS': ['CHURCHILL RIVER', '6.15 KMS BELOW LOWER MUSKRAT FALLS'],
    'BURNT LAKE DRAIN NORTHWEST OF LUNDAR': ['BURNT LAKE DRAIN', 'NORTHWEST OF LUNDAR'],
    'SUNDOG CR NR KM 30 CANADIAN ZINC ROAD': ['SUNDOG CR', 'NR KM 30 CANADIAN ZINC ROAD'],
    'RICHELIEU (RIVIERE) A LA MARINA DE SAINT-JEAN': ['RICHELIEU (RIVIERE)', 'A LA MARINA DE SAINT-JEAN'],
    'LAKE OF THE PRAIRIES NEAR TOGO': ['LAKE OF THE PRAIRIES', 'NEAR TOGO'],
    'ADAMS LAKE': ['ADAMS LAKE', '']
  };
  for (const [name, [riverName, section]] of Object.entries(cases)) {
    assert.deepEqual(splitStationName(name), { riverName, section }, name);
  }
});

test('keeps words that also belong to waterbody names', () => {
  assert.equal(splitStationName('COME BY CHANCE RIVER NEAR GOOBIES').riverName, 'COME BY CHANCE RIVER');
  assert.equal(splitStationName('ISLE AUX MORTS RIVER BELOW HIGHWAY BRIDGE').riverName, 'ISLE AUX MORTS RIVER');
  assert.equal(splitStationName('TRIBUTARY TO REID BROOK').riverName, 'TRIBUTARY TO REID BROOK');
  assert.equal(splitStationName('KEARL LAKE OUTLET').riverName, 'KEARL LAKE OUTLET');
});

test('handles missing station names', () => {
  assert.deepEqual(splitStationName(null), { riverName: '', section: '' });
});

test('formats Open-Meteo wall-clock times in the format the apps parse', () => {
  assert.equal(formatDateTime('2026-10-28T15:05'), 'October 28th 2026, 3:05:00 pm');
  assert.equal(formatDateTime('2026-01-01T00:00'), 'January 1st 2026, 12:00:00 am');
  assert.equal(formatDateTime('2026-07-12T12:30'), 'July 12th 2026, 12:30:00 pm');
  assert.equal(formatDate('2026-02-22'), 'February 22nd 2026');
  assert.equal(formatDate('2026-03-23'), 'March 23rd 2026');
  assert.equal(formatDate('2026-05-11'), 'May 11th 2026');
  assert.equal(formatDate('2026-05-13'), 'May 13th 2026');
  assert.equal(formatDate('2026-08-31'), 'August 31st 2026');
  assert.equal(formatTime('2026-06-21T04:07'), '4:07 am');
});

test('keeps the time Open-Meteo sent, even in the hour skipped when clocks spring forward', () => {
  // Parsing this as a Date in a Canadian time zone would turn it into 3:00 am.
  assert.equal(formatDateTime('2026-03-08T02:00'), 'March 8th 2026, 2:00:00 am');
});

test('reports unparseable dates the way Moment did', () => {
  assert.equal(formatDate('not a date'), 'Invalid date');
  assert.equal(formatDateTime(undefined), 'Invalid date');
});

test('removes sentinel values and isolated spikes from readings', () => {
  const start = Date.UTC(2026, 9, 1);
  const readings = Array.from({ length: 30 }, (_, index) => ({
    date_time: new Date(start + index * 5 * 60 * 1000),
    water_level: 3 + index * 0.001,
    discharge: 100
  }));
  readings[10].water_level = 99999; // Environment Canada's missing-value marker
  readings[20].water_level = 9.5; // a one-off glitch
  const cleaned = cleanReadings(readings);
  assert.equal(cleaned.length, 30); // discharge is still valid, so no reading is dropped
  assert.equal(cleaned[10].water_level, null);
  assert.equal(cleaned[20].water_level, null);
  assert.equal(cleaned[15].water_level, readings[15].water_level);
});

// The spike filter as first written: a Hampel filter computing both medians for every reading.
function referenceSpikes(values) {
  const median = list => {
    const sorted = [...list].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  };
  const present = values.filter(value => value !== null).sort((a, b) => a - b);
  const at = fraction => present[Math.min(present.length - 1, Math.floor(fraction * (present.length - 1)))];
  const normalRange = present.length ? at(0.99) - at(0.01) : 0;
  return values.map((value, index) => {
    const neighbours = values.slice(Math.max(0, index - 6), index + 7).filter((other, j) => j !== Math.min(index, 6) && other !== null);
    if (value === null || neighbours.length < 4) return false;
    const centre = median(neighbours);
    const spread = median(neighbours.map(neighbour => Math.abs(neighbour - centre)));
    return Math.abs(value - centre) > Math.max(6 * 1.4826 * spread, normalRange, Math.abs(centre) * 0.1, 0.1);
  });
}

test('the spike filter gives exactly the original Hampel filter\'s result on a month of noisy readings', () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const start = Date.UTC(2026, 9, 1);
  const readings = [];
  for (let index = 0; index < 8640; index++) {
    if (random() < 0.01) continue; // gaps
    const daily = Math.sin((index / 288) * 2 * Math.PI);
    let level = 2 + 0.3 * daily + (random() - 0.5) * 0.02 + (index > 4320 ? 0.8 : 0); // with a step change
    let discharge = random() < 0.05 ? null : 40 + 10 * daily + (random() - 0.5);
    if (random() < 0.003) level += (random() < 0.5 ? -1 : 1) * (2 + random() * 5);
    if (random() < 0.003 && discharge !== null) discharge *= 5;
    if (random() < 0.002) level = -99999;
    readings.push({ date_time: new Date(start + index * 5 * 60 * 1000), water_level: Math.round(level * 1000) / 1000, discharge });
  }
  const levels = readings.map(reading => plausibleLevel(reading.water_level));
  const discharges = readings.map(reading => plausibleDischarge(reading.discharge));
  const levelSpikes = referenceSpikes(levels);
  const dischargeSpikes = referenceSpikes(discharges);
  const expected = readings
    .map((reading, index) => ({ ...reading, water_level: levelSpikes[index] ? null : levels[index], discharge: dischargeSpikes[index] ? null : discharges[index] }))
    .filter(reading => reading.water_level !== null || reading.discharge !== null);
  assert.ok(levelSpikes.filter(Boolean).length > 10 && dischargeSpikes.filter(Boolean).length > 5, 'the data has spikes to find');
  assert.deepEqual(cleanReadings(readings), expected);
});

test('a bounded cache keeps its entries under maxKeys and its strings under maxBytes', () => {
  const byCount = boundedCache({ maxKeys: 2 });
  byCount.set('a', 1);
  byCount.set('b', 2);
  assert.equal(byCount.set('c', 3), false, 'full: not stored, no error');
  assert.equal(byCount.set('a', 10), true, 'an existing key is still replaced');
  assert.equal(byCount.get('a'), 10);

  const bySize = boundedCache({ maxKeys: 100, maxBytes: 10 });
  assert.equal(bySize.set('a', 'x'.repeat(6)), true);
  assert.equal(bySize.set('b', 'x'.repeat(6)), false, 'would go past 10 characters');
  assert.equal(bySize.set('a', 'x'.repeat(9)), true, 'replacing counts only the new value');
  assert.equal(bySize.set('a', 'x'.repeat(11)), false);
  assert.equal(bySize.has('a'), false, 'the older value is dropped rather than served in its place');
  bySize.set('c', 'x'.repeat(10));
  bySize.del('c');
  assert.equal(bySize.set('d', 'x'.repeat(10)), true, 'deleting gives the space back');
  bySize.flushAll();
  assert.equal(bySize.set('unicode', 'é'.repeat(6)), false, 'UTF-8 strings count by byte');
  assert.equal(bySize.set('e1', encodeJson({ a: 1 })), true, 'a 7-byte encoded entry fits');
  assert.equal(bySize.set('e2', encodeJson({ b: 2 })), false, 'encoded entries count their bytes');
  bySize.close();
  byCount.close();
});

test('cached() runs one load for concurrent callers and does not store failures', async () => {
  const cache = boundedCache({ maxKeys: 10, stdTTL: 60, useClones: false });
  let loads = 0;
  let fail = true;
  const load = async () => {
    loads++;
    await new Promise(resolve => setImmediate(resolve));
    if (fail) throw new Error('boom');
    return encodeJson({ ok: true });
  };
  try {
    const failed = await Promise.allSettled([cache.cached('k', 60, load), cache.cached('k', 60, load)]);
    assert.deepEqual(failed.map(r => r.status), ['rejected', 'rejected']);
    assert.equal(loads, 1);
    assert.equal(await cache.cached('k', 60, () => undefined), undefined);
    assert.equal(cache.has('k'), false);
    fail = false;
    const [a, b] = await Promise.all([cache.cached('k', 60, load), cache.cached('k', 60, load)]);
    assert.equal(a, b);
    assert.equal(await cache.cached('k', 60, load), a, 'a hit returns the stored entry');
    assert.equal(loads, 2);
  } finally {
    cache.close();
  }
});

test('sendEncoded serves br, gzip, plain JSON and 304 from one encoded entry', async () => {
  const entry = encodeJson({ points: Array.from({ length: 200 }, (_, i) => ({ i, level: i / 10 })) });
  const app = express();
  app.get('/x', (req, res) => sendEncoded(req, res, entry));
  const api = await serve(app);
  try {
    const br = await api.request('/x', { headers: { 'Accept-Encoding': 'br, gzip' } });
    assert.equal(br.headers['content-encoding'], 'br');
    assert.equal(br.body.points.length, 200);
    const gz = await api.request('/x', { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(gz.headers['content-encoding'], 'gzip');
    assert.deepEqual(gz.body, br.body);
    const plain = await api.request('/x', { headers: { 'Accept-Encoding': 'identity' } });
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.deepEqual(plain.body, br.body);
    assert.ok(Buffer.isBuffer(entry.br) && Buffer.isBuffer(entry.gzip), 'compressed bodies are kept on the entry');
    const again = await api.request('/x', { headers: { 'If-None-Match': br.headers.etag } });
    assert.equal(again.status, 304);
  } finally {
    await api.close();
  }
});

const axios = require('axios');
const StationData = require('../models/StationData');
const { plausibleDischarge, plausibleLevel } = require('./waterQuality');

const API_URL = 'https://api.weather.gc.ca/collections/hydrometric-realtime/items';
const PAGE_SIZE = 1000;
const NETWORK_PAGE_SIZE = 10000;
const MAX_PAGES = 200;
const FIELDS = { properties: 'STATION_NUMBER,DATETIME,LEVEL,DISCHARGE', skipGeometry: true };
const GAP_THRESHOLD_MS = 3 * 60 * 60 * 1000;
const MAX_GAP_REQUESTS = 5;

const finite = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function normalizeRealtimeFeature(feature) {
  const p = feature?.properties;
  if (!p?.STATION_NUMBER) return null;
  const date_time = new Date(p.DATETIME);
  if (Number.isNaN(date_time.getTime())) return null;
  return {
    station_id: p.STATION_NUMBER,
    date_time,
    water_level: plausibleLevel(finite(p.LEVEL)),
    discharge: plausibleDischarge(finite(p.DISCHARGE))
  };
}

async function fetchRealtimePages(startDate, endDate, limit, timeout, filters, signal) {
  const records = [];
  const datetime = `${startDate.toISOString()}/${endDate.toISOString()}`;
  for (let offset = 0, pages = 0; pages < MAX_PAGES; pages++) {
    const response = await axios.get(API_URL, {
      params: { ...filters, datetime, limit, offset, f: 'json', ...FIELDS },
      timeout,
      signal
    });
    const features = response.data?.features || [];
    for (const feature of features) {
      const reading = normalizeRealtimeFeature(feature);
      if (reading) records.push(reading);
    }
    if (features.length < limit) return records;
    offset += features.length;
  }
  return records;
}

const fetchRealtimeData = (stationId, startDate, endDate, signal) =>
  fetchRealtimePages(startDate, endDate, PAGE_SIZE, 30000, { STATION_NUMBER: stationId, sortby: 'DATETIME' }, signal);

const fetchRealtimeNetwork = (startDate, endDate) =>
  fetchRealtimePages(startDate, endDate, NETWORK_PAGE_SIZE, 120000);

async function upsertRealtimeData(records) {
  if (!records.length) return { inserted: 0, modified: 0 };
  const ops = records.map(r => ({
    updateOne: { filter: { station_id: r.station_id, date_time: r.date_time }, update: { $set: r }, upsert: true }
  }));
  const result = await StationData.bulkWrite(ops, { ordered: false });
  return { inserted: result.upsertedCount || 0, modified: result.modifiedCount || 0 };
}

async function syncStationRealtime(stationId, lookbackHours = 36, endDate = new Date()) {
  const startDate = new Date(endDate.getTime() - lookbackHours * 3600e3);
  const records = await fetchRealtimeData(stationId, startDate, endDate);
  return { records, ...await upsertRealtimeData(records) };
}

async function fillRecentGaps(stationId, lookbackHours = 30 * 24, endDate = new Date(), { dryRun = false } = {}) {
  const startDate = new Date(endDate.getTime() - lookbackHours * 3600e3);
  const readings = await StationData.find({ station_id: stationId, date_time: { $gte: startDate, $lte: endDate } })
    .select('-_id date_time').sort({ date_time: 1 }).lean();

  const gaps = [];
  let prev = startDate;
  for (const { date_time } of readings) {
    if (date_time - prev > GAP_THRESHOLD_MS) gaps.push({ start: prev, end: date_time });
    prev = date_time;
  }
  if (endDate - prev > GAP_THRESHOLD_MS) gaps.push({ start: prev, end: endDate });

  const result = { gaps, storedCount: readings.length, records: [], inserted: 0, modified: 0 };
  if (!gaps.length || dryRun) return result;

  const ranges = gaps.length > MAX_GAP_REQUESTS ? [{ start: gaps[0].start, end: gaps.at(-1).end }] : gaps;
  for (const range of ranges) result.records.push(...await fetchRealtimeData(stationId, range.start, range.end));
  return { ...result, ...await upsertRealtimeData(result.records) };
}

module.exports = { fetchRealtimeData, fetchRealtimeNetwork, fillRecentGaps, normalizeRealtimeFeature, syncStationRealtime, upsertRealtimeData };

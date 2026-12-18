const axios = require('axios');
const { boundedCache } = require('./boundedCache');
const { distanceKm } = require('./distanceKm');

// GRCA KiWIS series on the same river as each gauge. TW is hourly water
// temperature, WT is turbidity (10-minute at Bridgeport, hourly elsewhere).
const GRCA_SCADA = [106];
const WSC_SODA_GOES = [90, 95];
const monitors = new Map([
  ['02GA016', { name: 'Below Shand', latitude: 43.731203, longitude: -80.340869, turbidity: '16382042', temperature: '16162042' }],
  ['02GA034', { name: 'Bridgeport', latitude: 43.483425, longitude: -80.474983, turbidity: '29848042', temperature: '16155042' }],
  ['02GA048', { name: 'Blair', latitude: 43.384050, longitude: -80.384081, turbidity: '16386042', temperature: '16159042' }],
  ['02GA003', { name: 'Glen Morris', latitude: 43.277452, longitude: -80.347725, turbidity: '16433042', temperature: '16415042' }],
  ['02GB001', { name: 'Brant', latitude: 43.152075, longitude: -80.316894, turbidity: '16411042', temperature: '16393042' }],
  ['02GA015', { name: 'Hanlon', latitude: 43.533692, longitude: -80.252375, turbidity: '16455042', temperature: '16437042' }],
  ['02GB008', { name: 'Mount Vernon', latitude: 43.126257, longitude: -80.38361, temperature: '24412042', temperatureCodes: WSC_SODA_GOES }]
]);

const HOUR = 3600000;
const MAX_AGE = 3 * HOUR;
const cache = boundedCache({ maxKeys: monitors.size * 2 });
const endpoint = 'https://waterdata.grandriver.ca/KiWIS/KiWIS';

function sensorsFor(station) {
  const monitor = monitors.get(station.station_id);
  if (!monitor) return {};
  const sensor = { name: monitor.name, distanceKm: distanceKm(station, monitor) };
  return {
    claritySensor: monitor.turbidity ? sensor : undefined,
    waterTemperatureSensor: monitor.temperature ? sensor : undefined
  };
}

// Take real samples one hour apart, including the same time yesterday. Do not
// interpolate sensor gaps or silently compare readings from different times.
function summarize(rows, now, field, codes, validValue) {
  const values = new Map();
  let latest = -Infinity;
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const [timestamp, value, quality] = row;
    if (!codes.includes(quality) || !Number.isFinite(value) || !validValue(value)) continue;
    if (typeof timestamp !== 'string' || !timestamp.endsWith('Z')) continue;
    const time = Date.parse(timestamp);
    if (!Number.isFinite(time) || time > now || time < now - MAX_AGE - 24 * HOUR) continue;
    values.set(time, value);
    latest = Math.max(latest, time);
  }
  if (now - latest > MAX_AGE) return null;
  return {
    observedAt: new Date(latest).toISOString(),
    [field]: Array.from({ length: 25 }, (_, i) => values.get(latest - (24 - i) * HOUR) ?? null)
  };
}

function summarizeTurbidity(rows, now) {
  return summarize(rows, now, 'hourlyNtu', GRCA_SCADA, ntu => ntu >= 0);
}

function summarizeTemperature(rows, now, codes = GRCA_SCADA) {
  // Allow slight subzero readings. Exclude implausible river temperatures
  // including the -99.x placeholders even if a quality code is missing a flag.
  return summarize(rows, now, 'hourlyCelsius', codes, celsius => celsius >= -2 && celsius <= 50);
}

async function fetchReading(series, summarizeRows) {
  const { data } = await axios.get(endpoint, {
    params: {
      service: 'kisters', type: 'queryServices', datasource: 0, format: 'json',
      request: 'getTimeseriesValues', ts_id: series, period: 'P2D',
      returnfields: 'Timestamp,Value,Quality Code', timezone: 'UTC'
    },
    timeout: 6000, maxContentLength: 256 * 1024
  });
  const result = Array.isArray(data) && data.find(item => item?.ts_id === series);
  if (result?.columns !== 'Timestamp,Value,Quality Code' || !Array.isArray(result.data)) {
    throw new Error('Unexpected GRCA monitoring response');
  }
  return summarizeRows(result.data, Date.now());
}

async function cachedReading(series, summarizeRows) {
  if (!series) return null;
  const reading = await cache.cached(series, 15 * 60, async () => {
    try {
      return await fetchReading(series, summarizeRows);
    } catch (error) {
      // A failing upstream should not receive a new request for every page view.
      cache.set(series, null, 2 * 60);
      throw error;
    }
  });
  if (!reading || Date.now() - Date.parse(reading.observedAt) > MAX_AGE) return null;
  return reading;
}

function clarityReading(stationId) {
  return cachedReading(monitors.get(stationId)?.turbidity, summarizeTurbidity);
}

function waterTemperatureReading(stationId) {
  const monitor = monitors.get(stationId);
  return cachedReading(monitor?.temperature, (rows, now) => summarizeTemperature(rows, now, monitor.temperatureCodes));
}

module.exports = { sensorsFor, clarityReading, waterTemperatureReading, summarizeTurbidity, summarizeTemperature };

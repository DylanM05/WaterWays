const axios = require('axios');
const { boundedCache } = require('./boundedCache');
const { distanceKm } = require('./distanceKm');

// GRCA KiWIS getStationList and getTimeseriesList, parameter WT (NTU).
// Only associate a gauge with a named monitor on the same river. Bridgeport publishes
// 10-minute samples, the others publish hourly values. No inference from flow or rain.
const monitors = new Map([
  ['02GA016', { name: 'Below Shand', series: '16382042', latitude: 43.731203, longitude: -80.340869 }],
  ['02GA034', { name: 'Bridgeport', series: '29848042', latitude: 43.483425, longitude: -80.474983 }],
  ['02GA048', { name: 'Blair', series: '16386042', latitude: 43.384050, longitude: -80.384081 }],
  ['02GA003', { name: 'Glen Morris', series: '16433042', latitude: 43.277452, longitude: -80.347725 }],
  ['02GB001', { name: 'Brant', series: '16411042', latitude: 43.152075, longitude: -80.316894 }],
  ['02GA015', { name: 'Hanlon', series: '16455042', latitude: 43.533692, longitude: -80.252375 }]
]);

const HOUR = 3600000;
const MAX_AGE = 3 * HOUR;
const GRCA_SCADA = 106;
const cache = boundedCache({ maxKeys: monitors.size });
const endpoint = 'https://waterdata.grandriver.ca/KiWIS/KiWIS';

function claritySensorFor(station) {
  const monitor = monitors.get(station.station_id);
  if (!monitor) return undefined;
  return { name: monitor.name, distanceKm: distanceKm(station, monitor) };
}

// Take real samples one hour apart, including the same time yesterday. Do not
// interpolate sensor gaps or silently compare readings from different times.
function summarizeTurbidity(rows, now) {
  const values = new Map();
  let latest = -Infinity;
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const [timestamp, ntu, quality] = row;
    if (quality !== GRCA_SCADA || !Number.isFinite(ntu) || ntu < 0) continue;
    if (typeof timestamp !== 'string' || !timestamp.endsWith('Z')) continue;
    const time = Date.parse(timestamp);
    if (!Number.isFinite(time) || time > now || time < now - MAX_AGE - 24 * HOUR) continue;
    values.set(time, ntu);
    latest = Math.max(latest, time);
  }
  if (now - latest > MAX_AGE) return null;
  return {
    observedAt: new Date(latest).toISOString(),
    hourlyNtu: Array.from({ length: 25 }, (_, i) => values.get(latest - (24 - i) * HOUR) ?? null)
  };
}

async function fetchReading(series) {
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
    throw new Error('Unexpected GRCA turbidity response');
  }
  return summarizeTurbidity(result.data, Date.now());
}

async function clarityReading(stationId) {
  const monitor = monitors.get(stationId);
  if (!monitor) return null;
  const { series } = monitor;
  const reading = await cache.cached(series, 15 * 60, async () => {
    try {
      return await fetchReading(series);
    } catch (error) {
      // A failing upstream should not receive a new request for every page view.
      cache.set(series, null, 2 * 60);
      throw error;
    }
  });
  if (!reading || Date.now() - Date.parse(reading.observedAt) > MAX_AGE) return null;
  return reading;
}

module.exports = { claritySensorFor, clarityReading, summarizeTurbidity };

const axios = require('axios');
const StationCoordinates = require('../models/StationCoordinates');
const StationData = require('../models/StationData');
const StationArchive = require('../models/StationArchive');
const { LruCache, encodeJson, formatUtcTimestamp, isValidStationId, sendEncoded } = require('../utilities/cache');
const { fetchRealtimeData, upsertRealtimeData } = require('../utilities/hydrometricData');
const { cleanReadings } = require('../utilities/waterQuality');
const { splitStationName } = require('../utilities/riverNames');
const { formatDate, formatDateTime, formatTime } = require('../utilities/dateFormat');
const { HOUR_MS, readingsWithHourly } = require('../utilities/rollups');
const { activeAlertFeatures, alertsAt } = require('../utilities/weatherAlerts');
require('dotenv').config();

const cache = new LruCache({ maxEntries: 2500 });
const WEATHER_TTL = 15 * 60;
const RIVERS_TTL = 6 * 60 * 60;
const LATEST_TTL = 2 * 60;
const LAST_REPORTED_TTL = 60 * 60;
const TREND_TTL = 5 * 60;
const WATER_DATA_TTL = 2 * 60;
const COOLDOWN_TTL = 6 * 60 * 60;
const MAX_BATCH_STATIONS = 100;
const COVERAGE_TOLERANCE_MS = 6 * HOUR_MS;
const TREND_WINDOW_MS = 24 * HOUR_MS;
const TREND_MIN_SPAN_MS = 20 * HOUR_MS;
const MAX_ACTIVE_BACKFILLS = 4;
const HOURLY_FORECAST_HOURS = 72;
let activeBackfills = 0;

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const WEATHER_CODES = {
  0: 'Clear sky', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Depositing rime fog',
  51: 'Drizzle: Light intensity', 53: 'Drizzle: Moderate intensity', 55: 'Drizzle: Dense intensity',
  56: 'Freezing Drizzle: Light intensity', 57: 'Freezing Drizzle: Dense intensity',
  61: 'Rain: Slight intensity', 63: 'Rain: Moderate intensity', 65: 'Rain: Heavy intensity',
  66: 'Freezing Rain: Light intensity', 67: 'Freezing Rain: Heavy intensity',
  71: 'Snow fall: Slight intensity', 73: 'Snow fall: Moderate intensity', 75: 'Snow fall: Heavy intensity', 77: 'Snow grains',
  80: 'Rain showers: Slight intensity', 81: 'Rain showers: Moderate intensity', 82: 'Rain showers: Violent intensity',
  85: 'Snow showers: Slight intensity', 86: 'Snow showers: Heavy intensity',
  95: 'Thunderstorm: Slight or moderate', 96: 'Thunderstorm with slight hail', 99: 'Thunderstorm with heavy hail'
};
const OPEN_METEO_URL = process.env.OPEN_METEO_API_KEY
  ? 'https://customer-api.open-meteo.com/v1/forecast'
  : 'https://api.open-meteo.com/v1/forecast';
const WEATHER_QUERIES = {
  gmt: {
    current: 'temperature_2m,relative_humidity_2m,precipitation,rain,snowfall,showers,pressure_msl,surface_pressure,wind_speed_10m,wind_direction_10m,wind_gusts_10m,cloud_cover,weather_code,apparent_temperature,is_day',
    hourly: 'surface_pressure,pressure_msl',
    past_days: 2
  },
  local: {
    hourly: 'temperature_2m,weather_code,relative_humidity_2m,apparent_temperature,precipitation_probability,precipitation,wind_speed_10m,wind_gusts_10m,wind_direction_10m,is_day',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,apparent_temperature_max,apparent_temperature_min,sunrise,sunset,daylight_duration,uv_index_max,uv_index_clear_sky_max,precipitation_sum,wind_speed_10m_max,rain_sum,showers_sum,snowfall_sum,precipitation_probability_max,wind_gusts_10m_max,wind_direction_10m_dominant',
    forecast_days: 7,
    timezone: 'auto'
  }
};
const roundTo3 = v => Math.round(v * 1000) / 1000;

class StationNotFoundError extends Error {}

function getStationWeather(stationId, kind) {
  return cache.cached(`weather:${kind}:${stationId}`, WEATHER_TTL, async () => {
    const coords = await StationCoordinates.findOne({ station_id: stationId }).lean();
    if (!coords) throw new StationNotFoundError();
    const params = { latitude: parseFloat(coords.latitude), longitude: parseFloat(coords.longitude), ...WEATHER_QUERIES[kind] };
    if (process.env.OPEN_METEO_API_KEY) params.apikey = process.env.OPEN_METEO_API_KEY;
    return (await axios.get(OPEN_METEO_URL, { params, timeout: 10000 })).data;
  }, Boolean);
}

const weatherView = (view, kind, missingMsg, errMsg, build) => async (req, res) => {
  const stationId = req.params.id;
  if (!isValidStationId(stationId)) return res.status(400).json({ error: 'Invalid station ID' });
  try {
    const entry = await cache.cached(`wv:${view}:${stationId}`, WEATHER_TTL, async () => {
      const payload = build(await getStationWeather(stationId, kind));
      return payload ? encodeJson(payload) : null;
    }, Boolean);
    if (!entry) return res.status(500).json({ error: missingMsg });
    return await sendEncoded(req, res, entry);
  } catch (error) {
    if (error instanceof StationNotFoundError) return res.status(404).json({ error: 'Coordinates not found' });
    console.error(errMsg, { code: error.code, status: error.response?.status });
    return res.status(500).json({ error: errMsg });
  }
};

exports.getCoordinates = async (req, res) => {
  const stationId = req.params.id;
  if (!isValidStationId(stationId)) return res.status(400).json({ error: 'Invalid station ID' });
  try {
    const entry = await cache.cached(`coord:${stationId}`, RIVERS_TTL, async () => {
      const coords = await StationCoordinates.findOne({ station_id: stationId }).lean();
      return coords ? encodeJson(coords) : null;
    }, Boolean);
    return entry ? await sendEncoded(req, res, entry) : res.status(404).json({ error: 'Coordinates not found' });
  } catch (error) {
    console.error('Error fetching coordinates:', error);
    return res.status(500).json({ error: 'Error fetching coordinates' });
  }
};

exports.getWeather = weatherView('current', 'gmt', 'Error fetching weather data', 'Error fetching weather data', data => {
  const c = data?.current;
  if (!c) return null;
  const total = c.precipitation || 0;
  const type = c.snowfall > 0 ? 'snow' : ((c.rain || 0) > 0 || (c.showers || 0) > 0 ? 'rain' : null);
  const hr = new Date().getHours();
  return {
    weather: WEATHER_CODES[c.weather_code] || 'Unknown weather code',
    temperature: c.temperature_2m,
    apparentTemperature: c.apparent_temperature,
    humidity: c.relative_humidity_2m,
    precipitation: total > 0 ? { total, type, rain: c.rain || 0, snow: c.snowfall || 0, showers: c.showers || 0 } : null,
    pressure: { msl: c.pressure_msl, surface: c.surface_pressure },
    wind: c.wind_speed_10m,
    windDirection: COMPASS[Math.round(c.wind_direction_10m / 22.5) % 16],
    windGusts: c.wind_gusts_10m,
    cloudCover: c.cloud_cover,
    isDay: c.is_day ?? (hr > 6 && hr < 20 ? 1 : 0),
    time: formatDateTime(c.time)
  };
});

exports.getPressure = weatherView('pressure', 'gmt', 'Error fetching pressure data', 'Error fetching pressure data', data => {
  const p = data?.hourly;
  return p && { time: p.time.map(formatDateTime), surfacePressure: p.surface_pressure, pressureMsl: p.pressure_msl };
});

exports.getHourlyWeather = weatherView('hourly', 'local', 'Error fetching hourly weather data', 'Error fetching hourly weather data', resp => {
  if (!resp?.hourly) return null;
  const h = Object.fromEntries(Object.entries(resp.hourly).map(([k, v]) => [k, v.slice(0, HOURLY_FORECAST_HOURS)]));
  return {
    time: h.time.map(formatDateTime), temperature: h.temperature_2m, weatherCode: h.weather_code,
    relativeHumidity: h.relative_humidity_2m, apparentTemperature: h.apparent_temperature,
    precipitationProbability: h.precipitation_probability, rawTime: h.time,
    utcOffsetSeconds: resp.utc_offset_seconds, timezone: resp.timezone, precipitation: h.precipitation,
    windSpeed: h.wind_speed_10m, windGusts: h.wind_gusts_10m, windDirection: h.wind_direction_10m, isDay: h.is_day
  };
});

exports.getWeeklyWeather = weatherView('weekly', 'local', 'Error fetching weekly weather data', 'Error fetching weekly weather forecast', resp => {
  const d = resp?.daily;
  if (!d) return null;
  const u = resp.daily_units || {};
  return {
    dates: d.time.map(formatDate), rawDates: d.time, utcOffsetSeconds: resp.utc_offset_seconds, timezone: resp.timezone,
    weather: { codes: d.weather_code, descriptions: d.weather_code.map(code => WEATHER_CODES[code] || 'Unknown') },
    temperature: { max: d.temperature_2m_max, min: d.temperature_2m_min, units: u.temperature_2m_max },
    apparentTemperature: { max: d.apparent_temperature_max, min: d.apparent_temperature_min, units: u.apparent_temperature_max },
    sun: {
      sunrise: d.sunrise.map(formatTime), sunset: d.sunset.map(formatTime), rawSunrise: d.sunrise, rawSunset: d.sunset,
      daylightDuration: d.daylight_duration.map(s => `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`)
    },
    uv: { max: d.uv_index_max, clearSkyMax: d.uv_index_clear_sky_max },
    precipitation: {
      total: d.precipitation_sum, rain: d.rain_sum, showers: d.showers_sum, snow: d.snowfall_sum,
      probability: d.precipitation_probability_max, units: { rain: u.rain_sum, snow: u.snowfall_sum }
    },
    wind: { maxSpeed: d.wind_speed_10m_max, maxGusts: d.wind_gusts_10m_max, dominantDirection: d.wind_direction_10m_dominant, units: u.wind_speed_10m_max }
  };
});

exports.getWeatherAlerts = async (req, res) => {
  if (!isValidStationId(req.params.id)) return res.status(400).json({ error: 'Invalid station ID' });
  try {
    const coords = await StationCoordinates.findOne({ station_id: req.params.id }).lean();
    if (!coords) return res.status(404).json({ error: 'Coordinates not found' });
    const lon = Number.parseFloat(coords.longitude);
    const lat = Number.parseFloat(coords.latitude);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return res.json({ alerts: [] });
    return res.json({ alerts: alertsAt(await activeAlertFeatures(), lon, lat) });
  } catch (error) {
    console.error('Error fetching weather alerts:', error.message);
    return res.status(502).json({ error: 'Weather alerts are unavailable right now' });
  }
};

exports.getRiversByProvince = async (req, res) => {
  const province = String(req.params.province || '').toUpperCase();
  if (!/^[A-Z]{2,3}$/.test(province)) return res.json({});
  try {
    const entry = await cache.cached(`rivers-${province}`, RIVERS_TTL, async () => {
      const data = await StationCoordinates.find({ province }).lean();
      const grouped = Object.create(null);
      for (const item of data) {
        const { riverName, section } = splitStationName(item.stationName);
        (grouped[riverName] ||= []).push({ section, ...item });
      }
      return encodeJson(grouped);
    }, e => e.json !== '{}');
    return await sendEncoded(req, res, entry);
  } catch (error) {
    console.error('Error fetching rivers by province:', error);
    return res.status(500).json({ error: 'Error fetching rivers by province' });
  }
};

exports.getProvinceCounts = async (req, res) => {
  try {
    const entry = await cache.cached('province-counts', RIVERS_TTL, async () => {
      const data = await StationCoordinates.find({}).select('stationName province').lean();
      const rivers = Object.create(null);
      const counts = Object.create(null);
      for (const item of data) {
        if (!item.province) continue;
        const p = item.province.toUpperCase();
        if (!counts[p]) { counts[p] = { rivers: 0, stations: 0 }; rivers[p] = new Set(); }
        rivers[p].add(splitStationName(item.stationName).riverName);
        counts[p].stations++;
      }
      for (const p of Object.keys(counts)) counts[p].rivers = rivers[p].size;
      return encodeJson(counts);
    });
    return await sendEncoded(req, res, entry);
  } catch (error) {
    console.error('Error counting stations by province:', error);
    return res.status(500).json({ error: 'Error counting stations by province' });
  }
};

function findLatestReading(stationId) {
  return cache.cached(`latest-${stationId}`, LATEST_TTL, async () => {
    const recent = await StationData.find({ station_id: stationId })
      .sort({ date_time: -1 }).limit(144).select('station_id date_time water_level discharge').lean();
    const record = cleanReadings(recent.reverse()).pop();
    return record && {
      date_time: formatUtcTimestamp(record.date_time),
      water_level: record.water_level ?? null,
      discharge: record.discharge ?? null,
      station_id: record.station_id
    };
  });
}

exports.getLatestWaterData = async (req, res) => {
  const stationId = req.params.id;
  if (!isValidStationId(stationId)) return res.status(400).json({ error: 'Invalid station ID' });
  try {
    const reading = await findLatestReading(stationId);
    return reading ? res.json(reading) : res.status(404).json({ error: 'No data found for this station' });
  } catch (error) {
    console.error('Error fetching latest water data:', error);
    return res.status(500).json({ error: 'Error fetching latest water data' });
  }
};

function lastReportedDate(stationId) {
  return cache.cached(`last-reported-${stationId}`, LAST_REPORTED_TTL, async () => {
    for (const period of ['hourly', 'daily', 'monthly']) {
      const latest = await StationArchive.findOne({ station_id: stationId, period }).sort({ date_time: -1 }).select('date_time').lean();
      if (latest) return latest.date_time.toISOString().slice(0, period === 'monthly' ? 7 : 10);
    }
    return null;
  }, Boolean);
}

function findTrend(stationId) {
  return cache.cached(`trend-${stationId}`, TREND_TTL, async () => {
    const recent = await StationData.find({ station_id: stationId })
      .sort({ date_time: -1 }).limit(320).select('date_time water_level discharge').lean();
    const readings = cleanReadings(recent.reverse());
    if (!readings.length) return null;

    const start = readings.at(-1).date_time.getTime() - TREND_WINDOW_MS;
    const hours = new Map();
    const first = { water_level: null, discharge: null };
    const last = { water_level: null, discharge: null };
    for (const r of readings) {
      const t = r.date_time.getTime();
      if (t < start) continue;
      const hr = Math.floor(t / HOUR_MS) * HOUR_MS;
      let acc = hours.get(hr);
      if (!acc) { acc = [0, 0, 0, 0]; hours.set(hr, acc); }
      if (r.water_level != null) { acc[0] += r.water_level; acc[1]++; first.water_level ??= r; last.water_level = r; }
      if (r.discharge != null) { acc[2] += r.discharge; acc[3]++; first.discharge ??= r; last.discharge = r; }
    }
    const hourly = [...hours.entries()].sort(([a], [b]) => a - b).map(([hr, [ws, wc, ds, dc]]) => ({
      date_time: formatUtcTimestamp(new Date(hr)),
      water_level: wc ? roundTo3(ws / wc) : null,
      discharge: dc ? roundTo3(ds / dc) : null
    }));
    const delta = f => (first[f] && last[f] && last[f].date_time - first[f].date_time >= TREND_MIN_SPAN_MS
      ? roundTo3(last[f][f] - first[f][f]) : null);
    return { change: { water_level: delta('water_level'), discharge: delta('discharge') }, hourly };
  }, Boolean);
}

exports.getLatestWaterDataBatch = async (req, res) => {
  const { ids: rawIds } = req.query;
  const ids = typeof rawIds === 'string' ? [...new Set(rawIds.split(',').map(id => id.trim()).filter(Boolean))] : [];
  if (!ids.length) return res.status(400).json({ error: 'ids is required' });
  if (ids.length > MAX_BATCH_STATIONS) return res.status(400).json({ error: `At most ${MAX_BATCH_STATIONS} stations per request` });
  if (ids.some(id => !isValidStationId(id))) return res.status(400).json({ error: 'Invalid station ID' });

  try {
    const readings = await Promise.all(ids.map(findLatestReading));
    const body = {};
    ids.forEach((id, i) => { if (readings[i]) body[id] = readings[i]; });
    const includeLastReported = req.query.includeLastReported === 'true';
    const includeTrend = req.query.includeTrend === 'true';
    if (!includeLastReported && !includeTrend) return res.json(body);

    const response = { readings: body, lastReported: {} };
    const silent = includeLastReported ? ids.filter(id => !body[id]) : [];
    const reporting = includeTrend ? ids.filter(id => body[id]) : [];
    const [dates, trends] = await Promise.all([
      Promise.all(silent.map(lastReportedDate)),
      Promise.all(reporting.map(id => findTrend(id).catch(err => (console.error(`Error building the trend for ${id}:`, err), null))))
    ]);
    silent.forEach((id, i) => { if (dates[i]) response.lastReported[id] = dates[i]; });
    if (includeTrend) {
      response.trends = {};
      reporting.forEach((id, i) => { if (trends[i]) response.trends[id] = trends[i]; });
    }
    return res.json(response);
  } catch (error) {
    console.error('Error fetching latest water data batch:', error);
    return res.status(500).json({ error: 'Error fetching latest water data' });
  }
};

async function claimBackfill(stationId) {
  const key = `backfill-${stationId}`;
  if (activeBackfills >= MAX_ACTIVE_BACKFILLS || cache.get(key)) return false;
  try {
    if (!await StationCoordinates.exists({ station_id: stationId })) return false;
  } catch (error) {
    console.error('Could not check the chart station before backfill:', error.message);
    return false;
  }
  if (activeBackfills >= MAX_ACTIVE_BACKFILLS || cache.get(key)) return false;
  cache.set(key, true, COOLDOWN_TTL);
  activeBackfills++;
  return true;
}

async function backfillChart(stationId, { startDate, endDate, records }) {
  try {
    const fetched = (await fetchRealtimeData(stationId, startDate, endDate, AbortSignal.timeout(12000)))
      .filter(r => r.date_time < endDate);
    if (!fetched.length) return;
    upsertRealtimeData(fetched).catch(err => console.error(`Failed to store fallback water data for ${stationId}:`, err));
    return [...fetched, ...records];
  } catch (error) {
    console.error(`Water data API fallback failed for ${stationId}:`, error.message);
  } finally {
    activeBackfills--;
  }
}

const chartBody = (stationId, records) => encodeJson(cleanReadings(records).map(r => ({
  date_time: formatUtcTimestamp(r.date_time),
  water_level: r.water_level ?? null,
  discharge: r.discharge ?? null,
  station_id: stationId,
  ...('water_level_min' in r && {
    water_level_min: r.water_level_min, water_level_max: r.water_level_max,
    discharge_min: r.discharge_min, discharge_max: r.discharge_max
  })
})));

exports.getWaterData = async (req, res) => {
  const stationId = req.params.id;
  if (!isValidStationId(stationId)) return res.status(400).json({ error: 'Invalid station ID' });
  const parsed = Number.parseInt(req.params.days, 10);
  const days = Number.isFinite(parsed) ? Math.min(Math.max(1, parsed), 30) : 1;
  const cacheKey = `water-data-${stationId}-${days}`;

  try {
    let gap;
    let body = await cache.cached(cacheKey, WATER_DATA_TTL, async () => {
      const endDate = new Date();
      const startDate = new Date(endDate.getTime() - days * 24 * HOUR_MS);
      const [readings, hours] = await Promise.all([
        StationData.find({ station_id: stationId, date_time: { $gte: startDate, $lte: endDate } })
          .select('-_id date_time water_level discharge').sort({ date_time: 1 }).lean(),
        StationArchive.find({ station_id: stationId, period: 'hourly', date_time: { $gte: new Date(startDate.getTime() - HOUR_MS / 2), $lte: endDate } })
          .select('-_id date_time water_level discharge water_level_min water_level_max discharge_min discharge_max').sort({ date_time: 1 }).lean()
      ]);
      const records = readingsWithHourly(readings, hours);
      const firstStored = records[0]?.date_time;
      const storedBody = chartBody(stationId, records);
      if ((!firstStored || firstStored - startDate > COVERAGE_TOLERANCE_MS) && await claimBackfill(stationId)) {
        gap = { startDate, endDate: firstStored || endDate, records };
      }
      return storedBody;
    });
    if (gap) {
      const records = await backfillChart(stationId, gap);
      if (records) {
        body = chartBody(stationId, records);
        cache.set(cacheKey, body, WATER_DATA_TTL);
      }
    }
    return await sendEncoded(req, res, body);
  } catch (error) {
    console.error('Error fetching water data:', error);
    return res.status(500).json({ error: 'Failed to fetch water data' });
  }
};

exports.getArchivedWaterData = async (req, res) => {
  const { id: stationId, period } = req.params;
  if (!isValidStationId(stationId)) return res.status(400).json({ error: 'Invalid station ID' });
  if (!['daily', 'monthly'].includes(period)) return res.status(400).json({ error: 'period must be daily or monthly' });

  const filter = { station_id: stationId, period };
  for (const bound of ['from', 'to']) {
    const val = req.query[bound];
    if (!val) continue;
    if (typeof val !== 'string' || Number.isNaN(Date.parse(val))) return res.status(400).json({ error: `Invalid ${bound} date` });
    (filter.date_time ||= {})[bound === 'from' ? '$gte' : '$lte'] = new Date(val);
  }
  const reqLimit = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 0;
  const limit = Math.min(Math.max(reqLimit || 5000, 1), 10000);
  try {
    const records = await StationArchive.find(filter).sort({ date_time: -1 }).limit(limit).lean();
    return res.json(records.map(r => ({ ...r, date_time: formatUtcTimestamp(r.date_time) })));
  } catch (error) {
    console.error('Error fetching archived water data:', error);
    return res.status(500).json({ error: 'Failed to fetch archived water data' });
  }
};

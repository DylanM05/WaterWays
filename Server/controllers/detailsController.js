const axios = require('axios');
const StationCoordinates = require('../models/StationCoordinates');
const StationData = require('../models/StationData');
const StationArchive = require('../models/StationArchive');
const { fetchRealtimeData, upsertRealtimeData } = require('../utilities/hydrometricData');
const { cleanReadings } = require('../utilities/waterQuality');
const { splitStationName } = require('../utilities/riverNames');
const { sensorsFor, clarityReading, waterTemperatureReading } = require('../utilities/grcaMonitors');
const { cameras, fishCamerasFor } = require('../utilities/fishCameras');
const { formatDate, formatDateTime, formatTime } = require('../utilities/dateFormat');
const { HOUR_MS, readingsWithHourly } = require('../utilities/rollups');
const { activeAlertFeatures, alertsAt } = require('../utilities/weatherAlerts');
const { boundedCache } = require('../utilities/boundedCache');
const { encodeJson, sendEncoded } = require('../utilities/responseCache');
const { PROVINCES, normalizeStationId } = require('../utilities/stationIds');
require('dotenv').config();
// River lists, and latest readings, trends and last-reported dates for ~2,200 stations.
const waterDataCache = boundedCache({ stdTTL: 900, maxKeys: 20000 }); // 15 minutes cache TTL
// Chart series are large (up to a few hundred KB for 30 days), so they're also capped at 64 MB in all.
// Entries are encoded responses (see responseCache), stored by reference so their compressed bodies are kept.
const waterSeriesCache = boundedCache({ stdTTL: 900, maxKeys: 2500, maxBytes: 64 * 1024 * 1024, useClones: false });

// Listed station numbers, read from the catalogue when first needed and again every 30 minutes. Results
// for other well-formed ids aren't cached, so made-up ids can't fill the caches.
const LISTED_STATIONS_REFRESH_MS = 30 * 60 * 1000;
let listedStations = { ids: null, loadedAt: 0, loading: null };

async function isListedStation(stationId) {
  if (!listedStations.ids || Date.now() - listedStations.loadedAt > LISTED_STATIONS_REFRESH_MS) {
    listedStations.loading = listedStations.loading || StationCoordinates.distinct('station_id')
      .then(ids => { listedStations = { ids: new Set(ids), loadedAt: Date.now(), loading: null }; })
      .catch(error => {
        listedStations.loading = null;
        // An older list is still good enough; without one there's nothing to go on.
        if (!listedStations.ids) throw error;
        console.error('Could not refresh the listed stations:', error.message);
      });
    await listedStations.loading;
  }
  return listedStations.ids.has(stationId);
}

exports.getCameras = (req, res) => res.json(cameras);

const monitorHandler = (read, label) => async (req, res) => {
  try {
    res.json({ reading: await read(req.params.id) });
  } catch (error) {
    console.error(`Error fetching GRCA ${label}:`, error.message);
    res.status(502).json({ error: `Water ${label} is unavailable right now` });
  }
};

exports.getClarity = monitorHandler(clarityReading, 'clarity');
exports.getWaterTemperature = monitorHandler(waterTemperatureReading, 'temperature');

function stationDetails(station) {
  return { ...station, fishCameras: fishCamerasFor(station), ...sensorsFor(station) };
}

exports.getCoordinates = async (req, res) => {
  const stationId = req.params.id;

  try {
    const coordinates = await StationCoordinates.findOne({ station_id: stationId }).lean();
    if (coordinates) {
      res.json(stationDetails(coordinates));
    } else {
      res.status(404).json({ error: 'Coordinates not found' });
    }
  } catch (error) {
    console.error('Error fetching coordinates:', error);
    res.status(500).json({ error: 'Error fetching coordinates' });
  }
};

const weatherCodeMapping = {
  0: 'Clear sky',
  1: 'Mainly clear',
  2: 'Partly cloudy',
  3: 'Overcast',
  45: 'Fog',
  48: 'Depositing rime fog',
  51: 'Drizzle: Light intensity',
  53: 'Drizzle: Moderate intensity',
  55: 'Drizzle: Dense intensity',
  56: 'Freezing Drizzle: Light intensity',
  57: 'Freezing Drizzle: Dense intensity',
  61: 'Rain: Slight intensity',
  63: 'Rain: Moderate intensity',
  65: 'Rain: Heavy intensity',
  66: 'Freezing Rain: Light intensity',
  67: 'Freezing Rain: Heavy intensity',
  71: 'Snow fall: Slight intensity',
  73: 'Snow fall: Moderate intensity',
  75: 'Snow fall: Heavy intensity',
  77: 'Snow grains',
  80: 'Rain showers: Slight intensity',
  81: 'Rain showers: Moderate intensity',
  82: 'Rain showers: Violent intensity',
  85: 'Snow showers: Slight intensity',
  86: 'Snow showers: Heavy intensity',
  95: 'Thunderstorm: Slight or moderate',
  96: 'Thunderstorm with slight hail',
  99: 'Thunderstorm with heavy hail'
};

const getCompassDirection = (degree) => {
  const directions = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const index = Math.round(degree / 22.5) % 16;
  return directions[index];
};

// A station page asks for current, pressure, hourly and weekly weather at once, and forecasts change slowly.
// A forecast is fresh for 15 minutes, and kept for a few hours more to serve when Open-Meteo can't be called.
const WEATHER_FRESH_MS = 15 * 60 * 1000;
// Two kinds per station; only listed stations get this far.
// Stored by reference, so the formatted responses below stay attached to their forecast.
const weatherCache = boundedCache({ stdTTL: 6 * 60 * 60, maxKeys: 10000, useClones: false });
// After a failed call, a station's forecast isn't asked for again for a minute.
const weatherFailures = boundedCache({ stdTTL: 60, maxKeys: 10000 });
const weatherRequests = new Map();

// Budgets on Open-Meteo calls for the whole server, so one client asking for many stations can't use up the
// API quota: token buckets refilled evenly over an hour and over a day. The defaults sit just under the free
// tier's 5,000 calls an hour and 10,000 a day.
const callBudget = (calls, periodMs) => ({ calls, periodMs, tokens: calls, updatedAt: Date.now() });
const openMeteoBudgets = [
  callBudget(Number.parseInt(process.env.OPEN_METEO_CALLS_PER_HOUR, 10) || 4000, HOUR_MS),
  callBudget(Number.parseInt(process.env.OPEN_METEO_CALLS_PER_DAY, 10) || 9000, 24 * HOUR_MS)
];

function takeOpenMeteoCall(now = Date.now()) {
  for (const budget of openMeteoBudgets) {
    budget.tokens = Math.min(budget.calls, budget.tokens + ((now - budget.updatedAt) / budget.periodMs) * budget.calls);
    budget.updatedAt = now;
  }
  if (openMeteoBudgets.some(budget => budget.tokens < 1)) return false;
  for (const budget of openMeteoBudgets) budget.tokens -= 1;
  return true;
}

// Just the message and status: an AxiosError's config holds the request's params, including the API key.
const describeError = error => `${error.message}${error.response?.status ? ` (status ${error.response.status})` : ''}`;

// The free Open-Meteo API is for non-commercial use; OPEN_METEO_API_KEY switches to a paid plan.
const OPEN_METEO_URL = process.env.OPEN_METEO_API_KEY
  ? 'https://customer-api.open-meteo.com/v1/forecast'
  : 'https://api.open-meteo.com/v1/forecast';

// Current conditions and pressure are reported in GMT; forecasts in the station's local time.
const WEATHER_QUERIES = {
  gmt: {
    current: 'temperature_2m,relative_humidity_2m,precipitation,rain,snowfall,showers,pressure_msl,surface_pressure,wind_speed_10m,wind_direction_10m,wind_gusts_10m,cloud_cover,weather_code,apparent_temperature,is_day',
    hourly: 'surface_pressure,pressure_msl',
    // Two days of past pressure, so the chart shows where it's been as well as the forecast.
    past_days: 2
  },
  local: {
    hourly: 'temperature_2m,weather_code,relative_humidity_2m,apparent_temperature,precipitation_probability,precipitation,wind_speed_10m,wind_gusts_10m,wind_direction_10m,is_day',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,apparent_temperature_max,apparent_temperature_min,sunrise,sunset,daylight_duration,uv_index_max,uv_index_clear_sky_max,precipitation_sum,wind_speed_10m_max,rain_sum,showers_sum,snowfall_sum,precipitation_probability_max,wind_gusts_10m_max,wind_direction_10m_dominant',
    forecast_days: 7,
    timezone: 'auto'
  }
};
const HOURLY_FORECAST_HOURS = 3 * 24;

class StationNotFoundError extends Error {}

async function getStationWeather(stationId, kind) {
  const key = `${kind}:${stationId}`;
  const cached = weatherCache.get(key);
  if (cached && Date.now() - cached.fetchedAt < WEATHER_FRESH_MS) return cached.data;

  // Requests for the same station that arrive together share one upstream call.
  if (!weatherRequests.has(key)) {
    const request = (async () => {
      const coordinates = await StationCoordinates.findOne({ station_id: stationId }).lean();
      if (!coordinates) throw new StationNotFoundError();

      // Out of budget, or the last call just failed: the previous forecast if there is one, without calling out.
      if (weatherFailures.has(key) || !takeOpenMeteoCall()) {
        if (cached) return cached.data;
        throw new Error('Open-Meteo is over budget or failing');
      }

      const params = {
        latitude: parseFloat(coordinates.latitude),
        longitude: parseFloat(coordinates.longitude),
        ...WEATHER_QUERIES[kind]
      };
      if (process.env.OPEN_METEO_API_KEY) params.apikey = process.env.OPEN_METEO_API_KEY;

      try {
        const { data } = await axios.get(OPEN_METEO_URL, { params, timeout: 10000 });
        // A reply that isn't JSON (an empty body, an HTML error page) isn't kept, so the next request tries again.
        if (data && typeof data === 'object') weatherCache.set(key, { data, fetchedAt: Date.now() });
        return data;
      } catch (error) {
        weatherFailures.set(key, true);
        if (!cached) throw error;
        console.error(`Open-Meteo request failed; serving the previous forecast: ${describeError(error)}`);
        return cached.data;
      }
    })().finally(() => weatherRequests.delete(key));
    weatherRequests.set(key, request);
  }
  return weatherRequests.get(key);
}

// Each forecast's formatted responses, encoded once and dropped with the forecast.
const weatherViews = new WeakMap();
function sendWeatherView(req, res, forecast, view, build) {
  let views = weatherViews.get(forecast);
  if (!views) weatherViews.set(forecast, views = {});
  views[view] ??= encodeJson(build());
  return sendEncoded(req, res, views[view]);
}

function sendWeatherError(res, error, message) {
  if (error instanceof StationNotFoundError) {
    return res.status(404).json({ error: 'Coordinates not found' });
  }
  console.error(`${message}: ${describeError(error)}`);
  return res.status(500).json({ error: message });
}

exports.getWeather = async (req, res) => {
  const stationId = req.params.id;

  try {
    const currentData = (await getStationWeather(stationId, 'gmt')).current;
    if (!currentData) {
      return res.status(500).json({ error: 'Error fetching weather data' });
    }

    const weatherDescription = weatherCodeMapping[currentData.weather_code] || 'Unknown weather code';
    const windDirection = getCompassDirection(currentData.wind_direction_10m);
    const formattedTime = formatDateTime(currentData.time);

    // Open-Meteo's precipitation is already rain + showers + snow (as water, mm); adding the parts counted it twice.
    const totalPrecipitation = currentData.precipitation || 0;

    // Determine precipitation type
    let precipitationType = null;
    if (currentData.snowfall > 0) {
      precipitationType = 'snow';
    } else if ((currentData.rain || 0) > 0 || (currentData.showers || 0) > 0) {
      precipitationType = 'rain';
    }

    res.json({
      weather: weatherDescription,
      temperature: currentData.temperature_2m,
      apparentTemperature: currentData.apparent_temperature,
      humidity: currentData.relative_humidity_2m,
      precipitation: totalPrecipitation > 0 ? {
        total: totalPrecipitation,
        type: precipitationType,
        rain: currentData.rain || 0,
        snow: currentData.snowfall || 0,
        showers: currentData.showers || 0
      } : null,
      pressure: {
        msl: currentData.pressure_msl,
        surface: currentData.surface_pressure
      },
      wind: currentData.wind_speed_10m,
      windDirection: windDirection,
      windGusts: currentData.wind_gusts_10m,
      cloudCover: currentData.cloud_cover,
      isDay: currentData.is_day ?? (new Date().getHours() > 6 && new Date().getHours() < 20 ? 1 : 0),
      time: formattedTime
    });
  } catch (error) {
    sendWeatherError(res, error, 'Error fetching weather data');
  }
};

exports.getPressure = async (req, res) => {
  const stationId = req.params.id;

  try {
    const forecast = await getStationWeather(stationId, 'gmt');
    const pressureData = forecast.hourly;
    if (!pressureData) {
      return res.status(500).json({ error: 'Error fetching pressure data' });
    }

    return await sendWeatherView(req, res, forecast, 'pressure', () => ({
      time: pressureData.time.map(formatDateTime),
      surfacePressure: pressureData.surface_pressure,
      pressureMsl: pressureData.pressure_msl
    }));
  } catch (error) {
    sendWeatherError(res, error, 'Error fetching pressure data');
  }
};

exports.getHourlyWeather = async (req, res) => {
  const stationId = req.params.id;

  try {
    const hourlyWeatherResponse = await getStationWeather(stationId, 'local');
    if (!hourlyWeatherResponse.hourly) {
      return res.status(500).json({ error: 'Error fetching hourly weather data' });
    }
    return await sendWeatherView(req, res, hourlyWeatherResponse, 'hourly', () => {
      // The cached forecast covers the week; this view shows the first three days.
      const hourlyWeatherData = Object.fromEntries(
        Object.entries(hourlyWeatherResponse.hourly).map(([name, values]) => [name, values.slice(0, HOURLY_FORECAST_HOURS)])
      );

      const formattedTimestamps = hourlyWeatherData.time.map(formatDateTime);

      return {
        time: formattedTimestamps,
        temperature: hourlyWeatherData.temperature_2m,
        weatherCode: hourlyWeatherData.weather_code,
        relativeHumidity: hourlyWeatherData.relative_humidity_2m,
        apparentTemperature: hourlyWeatherData.apparent_temperature,
        precipitationProbability: hourlyWeatherData.precipitation_probability,
        rawTime: hourlyWeatherData.time,
        utcOffsetSeconds: hourlyWeatherResponse.utc_offset_seconds,
        timezone: hourlyWeatherResponse.timezone,
        precipitation: hourlyWeatherData.precipitation,
        windSpeed: hourlyWeatherData.wind_speed_10m,
        windGusts: hourlyWeatherData.wind_gusts_10m,
        windDirection: hourlyWeatherData.wind_direction_10m,
        isDay: hourlyWeatherData.is_day
      };
    });
  } catch (error) {
    sendWeatherError(res, error, 'Error fetching hourly weather data');
  }
};

// The station list only changes when stations are re-imported.
const RIVERS_CACHE_TTL_SECONDS = 6 * 60 * 60;
// One river list per province and the province counts, as encoded responses.
const riverListCache = boundedCache({ stdTTL: RIVERS_CACHE_TTL_SECONDS, maxKeys: 50, useClones: false });

// GET /details/alerts/:id: Environment Canada weather alerts covering the station. Free for everyone,
// since they're safety information.
exports.getWeatherAlerts = async (req, res) => {
  try {
    const coordinates = await StationCoordinates.findOne({ station_id: req.params.id }).lean();
    if (!coordinates) return res.status(404).json({ error: 'Coordinates not found' });
    const longitude = Number.parseFloat(coordinates.longitude);
    const latitude = Number.parseFloat(coordinates.latitude);
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) return res.json({ alerts: [] });
    return res.json({ alerts: alertsAt(await activeAlertFeatures(), longitude, latitude) });
  } catch (error) {
    console.error('Error fetching weather alerts:', error.message);
    return res.status(502).json({ error: 'Weather alerts are unavailable right now' });
  }
};

exports.getRiversByProvince = async (req, res) => {
  const province = req.params.province.toUpperCase();
  if (!PROVINCES.has(province)) {
    return res.status(400).json({ error: 'Unknown province' });
  }
  const cacheKey = `rivers-${province}`;

  const load = async () => {
    const data = await StationCoordinates.find({ province: province }).lean();

    const groupedRivers = data.reduce((acc, item) => {
      const { riverName, section } = splitStationName(item.stationName);
      if (!acc[riverName]) {
        acc[riverName] = [];
      }
      acc[riverName].push({ section, ...stationDetails(item) });
      return acc;
    }, {});

    return encodeJson(groupedRivers);
  };

  try {
    const entry = await riverListCache.cached(cacheKey, RIVERS_CACHE_TTL_SECONDS, load);
    return await sendEncoded(req, res, entry);
  } catch (error) {
    console.error('Error fetching rivers by province:', error);
    res.status(500).json({ error: 'Error fetching rivers by province' });
  }
};

/** Rivers and stations per province, for the province list: { BC: { rivers, stations }, ... }. */
exports.getProvinceCounts = async (req, res) => {
  const cacheKey = 'province-counts';

  const load = async () => {
    const data = await StationCoordinates.find({}).select('stationName province').lean();

    const rivers = {};
    const counts = {};
    for (const item of data) {
      if (!item.province) continue;
      const province = item.province.toUpperCase();
      if (!counts[province]) {
        counts[province] = { rivers: 0, stations: 0 };
        rivers[province] = new Set();
      }
      // Rivers are grouped the same way as /rivers/:province.
      rivers[province].add(splitStationName(item.stationName).riverName);
      counts[province].stations++;
    }
    for (const province of Object.keys(counts)) counts[province].rivers = rivers[province].size;

    return encodeJson(counts);
  };

  try {
    const entry = await riverListCache.cached(cacheKey, RIVERS_CACHE_TTL_SECONDS, load);
    return await sendEncoded(req, res, entry);
  } catch (error) {
    console.error('Error counting stations by province:', error);
    res.status(500).json({ error: 'Error counting stations by province' });
  }
};

exports.getWeeklyWeather = async (req, res) => {
  const stationId = req.params.id;

  try {
    const weeklyWeatherResponse = await getStationWeather(stationId, 'local');
    const dailyData = weeklyWeatherResponse.daily;
    if (!dailyData) {
      console.error('Error fetching weekly weather data: No daily data found');
      return res.status(500).json({ error: 'Error fetching weekly weather data' });
    }
    return await sendWeatherView(req, res, weeklyWeatherResponse, 'weekly', () => ({
      dates: dailyData.time.map(formatDate),
      rawDates: dailyData.time,
      utcOffsetSeconds: weeklyWeatherResponse.utc_offset_seconds,
      timezone: weeklyWeatherResponse.timezone,
      weather: {
        codes: dailyData.weather_code,
        descriptions: dailyData.weather_code.map(code => weatherCodeMapping[code] || 'Unknown')
      },
      temperature: {
        max: dailyData.temperature_2m_max,
        min: dailyData.temperature_2m_min,
        units: weeklyWeatherResponse.daily_units.temperature_2m_max
      },
      apparentTemperature: {
        max: dailyData.apparent_temperature_max,
        min: dailyData.apparent_temperature_min,
        units: weeklyWeatherResponse.daily_units.apparent_temperature_max
      },
      sun: {
        sunrise: dailyData.sunrise.map(formatTime),
        sunset: dailyData.sunset.map(formatTime),
        rawSunrise: dailyData.sunrise,
        rawSunset: dailyData.sunset,
        daylightDuration: dailyData.daylight_duration.map(seconds => {
          const hours = Math.floor(seconds / 3600);
          const minutes = Math.floor((seconds % 3600) / 60);
          return `${hours}h ${minutes}m`;
        })
      },
      uv: {
        max: dailyData.uv_index_max,
        clearSkyMax: dailyData.uv_index_clear_sky_max
      },
      precipitation: {
        total: dailyData.precipitation_sum,
        rain: dailyData.rain_sum,
        showers: dailyData.showers_sum,
        snow: dailyData.snowfall_sum,
        probability: dailyData.precipitation_probability_max,
        units: {
          rain: weeklyWeatherResponse.daily_units.rain_sum,
          snow: weeklyWeatherResponse.daily_units.snowfall_sum
        }
      },
      wind: {
        maxSpeed: dailyData.wind_speed_10m_max,
        maxGusts: dailyData.wind_gusts_10m_max,
        dominantDirection: dailyData.wind_direction_10m_dominant,
        units: weeklyWeatherResponse.daily_units.wind_speed_10m_max
      }
    }));
  } catch (error) {
    sendWeatherError(res, error, 'Error fetching weekly weather forecast');
  }
};

const LATEST_READING_CACHE_TTL_SECONDS = 2 * 60;
const MAX_BATCH_STATIONS = 100;

// Concurrent misses for a station share one query (cached() is a singleflight).
async function findLatestReading(stationId) {
  return (await waterDataCache.cached(`latest-${stationId}`, LATEST_READING_CACHE_TTL_SECONDS, () => loadLatestReading(stationId))) ?? null;
}

async function loadLatestReading(stationId) {
  // Enough recent history (~12 hours) to judge whether the newest reading is a spike.
  const recent = await StationData.find({ station_id: stationId })
    .sort({ date_time: -1 })
    .limit(144)
    .select('station_id date_time water_level discharge')
    .lean();
  const record = cleanReadings(recent.reverse()).pop();
  // undefined isn't cached, so a station without readings is looked up again next time.
  if (!record) return undefined;

  return {
    date_time: record.date_time.toISOString().slice(0, 19).replace('T', ' '),
    water_level: record.water_level ?? null,
    discharge: record.discharge ?? null,
    station_id: record.station_id
  };
}

exports.getLatestWaterData = async (req, res) => {
  const stationId = req.params.id;

  try {
    const reading = await findLatestReading(stationId);
    if (!reading) {
      return res.status(404).json({ error: 'No data found for this station' });
    }
    return res.json(reading);
  } catch (error) {
    console.error('Error fetching latest water data:', error);
    return res.status(500).json({ error: 'Error fetching latest water data' });
  }
};

// The date of a station's newest stored figure, for stations with no recent readings (e.g. seasonal gauges).
const LAST_REPORTED_CACHE_TTL_SECONDS = 60 * 60;
async function lastReportedDate(stationId) {
  return (await waterDataCache.cached(`last-reported-${stationId}`, LAST_REPORTED_CACHE_TTL_SECONDS, () => loadLastReportedDate(stationId))) ?? null;
}

async function loadLastReportedDate(stationId) {
  let date = null;
  // Newest tier first; each lookup uses the station/period/date index.
  for (const period of ['hourly', 'daily', 'monthly']) {
    const latest = await StationArchive.findOne({ station_id: stationId, period }).sort({ date_time: -1 }).select('date_time').lean();
    if (latest) {
      // A monthly mean only says the station reported some time that month.
      date = latest.date_time.toISOString().slice(0, period === 'monthly' ? 7 : 10);
      break;
    }
  }
  // Unlisted ids return undefined, which isn't cached.
  return (date || await isListedStation(stationId)) ? date : undefined;
}

// The last day of a station's readings for the trend lines on river and favourites cards: hourly means over
// the 24 hours up to its newest reading, oldest first, and the change across them (null when the readings
// span less than 20 hours).
const TREND_CACHE_TTL_SECONDS = 5 * 60;
const TREND_WINDOW_MS = 24 * HOUR_MS;
const TREND_MIN_SPAN_MS = 20 * HOUR_MS;
const roundTo3 = (value) => Math.round(value * 1000) / 1000;

function findTrend(stationId) {
  return waterDataCache.cached(`trend-${stationId}`, TREND_CACHE_TTL_SECONDS, () => loadTrend(stationId));
}

async function loadTrend(stationId) {
  // A day of five-minute readings is 288.
  const recent = await StationData.find({ station_id: stationId })
    .sort({ date_time: -1 })
    .limit(320)
    .select('date_time water_level discharge')
    .lean();
  const readings = cleanReadings(recent.reverse());
  let trend = null;
  if (readings.length) {
    const start = readings[readings.length - 1].date_time.getTime() - TREND_WINDOW_MS;
    const day = readings.filter(reading => reading.date_time.getTime() >= start);

    const hours = new Map();
    for (const reading of day) {
      const hour = Math.floor(reading.date_time.getTime() / HOUR_MS) * HOUR_MS;
      const sums = hours.get(hour) || { water_level: [0, 0], discharge: [0, 0] };
      for (const field of ['water_level', 'discharge']) {
        if (reading[field] !== null && reading[field] !== undefined) {
          sums[field][0] += reading[field];
          sums[field][1] += 1;
        }
      }
      hours.set(hour, sums);
    }
    const mean = ([total, count]) => (count ? roundTo3(total / count) : null);
    const hourly = [...hours.entries()].sort(([a], [b]) => a - b).map(([hour, sums]) => ({
      date_time: new Date(hour).toISOString().slice(0, 19).replace('T', ' '),
      water_level: mean(sums.water_level),
      discharge: mean(sums.discharge)
    }));

    const change = (field) => {
      const values = day.filter(reading => reading[field] !== null && reading[field] !== undefined);
      if (values.length < 2) return null;
      const first = values[0];
      const last = values[values.length - 1];
      if (last.date_time - first.date_time < TREND_MIN_SPAN_MS) return null;
      return roundTo3(last[field] - first[field]);
    };
    trend = { change: { water_level: change('water_level'), discharge: change('discharge') }, hourly };
  }
  return trend;
}

// GET /details/latest-water-data?ids=A,B,C returns { stationId: reading }; stations without data, and ids that
// can't be station numbers, are left out.
// With includeLastReported=true or includeTrend=true it returns { readings, lastReported, trends? }:
// - lastReported (with includeLastReported) gives the date ("2026-09-30"), or just the month ("2024-08") when
//   only monthly means remain, of the newest stored figure for each station without a recent reading.
// - trends (with includeTrend) gives each station with readings its last day, as findTrend describes.
exports.getLatestWaterDataBatch = async (req, res) => {
  const requested = String(req.query.ids || '').split(',').map(id => id.trim()).filter(Boolean);
  if (!requested.length) {
    return res.status(400).json({ error: 'ids is required' });
  }
  if (requested.length > MAX_BATCH_STATIONS) {
    return res.status(400).json({ error: `At most ${MAX_BATCH_STATIONS} stations per request` });
  }
  // One odd saved id shouldn't empty a whole Saved screen, so it's just skipped.
  const ids = [...new Set(requested.map(normalizeStationId).filter(Boolean))];

  try {
    const readings = await Promise.all(ids.map(findLatestReading));
    const body = {};
    ids.forEach((id, index) => {
      if (readings[index]) body[id] = readings[index];
    });
    const includeLastReported = req.query.includeLastReported === 'true';
    const includeTrend = req.query.includeTrend === 'true';
    if (!includeLastReported && !includeTrend) return res.json(body);

    const response = { readings: body, lastReported: {} };
    const silent = includeLastReported ? ids.filter(id => !body[id]) : [];
    const reporting = includeTrend ? ids.filter(id => body[id]) : [];
    // Last-reported dates and trends are looked up at the same time.
    const [dates, trends] = await Promise.all([
      Promise.all(silent.map(lastReportedDate)),
      // Trends are extra: a station whose trend can't be worked out just goes without one.
      Promise.all(reporting.map(id => findTrend(id).catch(error => {
        console.error(`Error building the trend for ${id}:`, error);
        return null;
      })))
    ]);
    silent.forEach((id, index) => {
      if (dates[index]) response.lastReported[id] = dates[index];
    });
    if (includeTrend) {
      response.trends = {};
      reporting.forEach((id, index) => {
        if (trends[index]) response.trends[id] = trends[index];
      });
    }
    return res.json(response);
  } catch (error) {
    console.error('Error fetching latest water data batch:', error);
    return res.status(500).json({ error: 'Error fetching latest water data' });
  }
};

// Realtime data syncs every 10 minutes, so a short cache saves repeat queries without hiding new readings for long.
const WATER_DATA_CACHE_TTL_SECONDS = 2 * 60;
// If the stored history starts this long after the requested start, fill it from the API.
const COVERAGE_TOLERANCE_MS = 6 * 60 * 60 * 1000;
// Some stations genuinely have less history upstream; don't refetch them on every request.
const API_FALLBACK_COOLDOWN_SECONDS = 6 * 60 * 60;
// Only listed stations are fetched, so this holds at most one entry per station.
const apiFallbackAttempts = boundedCache({ stdTTL: API_FALLBACK_COOLDOWN_SECONDS, maxKeys: 5000 });

// At most this many charts fill gaps from the API at once, each given 12 seconds; the rest serve what's stored.
const MAX_ACTIVE_BACKFILLS = 4;
const BACKFILL_TIMEOUT_MS = 12000;
let activeBackfills = 0;

function encodeChart(stationId, records) {
  return encodeJson(cleanReadings(records).map(record => ({
    date_time: record.date_time.toISOString().slice(0, 19).replace('T', ' '),
    water_level: record.water_level ?? null,
    discharge: record.discharge ?? null,
    station_id: stationId,
    // Hourly figures (older than a week) also send the hour's range.
    ...('water_level_min' in record && {
      water_level_min: record.water_level_min,
      water_level_max: record.water_level_max,
      discharge_min: record.discharge_min,
      discharge_max: record.discharge_max
    })
  })));
}

exports.getWaterData = async (req, res) => {
  const stationId = req.params.id;
  const parsedDays = Number.parseInt(req.params.days, 10);
  const days = Number.isFinite(parsedDays) ? Math.min(Math.max(1, parsedDays), 30) : 1;
  const cacheKey = `water-data-${stationId}-${days}`;

  // Only the caller loading the chart waits for the backfill. Peers can use the stored readings immediately.
  let gap;
  const load = async () => {
    const endDate = new Date();
    const startDate = new Date(endDate.getTime() - days * 24 * 60 * 60 * 1000);
    // Five-minute readings are kept for a week; older parts of the range come from hourly figures.
    const [readings, hours] = await Promise.all([
      StationData.find({
        station_id: stationId,
        date_time: { $gte: startDate, $lte: endDate }
      })
        .select('-_id date_time water_level discharge')
        .sort({ date_time: 1 })
        .lean(),
      StationArchive.find({
        station_id: stationId,
        period: 'hourly',
        date_time: { $gte: new Date(startDate.getTime() - HOUR_MS / 2), $lte: endDate }
      })
        .select('-_id date_time water_level discharge water_level_min water_level_max discharge_min discharge_max')
        .sort({ date_time: 1 })
        .lean()
    ]);
    const records = readingsWithHourly(readings, hours);

    const firstStored = records[0]?.date_time;
    const missingHistory = !firstStored || firstStored - startDate > COVERAGE_TOLERANCE_MS;
    // Only for listed stations, so unknown IDs never reach Environment Canada or get readings stored.
    const listed = await isListedStation(stationId);
    if (missingHistory && listed) {
      gap = { records, startDate, gapEnd: firstStored || endDate };
    }
    return listed || records.length ? encodeChart(stationId, records) : undefined;
  };

  try {
    let entry = await waterSeriesCache.cached(cacheKey, WATER_DATA_CACHE_TTL_SECONDS, load);
    if (gap && activeBackfills < MAX_ACTIVE_BACKFILLS && !apiFallbackAttempts.has(stationId)) {
      const { records, startDate, gapEnd } = gap;
      apiFallbackAttempts.set(stationId, true);
      activeBackfills++;
      try {
        // Only the stretch before the earliest stored reading; what's stored (including hourly figures) is kept.
        const fetched = (await fetchRealtimeData(stationId, startDate, gapEnd, AbortSignal.timeout(BACKFILL_TIMEOUT_MS)))
          .filter(reading => reading.date_time < gapEnd);
        if (fetched.length) {
          entry = encodeChart(stationId, [...fetched, ...records]);
          waterSeriesCache.set(cacheKey, entry, WATER_DATA_CACHE_TTL_SECONDS);
          // Stored like any reading; the nightly roll-up turns ones older than a week into hourly figures.
          upsertRealtimeData(fetched).catch(error => {
            console.error(`Failed to store fallback water data for ${stationId}:`, error);
          });
        }
      } catch (error) {
        console.error(`Water data API fallback failed for ${stationId}:`, error.message);
      } finally {
        activeBackfills--;
      }
    }
    return entry ? await sendEncoded(req, res, entry) : res.json([]);
  } catch (error) {
    console.error('Error fetching water data:', error);
    res.status(500).json({ error: 'Failed to fetch water data' });
  }
};

const ARCHIVE_FIELDS = ['station_id', 'period', 'date_time', 'water_level', 'water_level_min', 'water_level_max',
  'discharge', 'discharge_min', 'discharge_max', 'sample_count'];

exports.getArchivedWaterData = async (req, res) => {
  const { id: stationId, period } = req.params;
  if (!['daily', 'monthly'].includes(period)) {
    return res.status(400).json({ error: 'period must be daily or monthly' });
  }

  const filter = { station_id: stationId, period };
  for (const bound of ['from', 'to']) {
    if (!req.query[bound]) continue;
    const date = new Date(req.query[bound]);
    if (Number.isNaN(date.getTime())) {
      return res.status(400).json({ error: `Invalid ${bound} date` });
    }
    filter.date_time = filter.date_time || {};
    filter.date_time[bound === 'from' ? '$gte' : '$lte'] = date;
  }

  const requestedLimit = Number.parseInt(req.query.limit, 10) || 5000;
  const limit = Math.min(Math.max(requestedLimit, 1), 10000);

  try {
    const records = await StationArchive.find(filter)
      .sort({ date_time: -1 })
      .limit(limit)
      .select(`-_id ${ARCHIVE_FIELDS.join(' ')}`)
      .lean();
    // The figures only, not database bookkeeping (_id, __v, source, timestamps).
    return res.json(records.map(record => ({
      ...Object.fromEntries(ARCHIVE_FIELDS.filter(field => record[field] !== undefined).map(field => [field, record[field]])),
      date_time: record.date_time.toISOString().slice(0, 19).replace('T', ' ')
    })));
  } catch (error) {
    console.error('Error fetching archived water data:', error);
    return res.status(500).json({ error: 'Failed to fetch archived water data' });
  }
};

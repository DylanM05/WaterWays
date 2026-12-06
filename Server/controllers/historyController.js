const { brotliCompress, constants: zlibConstants, gzip } = require('node:zlib');
const { promisify } = require('node:util');
const axios = require('axios');
const StationArchive = require('../models/StationArchive');
const StationData = require('../models/StationData');
const { boundedCache } = require('../utilities/boundedCache');
const { normalizeStationId } = require('../utilities/stationIds');
const { cleanReadings, plausibleDischarge, plausibleLevel } = require('../utilities/waterQuality');
const { dailyFromHourly } = require('../utilities/rollups');

const gzipAsync = promisify(gzip);
const brAsync = promisify(brotliCompress);
const BR_OPTS = { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } };

// Archives only change once a day, so an hour of caching costs little freshness.
const historyCache = boundedCache({ stdTTL: 3600, maxKeys: 5000, useClones: false });
const historyPending = new Map();

const METRICS = ['water_level', 'discharge'];
const INTERVALS = ['day', 'week', 'month', 'year', 'season'];
const MAX_DAILY_SPAN_DAYS = 400;
const DAY_MS = 24 * 60 * 60 * 1000;

const dayKey = date => date.toISOString().slice(0, 10);
const monthKey = date => `${date.toISOString().slice(0, 7)}-01`;
const yearKey = date => `${date.getUTCFullYear()}-01-01`;

function weekKey(date) {
  const monday = new Date(date);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return dayKey(monday);
}

const round = value => Math.round(value * 1000) / 1000;

function parseDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || dayKey(date) !== value ? null : date;
}

/** Deduplicates concurrent loads for the same cache key and stores the result in a bounded cache. */
function cachedLoad(cache, pending, key, load) {
  const hit = cache.get(key);
  if (hit !== undefined) return Promise.resolve(hit);
  let inflight = pending.get(key);
  if (!inflight) {
    inflight = Promise.resolve()
      .then(load)
      .then(value => {
        if (value !== undefined) cache.set(key, value);
        return value;
      })
      .finally(() => pending.delete(key));
    pending.set(key, inflight);
  }
  return inflight;
}

/** Serializes a JSON payload once and caches its Buffer, ETag, and lazily compressed encodings. */
function encodeJson(value) {
  const json = typeof value === 'string' ? value : JSON.stringify(value);
  return { json, buf: Buffer.from(json), etag: null, gzip: null, br: null };
}

/** Serves a pre-encoded JSON entry with ETag/304 support and cached br/gzip compression. */
async function sendEncoded(req, res, entry) {
  if (!res.send) return res.json(JSON.parse(entry.json));
  res.type?.('application/json');
  const makeTag = req.app?.get?.('etag fn');
  if (makeTag && !res.get?.('ETag')) res.set('ETag', entry.etag ??= makeTag(entry.buf));
  const compressible = req.method === 'GET' && entry.buf.length >= 1024 && !res.get?.('Cache-Control')?.includes('no-transform');
  if (compressible) res.vary?.('Accept-Encoding');
  if (req.fresh) return res.status(304).end();

  if (compressible) {
    const enc = req.acceptsEncodings?.('br', 'gzip', 'deflate', 'identity');
    if (enc === 'br' || enc === 'gzip') {
      let compressed = entry[enc];
      if (!compressed) {
        compressed = (enc === 'br' ? brAsync(entry.buf, BR_OPTS) : gzipAsync(entry.buf))
          .then(buf => {
            entry[enc] = buf;
            return buf;
          })
          .catch(() => {
            entry[enc] = null;
            return null;
          });
        entry[enc] = compressed;
      }
      if (!Buffer.isBuffer(compressed)) compressed = await compressed;
      if (compressed) {
        res.type?.('application/json; charset=utf-8');
        res.set('Content-Encoding', enc);
        // Cached JSON text compressed once and served as application/json; Helmet also sets nosniff.
        // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write
        return res.send(compressed);
      }
    }
  }
  // Cached JSON text explicitly served as application/json; Helmet also sets nosniff.
  // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write
  return res.send(req.acceptsEncodings ? entry.buf : entry.json);
}

/** Turns an archive record into a point, or null when the metric has no plausible value. */
function archivePoint(record, metric) {
  const plausible = metric === 'water_level' ? plausibleLevel : plausibleDischarge;
  const average = plausible(record[metric]);
  if (average === null) return null;
  return {
    date: record.date_time,
    average,
    low: plausible(record[`${metric}_min`]) ?? average,
    high: plausible(record[`${metric}_max`]) ?? average,
    count: record.sample_count ?? null
  };
}

/** Averages points that share a key into one point per key, oldest first. */
function groupPoints(points, keyFor) {
  const groups = new Map();
  for (const point of points) {
    const key = keyFor(point.date);
    let group = groups.get(key);
    if (!group) {
      group = { sum: 0, low: point.low, high: point.high, count: 0 };
      groups.set(key, group);
    }
    group.sum += point.average;
    if (point.low < group.low) group.low = point.low;
    if (point.high > group.high) group.high = point.high;
    group.count += 1;
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, group]) => ({
      date: new Date(`${key}T00:00:00.000Z`),
      average: group.sum / group.count,
      low: group.low,
      high: group.high,
      count: group.count
    }));
}

/**
 * Daily means from the daily archive, then from hourly figures (days 8–30), then from raw readings (the
 * last week). Together these cover roughly the last year; older history only exists as monthly means.
 */
function buildDays(archived, hourly, raw, metric) {
  const days = new Map();
  for (const record of archived) {
    const point = archivePoint(record, metric);
    if (point) days.set(dayKey(point.date), point);
  }
  for (const record of dailyFromHourly(hourly)) {
    const point = archivePoint(record, metric);
    if (point && !days.has(dayKey(point.date))) days.set(dayKey(point.date), point);
  }

  const rawPoints = [];
  for (const reading of cleanReadings(raw)) {
    const value = reading[metric];
    if (value !== null && value !== undefined) {
      rawPoints.push({ date: reading.date_time, average: value, low: value, high: value });
    }
  }
  for (const point of groupPoints(rawPoints, dayKey)) {
    const key = dayKey(point.date);
    // A day already in the archive was rolled up from complete raw data.
    if (!days.has(key)) days.set(key, point);
  }

  return [...days.values()].sort((a, b) => a.date - b.date);
}

/** Monthly means from the monthly archive, filled in with months built from daily means. */
function buildMonths(archived, days, metric) {
  const months = new Map();
  for (const record of archived) {
    const point = archivePoint(record, metric);
    if (point) months.set(monthKey(point.date), point);
  }
  for (const point of groupPoints(days, monthKey)) {
    const key = monthKey(point.date);
    if (!months.has(key)) months.set(key, point);
  }

  return [...months.values()].sort((a, b) => a.date - b.date);
}

/** Typical value for each calendar month across every year in the range. */
function seasonalPoints(months) {
  const byMonth = new Map();
  for (const point of months) {
    const month = point.date.getUTCMonth() + 1;
    let group = byMonth.get(month);
    if (!group) {
      group = { sum: 0, count: 0, lowest: point, highest: point };
      byMonth.set(month, group);
    }
    group.sum += point.average;
    group.count += 1;
    if (point.average < group.lowest.average) group.lowest = point;
    if (point.average > group.highest.average) group.highest = point;
  }
  return [...byMonth.entries()]
    .sort(([a], [b]) => a - b)
    .map(([month, group]) => ({
      month,
      average: round(group.sum / group.count),
      low: round(group.lowest.average),
      high: round(group.highest.average),
      lowYear: group.lowest.date.getUTCFullYear(),
      highYear: group.highest.date.getUTCFullYear(),
      count: group.count
    }));
}

function summarize(points) {
  if (!points.length) return null;
  let sum = 0;
  let lowest = points[0];
  let highest = points[0];
  for (const point of points) {
    sum += point.average;
    if (point.low < lowest.low) lowest = point;
    if (point.high > highest.high) highest = point;
  }
  return {
    average: round(sum / points.length),
    low: round(lowest.low),
    lowDate: dayKey(lowest.date),
    high: round(highest.high),
    highDate: dayKey(highest.date)
  };
}

const serialize = point => ({
  date: dayKey(point.date),
  average: round(point.average),
  low: round(point.low),
  high: round(point.high),
  count: point.count
});

/**
 * GET /details/water-history/:id?metric=water_level|discharge&interval=day|week|month|year|season&from=YYYY-MM-DD&to=YYYY-MM-DD
 *
 * Averages archived readings into the requested interval. Daily and weekly intervals are limited to
 * the last year, where daily means exist. "season" returns the typical value for each calendar month
 * across the range, plus the most recent twelve months for comparison.
 */
exports.getWaterHistory = async (req, res) => {
  const stationId = normalizeStationId(req.params.id);
  if (!stationId) {
    return res.status(400).json({ error: 'Invalid station ID' });
  }

  const query = req.query || {};
  const metric = query.metric || 'water_level';
  const interval = query.interval || 'month';

  if (!METRICS.includes(metric)) {
    return res.status(400).json({ error: `metric must be one of ${METRICS.join(', ')}` });
  }
  if (!INTERVALS.includes(interval)) {
    return res.status(400).json({ error: `interval must be one of ${INTERVALS.join(', ')}` });
  }

  const today = new Date(`${dayKey(new Date())}T00:00:00.000Z`);
  const to = query.to ? parseDay(query.to) : today;
  const dailyInterval = interval === 'day' || interval === 'week';
  const earliest = new Date(Date.UTC(1900, 0, 1));
  const defaultFrom = dailyInterval && to ? new Date(to.getTime() - 365 * DAY_MS) : earliest;
  // Nothing is archived before 1900, so earlier starts all share one cache entry.
  const parsedFrom = query.from ? parseDay(query.from) : defaultFrom;
  const from = parsedFrom && parsedFrom < earliest ? earliest : parsedFrom;
  if (!to || !from) {
    return res.status(400).json({ error: 'from and to must be dates formatted YYYY-MM-DD' });
  }
  if (from > to) {
    return res.status(400).json({ error: 'from must be on or before to' });
  }
  if (dailyInterval && (to - from) / DAY_MS > MAX_DAILY_SPAN_DAYS) {
    return res.status(400).json({ error: `Daily and weekly averages are limited to ${MAX_DAILY_SPAN_DAYS} days` });
  }

  // Include the whole final day.
  const toInclusive = new Date(to.getTime() + DAY_MS - 1);
  const cacheKey = `${stationId}:${metric}:${interval}:${dayKey(from)}:${dayKey(to)}`;

  try {
    const entry = await cachedLoad(historyCache, historyPending, cacheKey, async () => {
      const monthStart = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), 1));
      const [dailyArchived, hourlyArchived, raw, monthlyArchived, earliestRecord, latestRaw, latestArchive] = await Promise.all([
        StationArchive.find({ station_id: stationId, period: 'daily', date_time: { $gte: from, $lte: toInclusive } }).lean(),
        StationArchive.find({ station_id: stationId, period: 'hourly', date_time: { $gte: from, $lte: toInclusive } }).sort({ date_time: 1 }).lean(),
        StationData.find({ station_id: stationId, date_time: { $gte: from, $lte: toInclusive } })
          .sort({ date_time: 1 })
          .select('date_time water_level discharge -_id')
          .lean(),
        dailyInterval
          ? Promise.resolve([])
          : StationArchive.find({
              station_id: stationId,
              period: 'monthly',
              date_time: { $gte: monthStart, $lte: toInclusive }
            }).lean(),
        StationArchive.findOne({ station_id: stationId }).sort({ date_time: 1 }).select('date_time').lean(),
        StationData.findOne({ station_id: stationId }).sort({ date_time: -1 }).select('date_time').lean(),
        StationArchive.findOne({ station_id: stationId }).sort({ date_time: -1 }).select('date_time').lean()
      ]);

      const days = buildDays(dailyArchived, hourlyArchived, raw, metric);
      const latest = latestRaw?.date_time || latestArchive?.date_time;
      const coverage = {
        earliest: earliestRecord ? dayKey(earliestRecord.date_time) : null,
        latest: latest ? dayKey(latest) : null
      };

      let points;
      let seasonal;
      let recent;
      if (interval === 'day') {
        points = days;
      } else if (interval === 'week') {
        points = groupPoints(days, weekKey);
      } else {
        const months = buildMonths(monthlyArchived, days, metric);
        if (interval === 'month') {
          points = months;
        } else if (interval === 'year') {
          points = groupPoints(months, yearKey);
        } else {
          points = months;
          seasonal = seasonalPoints(months);
          const recentStart = new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth() - 11, 1));
          recent = months.filter(point => point.date >= recentStart).map(serialize);
        }
      }

      return encodeJson({
        stationId,
        metric,
        interval,
        from: dayKey(from),
        to: dayKey(to),
        coverage,
        summary: summarize(points),
        points: interval === 'season' ? seasonal : points.map(serialize),
        ...(interval === 'season' ? { recent } : {})
      });
    });

    return await sendEncoded(req, res, entry);
  } catch (error) {
    console.error('Error building water history:', error);
    return res.status(500).json({ error: 'Failed to load water history' });
  }
};

// Official yearly extremes from Environment Canada (HYDAT): each year's highest and lowest instantaneous
// water level and flow, with the date. HYDAT is updated about once a year, so a day of caching is plenty.
const ANNUAL_PEAKS_URL = 'https://api.weather.gc.ca/collections/hydrometric-annual-peaks/items';
const recordsCache = boundedCache({ stdTTL: 24 * 60 * 60, maxKeys: 5000, useClones: false });
const recordsPending = new Map();
const PEAK_METRICS = { 'Water Level': 'water_level', Discharge: 'discharge' };

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Record high and low, typical yearly high and low, and the years covered, per metric (null without data). */
function summarizeAnnualPeaks(features) {
  const peaks = { water_level: { Maximum: [], Minimum: [] }, discharge: { Maximum: [], Minimum: [] } };
  for (const { properties } of features) {
    const metric = PEAK_METRICS[properties?.DATA_TYPE_EN];
    const kind = properties?.PEAK_CODE_EN;
    if (!metric || !peaks[metric][kind]) continue;
    const value = (metric === 'water_level' ? plausibleLevel : plausibleDischarge)(properties.PEAK);
    const date = typeof properties.DATE === 'string' ? properties.DATE.slice(0, 10) : null;
    if (value === null || !date) continue;
    peaks[metric][kind].push({ value: round(value), date });
  }

  const summary = {};
  for (const [metric, { Maximum: highs, Minimum: lows }] of Object.entries(peaks)) {
    if (!highs.length && !lows.length) {
      summary[metric] = null;
      continue;
    }
    const years = [...new Set([...highs, ...lows].map(peak => Number(peak.date.slice(0, 4))))].sort((a, b) => a - b);
    summary[metric] = {
      recordHigh: highs.length ? highs.reduce((max, peak) => (peak.value > max.value ? peak : max)) : null,
      recordLow: lows.length ? lows.reduce((min, peak) => (peak.value < min.value ? peak : min)) : null,
      typicalHigh: highs.length ? round(median(highs.map(peak => peak.value))) : null,
      typicalLow: lows.length ? round(median(lows.map(peak => peak.value))) : null,
      firstYear: years[0],
      lastYear: years[years.length - 1],
      years: years.length
    };
  }
  return summary;
}

/** GET /details/water-records/:id — official record highs and lows for a station (premium, like History). */
exports.getWaterRecords = async (req, res) => {
  const stationId = normalizeStationId(req.params.id);
  if (!stationId) {
    return res.status(400).json({ error: 'Invalid station ID' });
  }

  try {
    const entry = await cachedLoad(recordsCache, recordsPending, stationId, async () => {
      const response = await axios.get(ANNUAL_PEAKS_URL, {
        params: { STATION_NUMBER: stationId, limit: 10000, f: 'json', skipGeometry: true },
        timeout: 30000
      });
      return encodeJson({ stationId, ...summarizeAnnualPeaks(response.data?.features || []) });
    });
    return await sendEncoded(req, res, entry);
  } catch (error) {
    console.error(`Failed to load annual peaks for ${stationId}:`, error.message);
    return res.status(502).json({ error: 'Records are unavailable right now' });
  }
};

exports.summarizeAnnualPeaks = summarizeAnnualPeaks;

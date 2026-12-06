const axios = require('axios');
const StationArchive = require('../models/StationArchive');
const StationData = require('../models/StationData');
const { LruCache, encodeJson, isValidStationId, sendEncoded } = require('../utilities/cache');
const { cleanReadings, median, plausibleDischarge, plausibleLevel } = require('../utilities/waterQuality');
const { dailyFromHourly } = require('../utilities/rollups');

const historyCache = new LruCache({ maxEntries: 500 });
const recordsCache = new LruCache({ maxEntries: 1000 });
const METRICS = ['water_level', 'discharge'];
const INTERVALS = ['day', 'week', 'month', 'year', 'season'];
const MAX_DAILY_SPAN_DAYS = 400;
const DAY_MS = 24 * 60 * 60 * 1000;
const ANNUAL_PEAKS_URL = 'https://api.weather.gc.ca/collections/hydrometric-annual-peaks/items';
const PEAK_METRICS = { 'Water Level': 'water_level', Discharge: 'discharge' };

const dayKey = d => d.toISOString().slice(0, 10);
const monthKey = d => `${d.toISOString().slice(0, 7)}-01`;
const yearKey = d => `${d.getUTCFullYear()}-01-01`;
const round = v => Math.round(v * 1000) / 1000;

function weekKey(date) {
  const m = new Date(date);
  m.setUTCDate(m.getUTCDate() - ((m.getUTCDay() + 6) % 7));
  return dayKey(m);
}

function parseDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || dayKey(date) !== value ? null : date;
}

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

function groupPoints(points, keyFor) {
  const groups = new Map();
  for (const p of points) {
    const key = keyFor(p.date);
    let g = groups.get(key);
    if (!g) { g = { sum: 0, low: p.low, high: p.high, count: 0 }; groups.set(key, g); }
    g.sum += p.average;
    if (p.low < g.low) g.low = p.low;
    if (p.high > g.high) g.high = p.high;
    g.count++;
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, g]) => ({
    date: new Date(`${key}T00:00:00.000Z`), average: g.sum / g.count, low: g.low, high: g.high, count: g.count
  }));
}

function buildDays(archived, hourly, raw, metric) {
  const days = new Map();
  const add = point => { if (point && !days.has(dayKey(point.date))) days.set(dayKey(point.date), point); };
  for (const r of archived) { const p = archivePoint(r, metric); if (p) days.set(dayKey(p.date), p); }
  for (const r of dailyFromHourly(hourly)) add(archivePoint(r, metric));
  const rawPoints = cleanReadings(raw)
    .filter(r => r[metric] != null)
    .map(r => ({ date: r.date_time, average: r[metric], low: r[metric], high: r[metric] }));
  for (const p of groupPoints(rawPoints, dayKey)) add(p);
  return [...days.values()].sort((a, b) => a.date - b.date);
}

function buildMonths(archived, days, metric) {
  const months = new Map();
  for (const r of archived) { const p = archivePoint(r, metric); if (p) months.set(monthKey(p.date), p); }
  for (const p of groupPoints(days, monthKey)) {
    const key = monthKey(p.date);
    if (!months.has(key)) months.set(key, p);
  }
  return [...months.values()].sort((a, b) => a.date - b.date);
}

function seasonalPoints(months) {
  const byMonth = new Map();
  for (const p of months) {
    const m = p.date.getUTCMonth() + 1;
    let g = byMonth.get(m);
    if (!g) { g = { sum: 0, count: 0, low: p, high: p }; byMonth.set(m, g); }
    g.sum += p.average;
    g.count++;
    if (p.average < g.low.average) g.low = p;
    if (p.average > g.high.average) g.high = p;
  }
  return [...byMonth.entries()].sort(([a], [b]) => a - b).map(([month, g]) => ({
    month, average: round(g.sum / g.count),
    low: round(g.low.average), high: round(g.high.average),
    lowYear: g.low.date.getUTCFullYear(), highYear: g.high.date.getUTCFullYear(), count: g.count
  }));
}

function summarize(points) {
  if (!points.length) return null;
  let sum = 0, low = points[0], high = points[0];
  for (const p of points) {
    sum += p.average;
    if (p.low < low.low) low = p;
    if (p.high > high.high) high = p;
  }
  return { average: round(sum / points.length), low: round(low.low), lowDate: dayKey(low.date), high: round(high.high), highDate: dayKey(high.date) };
}

const serialize = p => ({ date: dayKey(p.date), average: round(p.average), low: round(p.low), high: round(p.high), count: p.count });

exports.getWaterHistory = async (req, res) => {
  const stationId = req.params.id;
  const metric = req.query.metric || 'water_level';
  const interval = req.query.interval || 'month';
  if (!isValidStationId(stationId)) return res.status(400).json({ error: 'Invalid station ID' });
  if (!METRICS.includes(metric)) return res.status(400).json({ error: `metric must be one of ${METRICS.join(', ')}` });
  if (!INTERVALS.includes(interval)) return res.status(400).json({ error: `interval must be one of ${INTERVALS.join(', ')}` });

  const today = new Date(`${dayKey(new Date())}T00:00:00.000Z`);
  const to = req.query.to ? parseDay(req.query.to) : today;
  const dailyInterval = interval === 'day' || interval === 'week';
  const from = req.query.from ? parseDay(req.query.from) : (dailyInterval && to ? new Date(to.getTime() - 365 * DAY_MS) : new Date(Date.UTC(1900, 0, 1)));
  if (!to || !from) return res.status(400).json({ error: 'from and to must be dates formatted YYYY-MM-DD' });
  if (from > to) return res.status(400).json({ error: 'from must be on or before to' });
  if (dailyInterval && (to - from) / DAY_MS > MAX_DAILY_SPAN_DAYS) {
    return res.status(400).json({ error: `Daily and weekly averages are limited to ${MAX_DAILY_SPAN_DAYS} days` });
  }

  const toInclusive = new Date(to.getTime() + DAY_MS - 1);
  const cacheKey = `${stationId}:${metric}:${interval}:${dayKey(from)}:${dayKey(to)}`;
  try {
    const entry = await historyCache.cached(cacheKey, 3600, async () => {
      const monthStart = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), 1));
      const [dailyArch, hourlyArch, raw, monthlyArch, earliest, latestRaw, latestArch] = await Promise.all([
        StationArchive.find({ station_id: stationId, period: 'daily', date_time: { $gte: from, $lte: toInclusive } }).lean(),
        StationArchive.find({ station_id: stationId, period: 'hourly', date_time: { $gte: from, $lte: toInclusive } }).sort({ date_time: 1 }).lean(),
        StationData.find({ station_id: stationId, date_time: { $gte: from, $lte: toInclusive } }).sort({ date_time: 1 }).select('date_time water_level discharge -_id').lean(),
        dailyInterval ? Promise.resolve([]) : StationArchive.find({ station_id: stationId, period: 'monthly', date_time: { $gte: monthStart, $lte: toInclusive } }).lean(),
        StationArchive.findOne({ station_id: stationId }).sort({ date_time: 1 }).select('date_time').lean(),
        StationData.findOne({ station_id: stationId }).sort({ date_time: -1 }).select('date_time').lean(),
        StationArchive.findOne({ station_id: stationId }).sort({ date_time: -1 }).select('date_time').lean()
      ]);

      const days = buildDays(dailyArch, hourlyArch, raw, metric);
      const latest = latestRaw?.date_time || latestArch?.date_time;
      const coverage = { earliest: earliest ? dayKey(earliest.date_time) : null, latest: latest ? dayKey(latest) : null };

      let points, seasonal, recent;
      if (interval === 'day') points = days;
      else if (interval === 'week') points = groupPoints(days, weekKey);
      else {
        const months = buildMonths(monthlyArch, days, metric);
        points = interval === 'year' ? groupPoints(months, yearKey) : months;
        if (interval === 'season') {
          seasonal = seasonalPoints(months);
          const recentStart = new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth() - 11, 1));
          recent = months.filter(p => p.date >= recentStart).map(serialize);
        }
      }
      return encodeJson({
        stationId, metric, interval, from: dayKey(from), to: dayKey(to), coverage,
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

function summarizeAnnualPeaks(features) {
  const peaks = { water_level: { Maximum: [], Minimum: [] }, discharge: { Maximum: [], Minimum: [] } };
  for (const { properties: p } of features) {
    const metric = PEAK_METRICS[p?.DATA_TYPE_EN];
    const kind = p?.PEAK_CODE_EN;
    if (!metric || !peaks[metric][kind]) continue;
    const value = (metric === 'water_level' ? plausibleLevel : plausibleDischarge)(p.PEAK);
    const date = typeof p.DATE === 'string' ? p.DATE.slice(0, 10) : null;
    if (value !== null && date) peaks[metric][kind].push({ value: round(value), date });
  }
  const summary = {};
  for (const [metric, { Maximum: highs, Minimum: lows }] of Object.entries(peaks)) {
    if (!highs.length && !lows.length) { summary[metric] = null; continue; }
    const years = [...new Set([...highs, ...lows].map(p => Number(p.date.slice(0, 4))))].sort((a, b) => a - b);
    summary[metric] = {
      recordHigh: highs.length ? highs.reduce((a, b) => (b.value > a.value ? b : a)) : null,
      recordLow: lows.length ? lows.reduce((a, b) => (b.value < a.value ? b : a)) : null,
      typicalHigh: highs.length ? round(median(highs.map(p => p.value))) : null,
      typicalLow: lows.length ? round(median(lows.map(p => p.value))) : null,
      firstYear: years[0], lastYear: years.at(-1), years: years.length
    };
  }
  return summary;
}

exports.getWaterRecords = async (req, res) => {
  const stationId = String(req.params.id || '').toUpperCase();
  if (!/^[A-Z0-9]{5,10}$/.test(stationId)) return res.status(400).json({ error: 'Invalid station ID' });
  try {
    const entry = await recordsCache.cached(stationId, 86400, async () => {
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

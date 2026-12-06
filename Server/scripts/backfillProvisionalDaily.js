const axios = require('axios');
const StationCoordinates = require('../models/StationCoordinates');
const StationData = require('../models/StationData');
const StationArchive = require('../models/StationArchive');
const { formatUtcTimestamp } = require('../utilities/cache');
const { allStationIds, runPool, runScript } = require('../utilities/database');
const { cleanReadings } = require('../utilities/waterQuality');
const { dailyFromHourly, hourlyFromReadings } = require('../utilities/rollups');

const WATER_OFFICE_URL = 'https://wateroffice.ec.gc.ca/services/real_time_data/csv/inline';
const LEVEL_PARAM = '46';
const DISCHARGE_PARAM = '47';
const WINDOW_DAYS = 590;
const SOURCE = 'wateroffice-provisional';
const DAY_MS = 24 * 60 * 60 * 1000;
const USAGE = 'Usage: node scripts/backfillProvisionalDaily.js <stationId|--all> [--dry-run] [--concurrency N] [--pause MS]';
const settings = { concurrency: 8, pauseMs: 0, retryWaitsMs: [5000, 10000, 20000, 40000, 60000] };

const monthStart = (d, offset = 0) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1));
const dayStart = d => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function parseReadings(csv, start, end) {
  const readings = new Map();
  for (const line of csv.split('\n').slice(1)) {
    const [, time, param, rawValue] = line.split(',');
    const value = Number.parseFloat(rawValue);
    const date_time = new Date(time);
    if (!Number.isFinite(value) || Number.isNaN(date_time.getTime()) || date_time < start || date_time >= end) continue;
    const key = date_time.getTime();
    let rec = readings.get(key);
    if (!rec) { rec = { date_time, water_level: null, discharge: null }; readings.set(key, rec); }
    if (param === LEVEL_PARAM) rec.water_level = value;
    if (param === DISCHARGE_PARAM) rec.discharge = value;
  }
  return [...readings.values()].sort((a, b) => a.date_time - b.date_time);
}

async function fetchReadings(stationId, start, end) {
  const query = [['stations[]', stationId], ['parameters[]', LEVEL_PARAM], ['parameters[]', DISCHARGE_PARAM],
    ['start_date', formatUtcTimestamp(start)], ['end_date', formatUtcTimestamp(end)]]
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
  for (let attempt = 0; ; attempt++) {
    try {
      if (settings.pauseMs) await wait(settings.pauseMs);
      const { data } = await axios.get(`${WATER_OFFICE_URL}?${query}`, { responseType: 'text', timeout: 60000 });
      return parseReadings(data, start, end);
    } catch (error) {
      if (attempt >= settings.retryWaitsMs.length) throw error;
      await wait(settings.retryWaitsMs[attempt]);
    }
  }
}

const dailyMeans = readings => dailyFromHourly(hourlyFromReadings(cleanReadings(readings)));

async function backfillStation(stationId, dryRun) {
  const now = new Date();
  const [recentMonths, earliestRaw, earliestHourly] = await Promise.all([
    StationArchive.find({ station_id: stationId, period: 'monthly' }).sort({ date_time: -1 }).limit(36).select('date_time water_level discharge').lean(),
    StationData.findOne({ station_id: stationId }).sort({ date_time: 1 }).select('date_time').lean(),
    StationArchive.findOne({ station_id: stationId, period: 'hourly' }).sort({ date_time: 1 }).select('date_time').lean()
  ]);

  let from = dayStart(new Date(now.getTime() - WINDOW_DAYS * DAY_MS));
  const latestMonthly = recentMonths.find(r => r.water_level != null || r.discharge != null);
  if (latestMonthly && monthStart(latestMonthly.date_time, 1) > from) from = monthStart(latestMonthly.date_time, 1);
  const collected = [earliestRaw, earliestHourly].filter(Boolean).map(r => r.date_time);
  const end = collected.length ? dayStart(new Date(Math.min(...collected))) : dayStart(now);

  let written = 0, days = 0;
  for (; from < end; from = monthStart(from, 1)) {
    const chunkEnd = new Date(Math.min(monthStart(from, 1).getTime(), end.getTime()));
    const existing = await StationArchive.countDocuments({ station_id: stationId, period: 'daily', date_time: { $gte: from, $lt: chunkEnd } });
    if (existing >= Math.round((chunkEnd - from) / DAY_MS)) continue;

    const means = dailyMeans(await fetchReadings(stationId, from, chunkEnd));
    days += means.length;
    if (dryRun || !means.length) continue;

    const res = await StationArchive.bulkWrite(means.map(m => ({
      updateOne: {
        filter: { station_id: stationId, period: 'daily', date_time: m.date_time },
        update: { $setOnInsert: { station_id: stationId, period: 'daily', source: SOURCE, ...m } },
        upsert: true
      }
    })), { ordered: false });
    written += res.upsertedCount || 0;
  }
  return { days, written };
}

if (require.main === module) {
  runScript(async () => {
    const args = process.argv.slice(2);
    const dryRun = args.includes('--dry-run');
    const option = name => {
      const idx = args.indexOf(name);
      if (idx === -1) return undefined;
      const val = Number(args[idx + 1]);
      if (!Number.isInteger(val) || val < 0) throw new Error(USAGE);
      args.splice(idx, 2);
      return val;
    };
    settings.concurrency = option('--concurrency') || settings.concurrency;
    settings.pauseMs = option('--pause') ?? settings.pauseMs;
    const target = args.find(arg => arg !== '--dry-run');
    if (!target || (target !== '--all' && !/^[A-Za-z0-9]+$/.test(target))) throw new Error(USAGE);

    const stationIds = target === '--all' ? await allStationIds(StationCoordinates, { realtime: { $ne: false } }) : [target.toUpperCase()];
    let finished = 0, totalWritten = 0, failures = 0;
    await runPool(stationIds, settings.concurrency, async stationId => {
      try {
        const { days, written } = await backfillStation(stationId, dryRun);
        totalWritten += written;
        console.log(`[${++finished}/${stationIds.length}] ${stationId}: ${days} days found${dryRun ? '' : `, ${written} written`}`);
      } catch (error) {
        failures++;
        console.error(`[${++finished}/${stationIds.length}] ${stationId} failed: ${error.message}`);
      }
    });
    console.log(dryRun
      ? `Dry run finished; nothing was written. ${failures} station(s) failed.`
      : `Provisional daily backfill finished: ${totalWritten} days written, ${failures} station(s) failed. Rerun to retry failures.`);
  });
}

module.exports = { backfillStation, dailyMeans, parseReadings, settings, WINDOW_DAYS };

const cron = require('node-cron');
const StationCoordinates = require('../models/StationCoordinates');
const StationData = require('../models/StationData');
const StationArchive = require('../models/StationArchive');
const { allStationIds, runPool } = require('./database');
const { fetchRealtimeNetwork, upsertRealtimeData } = require('./hydrometricData');
const { dailyFromHourly, hourlyFromReadings } = require('./rollups');
const { cleanReadings } = require('./waterQuality');
const logger = require('./logger');

const REALTIME_LOOKBACK_HOURS = 6;
const RAW_RETENTION_DAYS = 7;
const HOURLY_RETENTION_DAYS = 30;
const DAILY_RETENTION_MONTHS = 12;
const ROLLUP_CONCURRENCY = 4;
const UPSERT_CHUNK = 5000;
const BULK_SIZE = 1000;

let realtimeRunActive = false;
let archiveRunActive = false;

const utcDayStart = d => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const insertFigure = (station_id, period, source, figure) => ({
  updateOne: {
    filter: { station_id, period, date_time: figure.date_time },
    update: { $setOnInsert: { station_id, period, source, ...figure } },
    upsert: true
  }
});

async function runRealtimeSync() {
  if (realtimeRunActive) return logger.info('Skipping realtime sync because a previous run is still active.');
  realtimeRunActive = true;
  const startedAt = Date.now();
  try {
    const listed = new Set(await allStationIds(StationCoordinates));
    const endDate = new Date();
    const startDate = new Date(endDate.getTime() - REALTIME_LOOKBACK_HOURS * 3600e3);
    const records = (await fetchRealtimeNetwork(startDate, endDate)).filter(r => listed.has(r.station_id));
    let inserted = 0, modified = 0;
    for (let i = 0; i < records.length; i += UPSERT_CHUNK) {
      const res = await upsertRealtimeData(records.slice(i, i + UPSERT_CHUNK));
      inserted += res.inserted;
      modified += res.modified;
    }
    const stations = new Set(records.map(r => r.station_id)).size;
    logger.info(`Realtime sync completed: ${records.length} readings from ${stations} of ${listed.size} stations, ${inserted} inserted, ${modified} changed; ${Math.round((Date.now() - startedAt) / 1000)} seconds.`);
    return { readings: records.length, stations, inserted, modified };
  } catch (error) {
    logger.error(`Realtime sync failed: ${error.message}`);
  } finally {
    realtimeRunActive = false;
  }
}

async function rollupStations(Model, filter, period, source, transform, select) {
  const stationIds = await Model.distinct('station_id', filter);
  let written = 0;
  await runPool(stationIds, ROLLUP_CONCURRENCY, async stationId => {
    let q = Model.find({ station_id: stationId, ...filter }).sort({ date_time: 1 });
    if (select) q = q.select(select);
    const figures = transform(await q.lean());
    if (figures.length) {
      const res = await StationArchive.bulkWrite(figures.map(f => insertFigure(stationId, period, source, f)), { ordered: false });
      written += res.upsertedCount || 0;
    }
    await Model.deleteMany({ station_id: stationId, ...filter });
  });
  return { stations: stationIds.length, written };
}

const rollupRawToHourly = rawCutoff => rollupStations(
  StationData, { date_time: { $type: 'date', $lt: rawCutoff } }, 'hourly', 'realtime-rollup',
  rows => hourlyFromReadings(cleanReadings(rows)), '-_id date_time water_level discharge'
);

const rollupHourlyToDaily = hourlyCutoff => rollupStations(
  StationArchive, { period: 'hourly', date_time: { $lt: hourlyCutoff } }, 'daily', 'hourly-rollup', dailyFromHourly
);

async function rollupDailyToMonthly(monthCutoff) {
  const cursor = StationArchive.aggregate([
    { $match: { period: 'daily', date_time: { $lt: monthCutoff } } },
    { $group: {
      _id: { station_id: '$station_id', date_time: { $dateTrunc: { date: '$date_time', unit: 'month', timezone: 'UTC' } } },
      water_level: { $avg: '$water_level' }, water_level_min: { $min: '$water_level_min' }, water_level_max: { $max: '$water_level_max' },
      discharge: { $avg: '$discharge' }, discharge_min: { $min: '$discharge_min' }, discharge_max: { $max: '$discharge_max' },
      sample_count: { $sum: '$sample_count' }
    } }
  ], { allowDiskUse: true }).cursor({ batchSize: BULK_SIZE });

  let ops = [];
  for await (const { _id: { station_id, date_time }, ...fig } of cursor) {
    ops.push(insertFigure(station_id, 'monthly', 'daily-rollup', { date_time, ...fig }));
    if (ops.length === BULK_SIZE) { await StationArchive.bulkWrite(ops, { ordered: false }); ops = []; }
  }
  if (ops.length) await StationArchive.bulkWrite(ops, { ordered: false });
  await StationArchive.deleteMany({ period: 'daily', date_time: { $lt: monthCutoff } });
}

async function runArchiveMaintenance() {
  if (archiveRunActive) return logger.info('Skipping archive maintenance because a previous run is still active.');
  archiveRunActive = true;
  try {
    const today = utcDayStart(new Date());
    const rawCutoff = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - RAW_RETENTION_DAYS));
    const hourlyCutoff = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - HOURLY_RETENTION_DAYS));
    const monthlyCutoff = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - DAILY_RETENTION_MONTHS, 1));
    const hourly = await rollupRawToHourly(rawCutoff);
    const daily = await rollupHourlyToDaily(hourlyCutoff);
    await rollupDailyToMonthly(monthlyCutoff);
    logger.info(`Archive maintenance completed: ${hourly.written} hourly figures from ${hourly.stations} stations (readings before ${rawCutoff.toISOString()}), ${daily.written} daily figures from ${daily.stations} stations (hours before ${hourlyCutoff.toISOString()}), daily before ${monthlyCutoff.toISOString()} rolled into months.`);
  } catch (error) {
    logger.error(`Archive maintenance failed: ${error.message}`);
  } finally {
    archiveRunActive = false;
  }
}

async function startScheduler() {
  await Promise.all([StationData.init(), StationArchive.init()]);
  cron.schedule('*/10 * * * *', runRealtimeSync);
  cron.schedule('15 3 * * *', runArchiveMaintenance);
  logger.info(`Hydrometric realtime sync scheduled every ten minutes with a ${REALTIME_LOOKBACK_HOURS}-hour lookback; archive maintenance scheduled daily.`);
  runRealtimeSync();
  runArchiveMaintenance();
}

module.exports = { rollupHourlyToDaily, rollupRawToHourly, runArchiveMaintenance, runRealtimeSync, startScheduler };

const cron = require('node-cron');
const StationCoordinates = require('../models/StationCoordinates');
const StationData = require('../models/StationData');
const StationArchive = require('../models/StationArchive');
const { allStationIds, runPool } = require('./database');
const { fetchRealtimeNetwork, upsertRealtimeData } = require('./hydrometricData');
const { dailyFromHourly, hourlyFromReadings } = require('./rollups');
const { cleanReadings } = require('./waterQuality');
const logger = require('./logger');

// Environment Canada often publishes readings an hour or more late, in batches; a short window never sees them.
const REALTIME_LOOKBACK_HOURS = 6;
// Five-minute readings for a week, hourly figures to 30 days, daily to 12 months, then monthly.
// Charts over 30 days show about 500 points, so hourly figures past a week look the same.
const RAW_RETENTION_DAYS = 7;
const HOURLY_RETENTION_DAYS = 30;
const DAILY_RETENTION_MONTHS = 12;
const ROLLUP_CONCURRENCY = 4;
const UPSERT_CHUNK = 5000;
const BULK_SIZE = 1000;
let realtimeRunActive = false;
let archiveRunActive = false;

const utcDayStart = date => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));

// Never replaces an existing figure, so a rerun (or readings fetched again later) can't change it.
const insertFigure = (station_id, period, source, figure) => ({
    updateOne: {
        filter: { station_id, period, date_time: figure.date_time },
        update: { $setOnInsert: { station_id, period, source, ...figure } },
        upsert: true
    }
});

async function runRealtimeSync() {
    if (realtimeRunActive) {
        logger.info('Skipping realtime sync because a previous run is still active.');
        return;
    }

    realtimeRunActive = true;
    const startedAt = Date.now();

    try {
        const listed = new Set(await allStationIds(StationCoordinates));
        const endDate = new Date();
        const startDate = new Date(endDate.getTime() - REALTIME_LOOKBACK_HOURS * 60 * 60 * 1000);

        // One paged query for the whole network. The window overlaps the previous runs', so a failed run is
        // covered by the next one.
        const records = (await fetchRealtimeNetwork(startDate, endDate)).filter(record => listed.has(record.station_id));
        let inserted = 0;
        let modified = 0;
        for (let start = 0; start < records.length; start += UPSERT_CHUNK) {
            const result = await upsertRealtimeData(records.slice(start, start + UPSERT_CHUNK));
            inserted += result.inserted;
            modified += result.modified;
        }

        const reporting = new Set(records.map(record => record.station_id)).size;
        logger.info(`Realtime sync completed: ${records.length} readings from ${reporting} of ${listed.size} stations, ${inserted} inserted, ${modified} changed; ${Math.round((Date.now() - startedAt) / 1000)} seconds.`);
        return { readings: records.length, stations: reporting, inserted, modified };
    } catch (error) {
        logger.error(`Realtime sync failed: ${error.message}`);
    } finally {
        realtimeRunActive = false;
    }
}

// Each roll-up goes station by station, from the station ids alone, so every query uses an index that
// starts with the station; a network-wide date query would need a date index kept just for these jobs.
async function rollupStations(Model, olderThanCutoff, period, source, transform, select) {
    const stationIds = await Model.distinct('station_id');
    let stations = 0;
    let written = 0;
    await runPool(stationIds, ROLLUP_CONCURRENCY, async stationId => {
        let query = Model.find({ station_id: stationId, ...olderThanCutoff }).sort({ date_time: 1 });
        if (select) query = query.select(select);
        const rows = await query.lean();
        if (!rows.length) return;
        stations++;
        const figures = transform(rows);
        if (figures.length) {
            const result = await StationArchive.bulkWrite(
                figures.map(figure => insertFigure(stationId, period, source, figure)),
                { ordered: false }
            );
            written += result.upsertedCount || 0;
        }
        // Only after this station's rolled-up figures are stored.
        await Model.deleteMany({ station_id: stationId, ...olderThanCutoff });
    });
    return { stations, written };
}

/** Rolls each station's five-minute readings before the cutoff into hourly figures, then deletes them. */
// Spikes are dropped first, as they are when charts read raw readings, so they can't skew an hour's max.
const rollupRawToHourly = rawCutoff => rollupStations(
    StationData,
    { date_time: { $type: 'date', $lt: rawCutoff } },
    'hourly',
    'realtime-rollup',
    readings => hourlyFromReadings(cleanReadings(readings)),
    '-_id date_time water_level discharge'
);

/** Rolls each station's hourly figures before the cutoff into daily ones, then deletes them. */
const rollupHourlyToDaily = hourlyCutoff => rollupStations(
    StationArchive,
    { period: 'hourly', date_time: { $lt: hourlyCutoff } },
    'daily',
    'hourly-rollup',
    dailyFromHourly
);

/** Rolls each station's daily figures before the cutoff into monthly ones, then deletes them. */
async function rollupDailyToMonthly(monthCutoff) {
    const olderThanCutoff = { period: 'daily', date_time: { $lt: monthCutoff } };
    const stationIds = await StationArchive.distinct('station_id');
    await runPool(stationIds, ROLLUP_CONCURRENCY, async stationId => {
        const cursor = StationArchive.aggregate([
            { $match: { station_id: stationId, ...olderThanCutoff } },
            {
                $group: {
                    _id: {
                        station_id: '$station_id',
                        date_time: { $dateTrunc: { date: '$date_time', unit: 'month', timezone: 'UTC' } }
                    },
                    water_level: { $avg: '$water_level' },
                    water_level_min: { $min: '$water_level_min' },
                    water_level_max: { $max: '$water_level_max' },
                    discharge: { $avg: '$discharge' },
                    discharge_min: { $min: '$discharge_min' },
                    discharge_max: { $max: '$discharge_max' },
                    sample_count: { $sum: '$sample_count' }
                }
            }
        ]).cursor({ batchSize: BULK_SIZE });

        let operations = [];
        for await (const { _id: { station_id, date_time }, ...figure } of cursor) {
            operations.push(insertFigure(station_id, 'monthly', 'daily-rollup', { date_time, ...figure }));
            if (operations.length === BULK_SIZE) {
                await StationArchive.bulkWrite(operations, { ordered: false });
                operations = [];
            }
        }
        if (operations.length) await StationArchive.bulkWrite(operations, { ordered: false });
        // Only after this station's months are stored.
        await StationArchive.deleteMany({ station_id: stationId, ...olderThanCutoff });
    });
}

async function runArchiveMaintenance() {
    if (archiveRunActive) {
        logger.info('Skipping archive maintenance because a previous run is still active.');
        return;
    }

    archiveRunActive = true;
    try {
        const today = utcDayStart(new Date());
        const rawCutoff = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - RAW_RETENTION_DAYS));
        const hourlyCutoff = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - HOURLY_RETENTION_DAYS));
        const monthlyCutoff = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - DAILY_RETENTION_MONTHS, 1));

        const hourly = await rollupRawToHourly(rawCutoff);
        const daily = await rollupHourlyToDaily(hourlyCutoff);
        await rollupDailyToMonthly(monthlyCutoff);

        logger.info(`Archive maintenance completed: ${hourly.written} hourly figures from ${hourly.stations} stations (readings before ${rawCutoff.toISOString()}), `
            + `${daily.written} daily figures from ${daily.stations} stations (hours before ${hourlyCutoff.toISOString()}), daily before ${monthlyCutoff.toISOString()} rolled into months.`);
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

module.exports = { rollupDailyToMonthly, rollupHourlyToDaily, rollupRawToHourly, runArchiveMaintenance, runRealtimeSync, startScheduler };

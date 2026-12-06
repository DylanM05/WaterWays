const axios = require('axios');
const StationCoordinates = require('../models/StationCoordinates');
const StationArchive = require('../models/StationArchive');
const { allStationIds, runPool, runScript } = require('../utilities/database');

const COLLECTION_URL = 'https://api.weather.gc.ca/collections/hydrometric-monthly-mean/items';
const PAGE_SIZE = 1000;
const MAX_PAGES = 200;

async function importStationMonthlyMeans(stationId, cutoff) {
    let imported = 0;

    for (let offset = 0, pages = 0; pages < MAX_PAGES; pages++) {
        const response = await axios.get(COLLECTION_URL, {
            params: { STATION_NUMBER: stationId, sortby: '-DATE', limit: PAGE_SIZE, offset, f: 'json' },
            timeout: 30000
        });
        const features = response.data?.features || [];
        if (!features.length) break;

        const operations = features.flatMap(feature => {
            const properties = feature.properties || {};
            const date_time = new Date(`${properties.DATE}-01T00:00:00.000Z`);
            if (!properties.STATION_NUMBER || Number.isNaN(date_time.getTime()) || date_time >= cutoff) return [];

            return [{
                updateOne: {
                    filter: { station_id: stationId, period: 'monthly', date_time },
                    update: {
                        $set: {
                            station_id: stationId,
                            period: 'monthly',
                            date_time,
                            water_level: typeof properties.MONTHLY_MEAN_LEVEL === 'number' ? properties.MONTHLY_MEAN_LEVEL : null,
                            water_level_min: null,
                            water_level_max: null,
                            discharge: typeof properties.MONTHLY_MEAN_DISCHARGE === 'number' ? properties.MONTHLY_MEAN_DISCHARGE : null,
                            discharge_min: null,
                            discharge_max: null,
                            sample_count: null,
                            source: 'hydat-monthly-mean'
                        }
                    },
                    upsert: true
                }
            }];
        });

        if (operations.length) {
            const result = await StationArchive.bulkWrite(operations, { ordered: false });
            imported += (result.upsertedCount || 0) + (result.modifiedCount || 0);
        }

        if (features.length < PAGE_SIZE) break;
        offset += features.length;
    }

    return imported;
}

if (require.main === module) {
    runScript(async (_db, target) => {
        const now = new Date();
        const cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 12, 1));
        const stationIds = target === '--all' ? await allStationIds(StationCoordinates) : [target];
        let imported = 0;

        await runPool(stationIds, 2, async stationId => {
            try {
                const count = await importStationMonthlyMeans(stationId, cutoff);
                imported += count;
                console.log(`Imported ${count} monthly archive records for ${stationId}.`);
            } catch (error) {
                console.error(`Historical backfill failed for ${stationId}: ${error.message}`);
            }
        });

        console.log(`Historical monthly backfill finished: ${imported} records across ${stationIds.length} station(s).`);
    }, {
        logTarget: true,
        prepare: () => {
            const target = process.argv[2];
            if (!target || (target !== '--all' && !/^[A-Za-z0-9]+$/.test(target))) {
                throw new Error('Usage: node scripts/backfillHydrometricHistory.js <stationId|--all>');
            }
            return target;
        }
    });
}

module.exports = { importStationMonthlyMeans, MAX_PAGES };

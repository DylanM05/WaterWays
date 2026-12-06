const StationData = require('../models/StationData');
const { runScript } = require('../utilities/database');
const { DISCHARGE_LIMIT, LEVEL_MAX, LEVEL_MIN } = require('../utilities/waterQuality');

// Nulls stored sentinel values (e.g. -99999) so charts, averages and archives ignore them.
// Prints the counts by default; pass --apply to clear them.
// Usage: node scripts/cleanImplausibleReadings.js [--apply]
const implausibleLevel = { $or: [{ water_level: { $lte: LEVEL_MIN } }, { water_level: { $gte: LEVEL_MAX } }] };
const implausibleDischarge = { $or: [{ discharge: { $lte: -DISCHARGE_LIMIT } }, { discharge: { $gte: DISCHARGE_LIMIT } }] };

/** Counts implausible readings and, with apply, clears them. Returns the counts and what was cleared. */
async function cleanImplausibleReadings({ apply = false } = {}) {
    const [levelCount, dischargeCount, levelStations, dischargeStations] = await Promise.all([
        StationData.countDocuments(implausibleLevel),
        StationData.countDocuments(implausibleDischarge),
        StationData.distinct('station_id', implausibleLevel),
        StationData.distinct('station_id', implausibleDischarge)
    ]);
    console.log(`Implausible water levels: ${levelCount} across ${levelStations.length} station(s).`);
    console.log(`Implausible discharges: ${dischargeCount} across ${dischargeStations.length} station(s).`);
    if (!apply) {
        console.log('Dry run; pass --apply to clear these readings.');
        return { levelCount, dischargeCount, levelsCleared: 0, dischargesCleared: 0 };
    }

    const [levels, discharges] = await Promise.all([
        StationData.updateMany(implausibleLevel, { $set: { water_level: null } }),
        StationData.updateMany(implausibleDischarge, { $set: { discharge: null } })
    ]);
    console.log(`Cleared ${levels.modifiedCount} water level(s) and ${discharges.modifiedCount} discharge(s).`);
    return { levelCount, dischargeCount, levelsCleared: levels.modifiedCount, dischargesCleared: discharges.modifiedCount };
}

if (require.main === module) {
    const apply = process.argv.includes('--apply');
    runScript(() => cleanImplausibleReadings({ apply }), { logTarget: true, apply });
}

module.exports = { cleanImplausibleReadings, implausibleDischarge, implausibleLevel };

const StationData = require('../models/StationData');
const { runScript } = require('../utilities/database');
const { DISCHARGE_LIMIT, LEVEL_MAX, LEVEL_MIN } = require('../utilities/waterQuality');

const implausibleLevel = { $or: [{ water_level: { $lte: LEVEL_MIN } }, { water_level: { $gte: LEVEL_MAX } }] };
const implausibleDischarge = { $or: [{ discharge: { $lte: -DISCHARGE_LIMIT } }, { discharge: { $gte: DISCHARGE_LIMIT } }] };

runScript(async () => {
  const dryRun = process.argv.includes('--dry-run');
  const [lc, dc, ls, ds] = await Promise.all([
    StationData.countDocuments(implausibleLevel),
    StationData.countDocuments(implausibleDischarge),
    StationData.distinct('station_id', implausibleLevel),
    StationData.distinct('station_id', implausibleDischarge)
  ]);
  console.log(`Implausible water levels: ${lc} across ${ls.length} station(s).`);
  console.log(`Implausible discharges: ${dc} across ${ds.length} station(s).`);
  if (dryRun) return;
  const [levels, discharges] = await Promise.all([
    StationData.updateMany(implausibleLevel, { $set: { water_level: null } }),
    StationData.updateMany(implausibleDischarge, { $set: { discharge: null } })
  ]);
  console.log(`Cleared ${levels.modifiedCount} water level(s) and ${discharges.modifiedCount} discharge(s).`);
});

const Favorite = require('../models/Favorite');
const StationCoordinates = require('../models/StationCoordinates');
const { runScript } = require('../utilities/database');
const { splitStationName } = require('../utilities/riverNames');
const { riverFavoriteId } = require('../controllers/favoritesController');

function mostCommon(values) {
  const counts = new Map();
  let best, bestCount = 0;
  for (const v of values) {
    const n = (counts.get(v) || 0) + 1;
    counts.set(v, n);
    if (n > bestCount) { best = v; bestCount = n; }
  }
  return best;
}

async function migrateRiverFavorites({ apply = false } = {}) {
  const favorites = await Favorite.find({ favoriteType: 'river' }).lean();
  const stationIds = [...new Set(favorites.flatMap(f => f.stations.map(s => s.stationId)))];
  const currentNames = new Map((await StationCoordinates.find({ station_id: { $in: stationIds } }).lean()).map(s => [s.station_id, s.stationName]));
  const changes = [];

  for (const fav of favorites) {
    const stations = fav.stations.map(s => {
      const stationName = currentNames.get(s.stationId) || s.stationName;
      return stationName ? { ...s, stationName, section: splitStationName(stationName).section } : s;
    });
    const riverName = mostCommon(stations.filter(s => s.stationName).map(s => splitStationName(s.stationName).riverName));
    if (!riverName || riverName === fav.riverName) continue;

    const stationId = riverFavoriteId(fav.province, riverName);
    const duplicate = stationId !== fav.stationId && Boolean(await Favorite.exists({ userId: fav.userId, stationId }));
    changes.push({ userId: fav.userId, province: fav.province, from: fav.riverName, to: riverName, duplicate });
    if (!apply) continue;
    if (duplicate) await Favorite.deleteOne({ _id: fav._id });
    else await Favorite.updateOne({ _id: fav._id }, { $set: { stationId, riverName, stations } });
  }
  return changes;
}

if (require.main === module) {
  runScript(async () => {
    const apply = process.argv.includes('--apply');
    const changes = await migrateRiverFavorites({ apply });
    for (const c of changes) {
      console.log(`${c.userId} ${c.province}: "${c.from}" -> "${c.to}"${c.duplicate ? ' (already saved; removing old copy)' : ''}`);
    }
    console.log(!changes.length
      ? 'All saved rivers already match the current river names.'
      : apply
        ? `Renamed ${changes.filter(c => !c.duplicate).length} and removed ${changes.filter(c => c.duplicate).length} duplicate saved rivers.`
        : `${changes.length} saved river(s) to update. Dry run; pass --apply to write these changes.`);
  }, 'River favorite migration failed');
}

module.exports = { migrateRiverFavorites };

const StationCoordinates = require('../models/StationCoordinates');
const { splitStationName } = require('../utilities/riverNames');
const { LruCache, encodeJson, sendEncoded } = require('../utilities/cache');

const MAX_QUERY_LENGTH = 100;
const SEARCH_CACHE_TTL_SEC = 5 * 60;
const searchCache = new LruCache({ maxEntries: 500 });
const searchRegex = q => new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');

function readQuery(req, res) {
  const { query } = req.query;
  if (typeof query !== 'string') { res.status(400).json({ error: 'query is required' }); return null; }
  return query.trim().slice(0, MAX_QUERY_LENGTH);
}

const searchHandler = (prefix, load) => async (req, res) => {
  const query = readQuery(req, res);
  if (query === null) return;
  if (!query) return res.json([]);
  try {
    const key = `${prefix}:${query.toLowerCase()}`;
    const entry = await searchCache.cached(key, SEARCH_CACHE_TTL_SEC, async () => encodeJson(await load(query)));
    return await sendEncoded(req, res, entry);
  } catch (error) {
    console.error('Search error:', error);
    return res.status(500).json({ error: 'An error occurred while searching' });
  }
};

exports.searchStationByName = searchHandler('s', query =>
  StationCoordinates.find({ stationName: searchRegex(query) }).limit(20).lean()
);

exports.searchAllRivers = searchHandler('r', async rawQuery => {
  const q = rawQuery.toLowerCase();
  const stations = await StationCoordinates.find({ stationName: searchRegex(q) })
    .select('stationName station_id province').limit(100).lean();
  const grouped = new Map();
  for (const s of stations) {
    const { riverName } = splitStationName(s.stationName);
    if (!riverName.toLowerCase().includes(q)) continue;
    const key = `${s.province}|${riverName}`;
    if (!grouped.has(key)) grouped.set(key, { stationName: riverName, station_id: s.station_id, province: s.province });
  }
  return [...grouped.values()];
});

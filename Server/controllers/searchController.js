const StationCoordinates = require('../models/StationCoordinates');
const { splitStationName } = require('../utilities/riverNames');
const { boundedCache } = require('../utilities/boundedCache');
const { encodeJson, sendEncoded } = require('../utilities/responseCache');

const MAX_QUERY_LENGTH = 100;
// Search runs on every keystroke, and many users type the same prefixes. Holds encoded responses.
const searchCache = boundedCache({ stdTTL: 5 * 60, maxKeys: 500, useClones: false });

// Search text is matched literally; unescaped, it would run as a user-supplied regular expression.
function searchRegex(query) {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
}

function readQuery(req, res) {
  const query = req.query.query;
  if (typeof query !== 'string') {
    res.status(400).json({ error: 'query is required' });
    return null;
  }
  return query.trim().slice(0, MAX_QUERY_LENGTH);
}

exports.searchStationByName = async (req, res) => {
  const searchQuery = readQuery(req, res);
  if (searchQuery === null) return;
  if (!searchQuery) return res.json([]);

  try {
    // Matching ignores case, so differently cased queries share an entry.
    const entry = await searchCache.cached(`s:${searchQuery.toLowerCase()}`, undefined, async () =>
      encodeJson(await StationCoordinates.find({ stationName: searchRegex(searchQuery) }).limit(20).lean()));
    return await sendEncoded(req, res, entry);
  } catch (error) {
    console.error('Search error:', error);
    res.status(500).json({ error: 'An error occurred while searching' });
  }
};

exports.searchAllRivers = async (req, res) => {
  const rawQuery = readQuery(req, res);
  if (rawQuery === null) return;
  if (!rawQuery) return res.json([]);

  try {
    const searchQuery = rawQuery.toLowerCase();
    const entry = await searchCache.cached(`r:${searchQuery}`, undefined, async () => {
      const allStations = await StationCoordinates.find({ stationName: searchRegex(searchQuery) })
        .limit(100)
        .lean();
      const groupedResults = {};

      // Same river names as /details/rivers, so a result opens that river's page.
      allStations.forEach(station => {
        const { riverName } = splitStationName(station.stationName);
        if (!riverName.toLowerCase().includes(searchQuery)) return;
        // Rivers such as the Red River exist in more than one province.
        const key = `${station.province}|${riverName}`;
        if (!groupedResults[key]) {
          groupedResults[key] = {
            stationName: riverName,
            station_id: station.station_id,
            province: station.province
          };
        }
      });

      return encodeJson(Object.values(groupedResults));
    });
    return await sendEncoded(req, res, entry);
  } catch (error) {
    console.error('Search error:', error);
    res.status(500).json({ error: 'An error occurred while searching' });
  }
};
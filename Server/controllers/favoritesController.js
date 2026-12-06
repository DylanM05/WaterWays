const Favorite = require('../models/Favorite');
const { handle } = require('../utilities/cache');

const cleanStr = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : null);
const riverFavoriteId = (province, riverName) =>
  `river:${Buffer.from(`${province}|${riverName.toLowerCase()}`).toString('base64url')}`;

const authHandle = (errMsg, fn) => handle(errMsg, (req, res) =>
  req.userId ? fn(req, res, String(req.userId)) : res.status(401).json({ error: 'Authentication required' })
);

exports.riverFavoriteId = riverFavoriteId;

exports.addFavorite = authHandle('Failed to add station to favorites', async (req, res, uid) => {
  const { stationId, stationName, province } = req.body || {};
  if (!stationId || typeof stationId !== 'string' || stationId.length > 64 || stationId.startsWith('river:')) {
    return res.status(400).json({ error: 'Valid station ID string is required' });
  }
  if (stationName != null && typeof stationName !== 'string') return res.status(400).json({ error: 'Station name must be a string' });
  if (province != null && typeof province !== 'string') return res.status(400).json({ error: 'Province must be a string' });
  const favorite = await Favorite.findOneAndUpdate(
    { userId: uid, stationId },
    { $setOnInsert: { userId: uid, stationId, favoriteType: 'station', stationName: cleanStr(stationName, 200) || `Station ${stationId}`, province: cleanStr(province, 32) || 'Unknown' } },
    { upsert: true, new: true, runValidators: true }
  );
  return res.status(201).json({ message: 'Station added to favorites', favorite });
});

exports.addRiverFavorite = authHandle('Failed to add river to favorites', async (req, res, uid) => {
  const { riverName, province, stations } = req.body || {};
  const cleanRiver = cleanStr(riverName, 200);
  const cleanProv = cleanStr(province, 32)?.toUpperCase();
  if (!cleanRiver || !cleanProv) return res.status(400).json({ error: 'River name and province are required' });
  if (!Array.isArray(stations) || !stations.length || stations.length > 500) {
    return res.status(400).json({ error: 'River must include between 1 and 500 stations' });
  }
  const byId = new Map();
  for (const s of stations) {
    const id = cleanStr(s?.stationId, 64);
    if (id) byId.set(id, {
      stationId: id, stationName: cleanStr(s.stationName, 200) ?? `Station ${id}`,
      province: cleanStr(s.province, 32) ?? cleanProv,
      latitude: cleanStr(s.latitude, 32), longitude: cleanStr(s.longitude, 32), section: cleanStr(s.section, 200)
    });
  }
  if (!byId.size) return res.status(400).json({ error: 'River contains no valid station IDs' });
  const stationId = riverFavoriteId(cleanProv, cleanRiver);
  const favorite = await Favorite.findOneAndUpdate(
    { userId: uid, stationId, favoriteType: 'river' },
    { $set: { userId: uid, stationId, favoriteType: 'river', riverName: cleanRiver, province: cleanProv, stations: [...byId.values()] } },
    { upsert: true, new: true, runValidators: true }
  );
  return res.status(201).json({ message: 'River added to favorites', favorite });
});

exports.removeRiverFavorite = authHandle('Failed to remove river from favorites', async (req, res, uid) => {
  const { favoriteId } = req.params;
  if (typeof favoriteId !== 'string' || !favoriteId.startsWith('river:')) return res.status(400).json({ error: 'Valid river favorite ID is required' });
  const deleted = await Favorite.findOneAndDelete({ userId: uid, stationId: favoriteId, favoriteType: 'river' });
  return deleted ? res.json({ message: 'River removed from favorites' }) : res.status(404).json({ error: 'River favorite not found' });
});

exports.removeFavorite = authHandle('Failed to remove station from favorites', async (req, res, uid) => {
  const { stationId } = req.params;
  if (!stationId || typeof stationId !== 'string') return res.status(400).json({ error: 'Valid station ID is required' });
  const deleted = await Favorite.findOneAndDelete({ userId: uid, stationId });
  return deleted ? res.json({ message: 'Station removed from favorites' }) : res.status(404).json({ error: 'Favorite not found' });
});

exports.getFavorites = authHandle('Failed to fetch favorites', async (req, res, uid) => {
  const filter = req.query.includeRivers === 'true' ? { userId: uid } : { userId: uid, favoriteType: { $ne: 'river' } };
  return res.json(await Favorite.find(filter).sort({ createdAt: -1 }).lean());
});

exports.checkFavorite = authHandle('Failed to check favorite status', async (req, res, uid) => {
  const { stationId } = req.params;
  if (!stationId || typeof stationId !== 'string') return res.status(400).json({ error: 'Valid station ID is required' });
  return res.json({ isFavorite: Boolean(await Favorite.exists({ userId: uid, stationId })) });
});

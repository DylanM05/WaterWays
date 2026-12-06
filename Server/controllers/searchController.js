const { brotliCompress, constants: zlibConstants, gzip } = require('node:zlib');
const { promisify } = require('node:util');
const StationCoordinates = require('../models/StationCoordinates');
const { splitStationName } = require('../utilities/riverNames');
const { boundedCache } = require('../utilities/boundedCache');

const MAX_QUERY_LENGTH = 100;
const SEARCH_CACHE_TTL_SECONDS = 5 * 60;
const COMPRESS_THRESHOLD_BYTES = 1024;

const gzipAsync = promisify(gzip);
const brAsync = promisify(brotliCompress);
const BR_OPTS = { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } };

const searchCache = boundedCache({ maxKeys: 500, stdTTL: SEARCH_CACHE_TTL_SECONDS, useClones: false });
const pendingSearches = new Map();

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

function encodeJson(value) {
  const json = JSON.stringify(value);
  return { json, buf: Buffer.from(json), etag: null, gzip: null, br: null };
}

function loadCached(key, load) {
  const cached = searchCache.get(key);
  if (cached !== undefined) return Promise.resolve(cached);

  let inflight = pendingSearches.get(key);
  if (!inflight) {
    inflight = Promise.resolve()
      .then(load)
      .then(value => {
        const entry = encodeJson(value);
        searchCache.set(key, entry, SEARCH_CACHE_TTL_SECONDS);
        return entry;
      })
      .finally(() => {
        pendingSearches.delete(key);
      });
    pendingSearches.set(key, inflight);
  }
  return inflight;
}

function compressEntry(entry, enc) {
  if (enc === 'br') {
    if (Buffer.isBuffer(entry.br)) return entry.br;
    if (entry.br === null) {
      entry.br = brAsync(entry.buf, BR_OPTS)
        .then(buf => { entry.br = buf; return buf; })
        .catch(() => { entry.br = null; return null; });
    }
    return entry.br;
  }
  if (enc === 'gzip') {
    if (Buffer.isBuffer(entry.gzip)) return entry.gzip;
    if (entry.gzip === null) {
      entry.gzip = gzipAsync(entry.buf)
        .then(buf => { entry.gzip = buf; return buf; })
        .catch(() => { entry.gzip = null; return null; });
    }
    return entry.gzip;
  }
  return null;
}

async function sendEncoded(req, res, entry) {
  if (!res.send) return res.json(JSON.parse(entry.json));

  // Cached JSON text/bytes, explicitly served as JSON; Helmet also sets nosniff.
  res.type('application/json; charset=utf-8');

  const makeTag = req.app?.get?.('etag fn');
  if (typeof makeTag === 'function' && !res.get?.('ETag')) {
    if (entry.etag === null) entry.etag = makeTag(entry.buf);
    res.set('ETag', entry.etag);
  }

  const compressible = req.method === 'GET'
    && entry.buf.length >= COMPRESS_THRESHOLD_BYTES
    && !res.get?.('Cache-Control')?.includes('no-transform');
  if (compressible) res.vary?.('Accept-Encoding');

  if (req.fresh) return res.status(304).end();

  let payload = req.acceptsEncodings ? entry.buf : entry.json;
  if (compressible) {
    const enc = req.acceptsEncodings?.('br', 'gzip', 'deflate', 'identity');
    if (enc === 'br' || enc === 'gzip') {
      const compressed = compressEntry(entry, enc);
      const resolved = Buffer.isBuffer(compressed) ? compressed : await compressed;
      if (resolved) {
        res.set('Content-Encoding', enc);
        payload = resolved;
      }
    }
  }

  // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write
  return res.send(payload);
}

function searchHandler(prefix, load) {
  return async (req, res) => {
    const query = readQuery(req, res);
    if (query === null) return;
    if (!query) return res.json([]);

    try {
      const key = `${prefix}:${query.toLowerCase()}`;
      const entry = await loadCached(key, () => load(query));
      return await sendEncoded(req, res, entry);
    } catch (error) {
      console.error('Search error:', error);
      return res.status(500).json({ error: 'An error occurred while searching' });
    }
  };
}

exports.searchStationByName = searchHandler('s', query =>
  StationCoordinates.find({ stationName: searchRegex(query) }).limit(20).lean()
);

exports.searchAllRivers = searchHandler('r', async rawQuery => {
  const searchQuery = rawQuery.toLowerCase();
  const allStations = await StationCoordinates.find({ stationName: searchRegex(searchQuery) })
    .select('stationName station_id province')
    .limit(100)
    .lean();
  const groupedResults = new Map();

  // Same river names as /details/rivers, so a result opens that river's page.
  for (const station of allStations) {
    const { riverName } = splitStationName(station.stationName);
    if (!riverName.toLowerCase().includes(searchQuery)) continue;
    // Rivers such as the Red River exist in more than one province.
    const key = `${station.province}|${riverName}`;
    if (!groupedResults.has(key)) {
      groupedResults.set(key, {
        stationName: riverName,
        station_id: station.station_id,
        province: station.province
      });
    }
  }

  return [...groupedResults.values()];
});

exports.resetSearchCache = () => {
  searchCache.flushAll();
  pendingSearches.clear();
};

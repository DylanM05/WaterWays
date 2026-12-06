const { brotliCompress, constants: zlibConstants, gzip } = require('node:zlib');
const { promisify } = require('node:util');

const gzipAsync = promisify(gzip);
const brAsync = promisify(brotliCompress);
const BR_OPTS = { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } };
const STATION_ID = /^[A-Za-z0-9_-]{1,32}$/;

class LruCache {
  constructor({ maxEntries = 2000, defaultTtlMs = 0 } = {}) {
    this.maxEntries = maxEntries;
    this.defaultTtlMs = defaultTtlMs;
    this.store = new Map();
    this.pending = new Map();
  }

  get(key) {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt && entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key, value, ttlSec) {
    const ttlMs = ttlSec === undefined ? this.defaultTtlMs : ttlSec * 1000;
    this.store.delete(key);
    while (this.store.size >= this.maxEntries) {
      this.store.delete(this.store.keys().next().value);
    }
    this.store.set(key, { value, expiresAt: ttlMs > 0 ? Date.now() + ttlMs : 0 });
  }

  cached(key, ttlSec, load, shouldCache = value => value !== undefined) {
    const hit = this.get(key);
    if (hit !== undefined) return Promise.resolve(hit);
    let inflight = this.pending.get(key);
    if (!inflight) {
      inflight = Promise.resolve().then(load).then(value => {
        if (shouldCache(value)) this.set(key, value, ttlSec);
        return value;
      }).finally(() => this.pending.delete(key));
      this.pending.set(key, inflight);
    }
    return inflight;
  }
}

function encodeJson(value) {
  const json = typeof value === 'string' ? value : JSON.stringify(value);
  return { json, buf: Buffer.from(json), etag: null, gzip: null, br: null };
}

async function sendEncoded(req, res, entry) {
  if (!res.send) return res.json(JSON.parse(entry.json));
  res.type('application/json');
  const makeTag = req.app?.get?.('etag fn');
  if (makeTag && !res.get?.('ETag')) res.set('ETag', entry.etag ??= makeTag(entry.buf));
  const compressible = req.method === 'GET' && entry.buf.length >= 1024 && !res.get?.('Cache-Control')?.includes('no-transform');
  if (compressible) res.vary?.('Accept-Encoding');
  if (req.fresh) return res.status(304).end();

  if (compressible) {
    const enc = req.acceptsEncodings?.('br', 'gzip', 'deflate', 'identity');
    if (enc === 'br' || enc === 'gzip') {
      const compressed = await (entry[enc] ??= (enc === 'br' ? brAsync(entry.buf, BR_OPTS) : gzipAsync(entry.buf))
        .catch(() => { entry[enc] = null; return null; }));
      if (compressed) {
        res.type('application/json; charset=utf-8');
        res.set('Content-Encoding', enc);
        return res.send(compressed);
      }
    }
  }
  return res.send(req.acceptsEncodings ? entry.buf : entry.json);
}

const handle = (errMsg, fn, extra) => async (req, res) => {
  try { return await fn(req, res); }
  catch (error) { console.error(errMsg, error); return res.status(500).json({ ...extra, error: errMsg }); }
};

const formatUtcTimestamp = date => date.toISOString().slice(0, 19).replace('T', ' ');
const isValidStationId = id => typeof id === 'string' && STATION_ID.test(id);

module.exports = { LruCache, encodeJson, formatUtcTimestamp, handle, isValidStationId, sendEncoded };

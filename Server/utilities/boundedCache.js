const NodeCache = require('node-cache');

// Strings, Buffers and pre-encoded responses (see responseCache.encodeJson) count by byte length.
const entrySize = value => (typeof value === 'string' ? Buffer.byteLength(value) : Buffer.isBuffer(value) ? value.length : value?.buf?.length || 0);

/**
 * A NodeCache holding at most maxKeys entries. NodeCache throws ECACHEFULL when a set would go past the
 * cap; here a full cache just doesn't store the new entry (an existing key is still replaced).
 * With maxBytes, string, Buffer and pre-encoded values are also counted by length, and one that would take
 * the total past it isn't stored (an older value under the same key is dropped, so it isn't served in its place).
 * cached(key, ttl, load) returns a hit, or runs load once for all concurrent callers and stores its result
 * (failures and undefined aren't stored). Pass useClones: false when values are pre-encoded responses, so
 * their lazily compressed bodies are kept.
 */
function boundedCache({ maxKeys, maxBytes, ...options }) {
  const cache = new NodeCache({ ...options, maxKeys });
  const set = cache.set.bind(cache);
  const store = (key, value, ttl) => {
    try {
      return set(key, value, ttl);
    } catch (error) {
      if (error.name !== 'ECACHEFULL') throw error;
      if (!cache.has(key)) return false;
      cache.del(key);
      return set(key, value, ttl);
    }
  };
  const pending = new Map();
  cache.cached = (key, ttl, load) => {
    const hit = cache.get(key);
    if (hit !== undefined) return Promise.resolve(hit);
    if (!pending.has(key)) {
      pending.set(key, Promise.resolve().then(load).then(value => {
        if (value !== undefined) cache.set(key, value, ttl);
        return value;
      }).finally(() => pending.delete(key)));
    }
    return pending.get(key);
  };
  if (!maxBytes) {
    cache.set = store;
    return cache;
  }

  const sizes = new Map();
  let bytes = 0;
  const forget = key => {
    bytes -= sizes.get(key) || 0;
    sizes.delete(key);
  };
  // Expired entries are deleted too, so this sees every value that leaves the cache.
  cache.on('del', forget);
  cache.on('flush', () => {
    sizes.clear();
    bytes = 0;
  });
  cache.set = (key, value, ttl) => {
    const size = entrySize(value);
    if (bytes - (sizes.get(key) || 0) + size > maxBytes) {
      cache.del(key);
      return false;
    }
    const stored = store(key, value, ttl);
    if (stored) {
      forget(key);
      sizes.set(key, size);
      bytes += size;
    }
    return stored;
  };
  return cache;
}

module.exports = { boundedCache };

const NodeCache = require('node-cache');

function entrySize(value) {
  if (typeof value === 'string') return value.length;
  if (Buffer.isBuffer(value)) return value.length;
  if (value && Buffer.isBuffer(value.buf)) return value.buf.length;
  return 0;
}

/**
 * A NodeCache holding at most maxKeys entries, with singleflight deduplication via `cached`.
 * NodeCache throws ECACHEFULL when a set would go past the cap; here a full cache just doesn't
 * store the new entry (an existing key is still replaced).
 * With maxBytes, string, Buffer, and pre-encoded response values are also counted by length, and
 * one that would take the total past it isn't stored (an older value under the same key is dropped,
 * so it isn't served in its place).
 */
function boundedCache({ maxKeys, maxBytes, ...options }) {
  const cache = new NodeCache({ useClones: false, ...options, maxKeys });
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

  if (maxBytes) {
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
  } else {
    cache.set = store;
  }

  const pending = new Map();
  cache.cached = (key, ttl, load, shouldCache = value => value !== undefined) => {
    const hit = cache.get(key);
    if (hit !== undefined) return Promise.resolve(hit);
    let inflight = pending.get(key);
    if (!inflight) {
      inflight = Promise.resolve().then(load).then(value => {
        if (shouldCache(value)) cache.set(key, value, ttl);
        return value;
      }).finally(() => pending.delete(key));
      pending.set(key, inflight);
    }
    return inflight;
  };

  return cache;
}

module.exports = { boundedCache };

const { brotliCompress, constants: zlibConstants, gzip } = require('node:zlib');
const { promisify } = require('node:util');

const gzipAsync = promisify(gzip);
const brAsync = promisify(brotliCompress);
const BR_OPTS = { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } };
const MIN_COMPRESS_BYTES = 1024;

function encodeJson(value) {
  return { buf: Buffer.from(JSON.stringify(value)), etag: null, gzip: null, br: null };
}

async function sendEncoded(req, res, entry) {
  if (!res.send) return res.json(JSON.parse(entry.buf));
  res.type('application/json; charset=utf-8');
  const makeTag = req.app?.get?.('etag fn');
  if (makeTag && !res.get?.('ETag')) res.set('ETag', entry.etag ??= makeTag(entry.buf));
  const compressible = req.method === 'GET'
    && entry.buf.length >= MIN_COMPRESS_BYTES
    && !res.get?.('Cache-Control')?.includes('no-transform');
  if (compressible) res.vary?.('Accept-Encoding');
  if (req.fresh) return res.status(304).end();

  if (compressible) {
    const encoding = req.acceptsEncodings?.('br', 'gzip', 'deflate', 'identity');
    if (encoding === 'br' || encoding === 'gzip') {
      // Concurrent requests can await the same compression job. Retry after a compression failure.
      entry[encoding] ??= (encoding === 'br' ? brAsync(entry.buf, BR_OPTS) : gzipAsync(entry.buf))
        .then(buf => (entry[encoding] = buf), () => { entry[encoding] = null; return null; });
      const compressed = await entry[encoding];
      if (compressed) {
        res.set('Content-Encoding', encoding);
        // Cached pre-compressed JSON buffer, explicitly served as JSON; Helmet also sets nosniff.
        // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write
        return res.send(compressed);
      }
    }
  }
  // Cached JSON buffer, explicitly served as JSON; Helmet also sets nosniff.
  // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write
  return res.send(entry.buf);
}

module.exports = { encodeJson, sendEncoded };

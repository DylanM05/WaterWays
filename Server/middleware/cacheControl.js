const cacheFor = maxAgeSeconds => (req, res, next) => {
  const writeHead = res.writeHead;
  res.writeHead = function (statusCode, ...args) {
    if (((statusCode >= 200 && statusCode < 300) || statusCode === 304) && !res.getHeader('Cache-Control')) {
      res.setHeader('Cache-Control', `public, max-age=${maxAgeSeconds}`);
    }
    return writeHead.call(this, statusCode, ...args);
  };
  next();
};

module.exports = { cacheFor };

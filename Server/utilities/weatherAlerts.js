const axios = require('axios');

const ALERTS_URL = 'https://api.weather.gc.ca/collections/weather-alerts/items';
const CACHE_MS = 5 * 60 * 1000;
const PAGE_SIZE = 10000;
const MAX_PAGES = 50;
const SEVERITY = { warning: 0, watch: 1, advisory: 2, statement: 3 };
const ringBoxes = new WeakMap();

let cache = { fetchedAt: 0, features: null };
let pending = null;

async function fetchAlertFeatures() {
  const features = [];
  for (let offset = 0, pages = 0; pages < MAX_PAGES; pages++) {
    const response = await axios.get(ALERTS_URL, { params: { f: 'json', limit: PAGE_SIZE, offset }, timeout: 30000 });
    const page = response.data?.features || [];
    features.push(...page);
    if (page.length < PAGE_SIZE) return features;
    offset += page.length;
  }
  return features;
}

async function activeAlertFeatures(now = Date.now()) {
  if (cache.features && now - cache.fetchedAt < CACHE_MS) return cache.features;
  if (!pending) {
    pending = fetchAlertFeatures()
      .then(features => ((cache = { fetchedAt: Date.now(), features }), features))
      .catch(error => {
        if (cache.features) {
          console.error('Weather alerts refresh failed; using the previous list:', error.message);
          return cache.features;
        }
        throw error;
      })
      .finally(() => { pending = null; });
  }
  return pending;
}

function ringBbox(ring) {
  let box = ringBoxes.get(ring);
  if (!box) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < ring.length; i++) {
      const [x, y] = ring[i];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    box = [minX, minY, maxX, maxY];
    ringBoxes.set(ring, box);
  }
  return box;
}

function insideRing(lon, lat, ring) {
  const box = ringBbox(ring);
  if (lon < box[0] || lon > box[2] || lat < box[1] || lat > box[3]) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[j];
    if ((y1 > lat) !== (y2 > lat) && lon < ((x2 - x1) * (lat - y1)) / (y2 - y1) + x1) inside = !inside;
  }
  return inside;
}

const insidePolygon = (lon, lat, [outline, ...holes]) =>
  Boolean(outline) && insideRing(lon, lat, outline) && !holes.some(hole => insideRing(lon, lat, hole));

function containsPoint(geometry, lon, lat) {
  if (geometry?.type === 'Polygon') return insidePolygon(lon, lat, geometry.coordinates);
  if (geometry?.type === 'MultiPolygon') return geometry.coordinates.some(p => insidePolygon(lon, lat, p));
  return false;
}

function alertsAt(features, lon, lat, now = Date.now()) {
  const alerts = new Map();
  for (const { properties: p = {}, geometry } of features) {
    if (!containsPoint(geometry, lon, lat)) continue;
    const expires = Date.parse(p.expiration_datetime);
    const status = String(p.status_en || '').toLowerCase();
    if ((Number.isFinite(expires) && expires <= now) || status.includes('end') || status.includes('cancel')) continue;

    const key = `${p.alert_code}|${p.alert_name_en}|${p.publication_datetime}`;
    if (!alerts.has(key)) {
      alerts.set(key, {
        type: p.alert_type || null,
        name: p.alert_name_en || 'Weather alert',
        colour: p.risk_colour_en || null,
        area: p.feature_name_en || null,
        issued: p.publication_datetime || null,
        expires: p.expiration_datetime || null,
        eventEnds: p.event_end_datetime || null,
        text: p.alert_text_en || ''
      });
    }
  }
  return [...alerts.values()].sort((a, b) =>
    (SEVERITY[a.type] ?? 9) - (SEVERITY[b.type] ?? 9) || String(b.issued).localeCompare(String(a.issued)));
}

function resetAlertCache() {
  cache = { fetchedAt: 0, features: null };
  pending = null;
}

module.exports = { activeAlertFeatures, alertsAt, containsPoint, resetAlertCache };

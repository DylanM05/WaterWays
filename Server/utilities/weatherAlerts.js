const axios = require('axios');

// Environment Canada's active weather alerts (warnings, watches, advisories, statements), each with the
// polygon it covers. The whole national list is small, so it's fetched once every few minutes and stations
// are matched against it here, rather than asking the API once per station.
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
    for (let i = 0; i < page.length; i++) features.push(page[i]);
    if (page.length < PAGE_SIZE) return features;
    offset += page.length;
  }
  return features;
}

/** The current national alert list; if a refresh fails, the last list is used rather than none. */
async function activeAlertFeatures(now = Date.now()) {
  if (cache.features && now - cache.fetchedAt < CACHE_MS) return cache.features;
  if (!pending) {
    pending = fetchAlertFeatures()
      .then(features => {
        cache = { fetchedAt: Date.now(), features };
        return features;
      })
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

// Cache each ring's [minLon, minLat, maxLon, maxLat] bbox so non-matching rings reject in 4 comparisons.
function ringBbox(ring) {
  let box = ringBoxes.get(ring);
  if (!box) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < ring.length; i++) {
      const point = ring[i];
      const x = point[0];
      const y = point[1];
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

// Ray casting: is the point inside this ring of [longitude, latitude] pairs?
function insideRing(longitude, latitude, ring) {
  if (!ring?.length) return false;
  const box = ringBbox(ring);
  if (longitude < box[0] || longitude > box[2] || latitude < box[1] || latitude > box[3]) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    const y1 = a[1];
    const y2 = b[1];
    if ((y1 > latitude) !== (y2 > latitude) && longitude < ((b[0] - a[0]) * (latitude - y1)) / (y2 - y1) + a[0]) {
      inside = !inside;
    }
  }
  return inside;
}

// A polygon's first ring is its outline; the rest are holes.
function insidePolygon(longitude, latitude, rings) {
  if (!rings?.length || !insideRing(longitude, latitude, rings[0])) return false;
  for (let i = 1; i < rings.length; i++) {
    if (insideRing(longitude, latitude, rings[i])) return false;
  }
  return true;
}

function containsPoint(geometry, longitude, latitude) {
  if (geometry?.type === 'Polygon') return insidePolygon(longitude, latitude, geometry.coordinates);
  if (geometry?.type === 'MultiPolygon') {
    const polygons = geometry.coordinates;
    if (!polygons) return false;
    for (let i = 0; i < polygons.length; i++) {
      if (insidePolygon(longitude, latitude, polygons[i])) return true;
    }
  }
  return false;
}

/** Alerts in effect at a point, most severe first, one entry per alert even where its areas overlap. */
function alertsAt(features, longitude, latitude, now = Date.now()) {
  const alerts = new Map();
  for (const { properties = {}, geometry } of features) {
    if (!containsPoint(geometry, longitude, latitude)) continue;
    const expires = Date.parse(properties.expiration_datetime);
    if (Number.isFinite(expires) && expires <= now) continue;
    const status = String(properties.status_en || '').toLowerCase();
    if (status.includes('end') || status.includes('cancel')) continue;

    const key = `${properties.alert_code}|${properties.alert_name_en}|${properties.publication_datetime}`;
    if (alerts.has(key)) continue;
    alerts.set(key, {
      type: properties.alert_type || null,
      name: properties.alert_name_en || 'Weather alert',
      colour: properties.risk_colour_en || null,
      area: properties.feature_name_en || null,
      issued: properties.publication_datetime || null,
      expires: properties.expiration_datetime || null,
      eventEnds: properties.event_end_datetime || null,
      text: properties.alert_text_en || ''
    });
  }
  if (!alerts.size) return [];
  return [...alerts.values()].sort((a, b) =>
    (SEVERITY[a.type] ?? 9) - (SEVERITY[b.type] ?? 9) || String(b.issued).localeCompare(String(a.issued)));
}

function resetAlertCache() {
  cache = { fetchedAt: 0, features: null };
  pending = null;
}

module.exports = { activeAlertFeatures, alertsAt, containsPoint, resetAlertCache };

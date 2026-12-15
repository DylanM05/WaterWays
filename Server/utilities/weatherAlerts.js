const axios = require('axios');

// Environment Canada's active weather alerts (warnings, watches, advisories, statements), each with the
// polygon it covers. The whole national list is small, so it's fetched once every few minutes and stations
// are matched against it here, rather than asking the API once per station.
const ALERTS_URL = 'https://api.weather.gc.ca/collections/weather-alerts/items';
const CACHE_MS = 5 * 60 * 1000;
const PAGE_SIZE = 10000;
const MAX_PAGES = 10; // the national list is well under one page; more than this means the API is misbehaving
const SEVERITY = { warning: 0, watch: 1, advisory: 2, statement: 3 };
const ringBoxes = new WeakMap(); // ring -> [minLon, minLat, maxLon, maxLat], kept while the cached list holds the ring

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
  throw new Error(`Weather alerts API returned ${MAX_PAGES} full pages without finishing`);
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

function ringBox(ring) {
  let box = ringBoxes.get(ring);
  if (!box) {
    box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of ring) {
      if (x < box[0]) box[0] = x;
      if (y < box[1]) box[1] = y;
      if (x > box[2]) box[2] = x;
      if (y > box[3]) box[3] = y;
    }
    ringBoxes.set(ring, box);
  }
  return box;
}

// Ray casting: is the point inside this ring of [longitude, latitude] pairs?
// Most alert areas are nowhere near the station, so a bounding-box check rejects them before walking every vertex.
function insideRing(longitude, latitude, ring) {
  const [west, south, east, north] = ringBox(ring);
  if (longitude < west || longitude > east || latitude < south || latitude > north) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[j];
    if ((y1 > latitude) !== (y2 > latitude) && longitude < ((x2 - x1) * (latitude - y1)) / (y2 - y1) + x1) {
      inside = !inside;
    }
  }
  return inside;
}

// A polygon's first ring is its outline; the rest are holes.
const insidePolygon = (longitude, latitude, [outline, ...holes]) =>
  Boolean(outline) && insideRing(longitude, latitude, outline) && !holes.some(hole => insideRing(longitude, latitude, hole));

function containsPoint(geometry, longitude, latitude) {
  if (geometry?.type === 'Polygon') return insidePolygon(longitude, latitude, geometry.coordinates);
  if (geometry?.type === 'MultiPolygon') return geometry.coordinates.some(polygon => insidePolygon(longitude, latitude, polygon));
  return false;
}

/** Alerts in effect at a point, most severe first, one entry per alert even where its areas overlap. */
function alertsAt(features, longitude, latitude, now = Date.now()) {
  const alerts = new Map();
  for (const { properties = {}, geometry } of features) {
    if (!containsPoint(geometry, longitude, latitude)) continue;
    const expires = Date.parse(properties.expiration_datetime);
    const status = String(properties.status_en || '').toLowerCase();
    if (Number.isFinite(expires) && expires <= now) continue;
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
  return [...alerts.values()].sort((a, b) =>
    (SEVERITY[a.type] ?? 9) - (SEVERITY[b.type] ?? 9) || String(b.issued).localeCompare(String(a.issued)));
}

function resetAlertCache() {
  cache = { fetchedAt: 0, features: null };
  pending = null;
}

module.exports = { activeAlertFeatures, alertsAt, containsPoint, resetAlertCache };

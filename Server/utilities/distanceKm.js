function coordinate(value, limit) {
  if (typeof value === 'string' && value.trim()) value = Number(value);
  return Number.isFinite(value) && Math.abs(value) <= limit ? value : null;
}

// Great-circle distance in kilometres, rounded to the nearest 100 m.
function distanceKm(station, site) {
  const lat = coordinate(station.latitude, 90);
  const lon = coordinate(station.longitude, 180);
  if (lat === null || lon === null) return null;

  const rad = Math.PI / 180;
  const a = Math.sin((site.latitude - lat) * rad / 2) ** 2
    + Math.cos(lat * rad) * Math.cos(site.latitude * rad) * Math.sin((site.longitude - lon) * rad / 2) ** 2;
  return Math.round(10 * 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)))) / 10;
}

module.exports = { distanceKm };

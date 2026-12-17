// Pair each site with a gauge on the same reach. Nearby rivers can share a name.
// Camera locations come from https://www.biotactic.com/world-map/ except Corbett’s Dam.
const cameras = [
  {
    station: '02GA048', name: 'Doon South', format: 'Live stream',
    url: 'https://www.biotactic.com/bravo-node-1/',
    latitude: 43.394455, longitude: -80.414399
  },
  {
    station: '02FB009', name: 'Thornbury Fishway', format: 'Seasonal stream',
    url: 'https://www.biotactic.com/bravo-node-10/',
    latitude: 44.561327, longitude: -80.451492
  },
  {
    station: '09AB001', name: 'Whitehorse Rapids', format: 'Summer stream',
    url: 'https://yukonenergy.ca/environment/conservation/whitehorse-fishladder-and-hatchery/fish-cam/',
    latitude: 60.693941, longitude: -135.040211
  },
  {
    // https://ganaraska-hiking-trail.org/wp-content/uploads/2022/03/Trail-Guide-Description-Pine-Ridge-20210913.docx.pdf
    station: '02HD012', name: 'Corbett’s Dam', format: 'Fish passage clips',
    url: 'https://www.riverwatcherdaily.is/?I=133',
    latitude: 43.968885, longitude: -78.295421
  },
  {
    station: '02FC001', name: 'Denny’s Dam', format: 'Archived footage',
    url: 'https://www.biotactic.com/bravo-node-11/',
    latitude: 44.504020, longitude: -81.330071
  }
];

function coordinate(value, limit) {
  if (typeof value === 'string' && value.trim()) value = Number(value);
  return Number.isFinite(value) && Math.abs(value) <= limit ? value : null;
}

// Great-circle distance in kilometres, rounded to the nearest 100 m.
function distanceKm(station, camera) {
  const lat = coordinate(station.latitude, 90);
  const lon = coordinate(station.longitude, 180);
  if (lat === null || lon === null) return null;

  const rad = Math.PI / 180;
  const a = Math.sin((camera.latitude - lat) * rad / 2) ** 2
    + Math.cos(lat * rad) * Math.cos(camera.latitude * rad) * Math.sin((camera.longitude - lon) * rad / 2) ** 2;
  return Math.round(10 * 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)))) / 10;
}

function fishCamerasFor(station) {
  return cameras.filter(camera => camera.station === station.station_id).map(camera => ({
    name: camera.name,
    format: camera.format,
    url: camera.url,
    distanceKm: distanceKm(station, camera)
  }));
}

module.exports = { fishCamerasFor };

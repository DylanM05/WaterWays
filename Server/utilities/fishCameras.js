// Pair each site with a gauge on the same reach. Nearby rivers can share a name.
// Leave station null for discovery-only sites. Never infer an association from proximity.
// Fishway locations: https://www.biotactic.com/world-map/ and https://www.riverwatcherdaily.is/Rivers
const cameras = [
  {
    station: '02GA048', province: 'ON', river: 'Grand River',
    kind: 'fish', name: 'Doon South', format: 'Live stream',
    url: 'https://www.biotactic.com/bravo-node-1/',
    latitude: 43.394455, longitude: -80.414399
  },
  {
    station: '02FB009', province: 'ON', river: 'Beaver River',
    kind: 'fish', name: 'Thornbury Fishway', format: 'Seasonal stream',
    url: 'https://www.biotactic.com/bravo-node-10/',
    latitude: 44.561327, longitude: -80.451492
  },
  {
    station: '09AB001', province: 'YT', river: 'Yukon River',
    kind: 'fish', name: 'Whitehorse Rapids', format: 'Summer stream',
    url: 'https://yukonenergy.ca/environment/conservation/whitehorse-fishladder-and-hatchery/fish-cam/',
    latitude: 60.693941, longitude: -135.040211
  },
  {
    // https://ganaraska-hiking-trail.org/wp-content/uploads/2022/03/Trail-Guide-Description-Pine-Ridge-20210913.docx.pdf
    station: '02HD012', province: 'ON', river: 'Ganaraska River',
    kind: 'fish', name: 'Corbett’s Dam', format: 'Fish passage clips',
    url: 'https://www.riverwatcherdaily.is/?I=133',
    latitude: 43.968885, longitude: -78.295421
  },
  {
    station: '02FC001', province: 'ON', river: 'Saugeen River',
    kind: 'fish', name: 'Denny’s Dam', format: 'Archived footage',
    url: 'https://www.biotactic.com/bravo-node-11/',
    latitude: 44.504020, longitude: -81.330071
  },
  {
    station: '02HD006', province: 'ON', river: 'Bowmanville Creek',
    kind: 'fish', name: 'Bowmanville Fish Ladder', format: 'Live stream',
    url: 'https://www.youtube.com/watch?v=GL5g-4sGqSg',
    latitude: 43.908091, longitude: -78.689130
  },
  {
    // The provider identifies Tsútswecw Park only. Use its salmon viewing area.
    station: '08LD001', province: 'BC', river: 'Adams River',
    kind: 'fish', name: 'Adams River Salmon Cam', format: 'Live stream',
    url: 'https://www.salmonsociety.com/multimedia/live-cam/',
    latitude: 50.90077, longitude: -119.57404, approximate: true
  },
  {
    station: null, province: 'BC', river: 'Little Campbell River',
    kind: 'fish', name: 'Little Campbell River', format: 'Live stream',
    url: 'https://www.biotactic.com/bravo-node-26/',
    latitude: 49.025265, longitude: -122.708256
  },
  {
    station: '02HB029', province: 'ON', river: 'Credit River',
    kind: 'fish', name: 'Streetsville Dam', format: 'Fish passage clips',
    url: 'https://www.riverwatcherdaily.is/?I=143',
    latitude: 43.5774, longitude: -79.7027
  },
  {
    station: '08NM050', province: 'BC', river: 'Okanagan River',
    kind: 'fish', name: 'Okanagan Lake Dam', format: 'Fish passage clips',
    url: 'https://www.riverwatcherdaily.is/?I=197',
    latitude: 49.50139, longitude: -119.6127
  },
  {
    station: '02YS005', province: 'NL', river: 'Terra Nova River',
    kind: 'fish', name: 'Big Falls', format: 'Fish passage clips',
    url: 'https://www.riverwatcherdaily.is/?I=198',
    latitude: 48.5387726, longitude: -54.1721039
  },
  {
    station: '02FC002', province: 'ON', river: 'Saugeen River',
    kind: 'fish', name: 'Maple Hill Dam', format: 'Archived footage',
    url: 'https://www.biotactic.com/maple-hill/',
    latitude: 44.143819, longitude: -81.066388
  },
  {
    station: '02GA048', province: 'ON', river: 'Grand River',
    kind: 'fish', name: 'Mannheim Weir', format: 'Archived footage',
    url: 'https://www.biotactic.com/bravo-node-2/',
    latitude: 43.412667, longitude: -80.416457
  },
  // CLOCA identifies these two streams by Water Survey of Canada gauge ID.
  {
    station: '02HC018', province: 'ON', river: 'Lynde Creek',
    kind: 'river', name: 'Whitby', format: 'Live stream',
    url: 'https://www.youtube.com/watch?v=zXclLt_5a9c',
    latitude: 43.875278, longitude: -78.960278
  },
  {
    station: '02HC055', province: 'ON', river: 'Lynde Creek',
    kind: 'river', name: 'Heber Down', format: 'Live stream',
    url: 'https://www.youtube.com/watch?v=D_CvVncqgI4',
    latitude: 43.931944, longitude: -78.988333
  },
  {
    // https://www.geowebcams.com/en/webcam/oshawa-creek-at-thomas-street
    station: '02HD008', province: 'ON', river: 'Oshawa Creek',
    kind: 'river', name: 'Thomas Street', format: 'Live stream',
    url: 'https://www.youtube.com/watch?v=-FhnWxPF9c4',
    latitude: 43.869938, longitude: -78.84603
  },
  {
    // Bullock’s Lodge, shown at town level. The Blackville gauge is over 50 km away.
    station: null, province: 'NB', river: 'Southwest Miramichi River',
    kind: 'river', name: 'Boiestown', format: 'Live stream',
    url: 'https://miramichisalmon.ca/river-cam/',
    latitude: 46.45416, longitude: -66.41709, approximate: true
  },
  {
    // Lodge coordinates published at https://www.countryhavenmiramichi.com/contact
    station: '01BO001', province: 'NB', river: 'Southwest Miramichi River',
    kind: 'river', name: 'Country Haven', format: 'Live stream',
    url: 'https://www.countryhavenmiramichi.com/livecam',
    latitude: 46.7546134, longitude: -65.7938518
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
  return cameras.filter(camera => camera.station && camera.station === station.station_id).map(camera => ({
    ...camera,
    distanceKm: camera.approximate ? null : distanceKm(station, camera)
  }));
}

module.exports = { cameras, fishCamerasFor };

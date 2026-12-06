const axios = require('axios');
const Favorite = require('../models/Favorite');
const StationArchive = require('../models/StationArchive');
const StationCoordinates = require('../models/StationCoordinates');
const StationData = require('../models/StationData');
const { runScript } = require('../utilities/database');

const CATALOGUE_URL = 'https://api.weather.gc.ca/collections/hydrometric-stations/items';
const REALTIME_URL = 'https://api.weather.gc.ca/collections/hydrometric-realtime/items';
const PROVINCES = new Set(['AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT']);
const OPTIONS = ['--apply', '--remove-discontinued', '--add-reporting', '--remove-dead'];
const MAX_PAGES = 200;

function distanceKm(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * rad / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin((lon2 - lon1) * rad / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

async function fetchCatalogue() {
  const { data } = await axios.get(CATALOGUE_URL, { params: { limit: 10000, f: 'json' }, timeout: 120000 });
  const features = data?.features || [];
  if (features.length >= 10000) throw new Error('The catalogue has more than 10,000 stations; add paging.');
  return features;
}

function compareWithCatalogue(stations, features) {
  const catalogue = new Map(features.map(f => [f.properties.STATION_NUMBER, f]));
  const listed = new Set(stations.map(s => s.station_id));
  const findings = { notInCatalogue: [], discontinued: [], noRealtimeFeed: [], renamed: [], moved: [], notListed: [], flags: [] };

  for (const station of stations) {
    const f = catalogue.get(station.station_id);
    if (!f) { findings.notInCatalogue.push(station); continue; }
    const { STATION_NAME: name, STATUS_EN: status, REAL_TIME: realtime } = f.properties;
    if (status !== 'Active') findings.discontinued.push({ station, status });
    else if (!realtime) findings.noRealtimeFeed.push({ station });
    if (station.realtime !== Boolean(realtime) || station.catalogueStatus !== status) {
      findings.flags.push({ station, realtime: Boolean(realtime), catalogueStatus: status });
    }
    if (name && name.trim().toUpperCase() !== String(station.stationName || '').trim().toUpperCase()) {
      findings.renamed.push({ station, name: name.trim() });
    }
    const [lon, lat] = f.geometry?.coordinates || [];
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      const ourLat = Number.parseFloat(station.latitude), ourLon = Number.parseFloat(station.longitude);
      const distance = Number.isFinite(ourLat) && Number.isFinite(ourLon) ? distanceKm(ourLat, ourLon, lat, lon) : Infinity;
      if (distance > 1) findings.moved.push({ station, latitude: lat, longitude: lon, distance });
    }
  }
  for (const [stationId, f] of catalogue) {
    if (!listed.has(stationId) && f.properties.STATUS_EN === 'Active' && f.properties.REAL_TIME) {
      const [longitude, latitude] = f.geometry?.coordinates || [];
      findings.notListed.push({ stationId, name: f.properties.STATION_NAME, province: f.properties.PROV_TERR_STATE_LOC, latitude, longitude });
    }
  }
  return findings;
}

async function applyCorrections(findings) {
  const updates = new Map();
  const add = (id, patch) => updates.set(id, { ...updates.get(id), ...patch });
  for (const { station, name } of findings.renamed) add(station._id, { stationName: name });
  for (const { station, latitude, longitude } of findings.moved) add(station._id, { latitude: String(latitude), longitude: String(longitude) });
  for (const { station, realtime, catalogueStatus } of findings.flags) add(station._id, { realtime, catalogueStatus });
  if (updates.size) {
    await StationCoordinates.bulkWrite([...updates.entries()].map(([_id, $set]) => ({ updateOne: { filter: { _id }, update: { $set } } })), { ordered: false });
  }
  return updates.size;
}

async function fetchReportingStations(hours = 3, now = new Date()) {
  const start = new Date(now.getTime() - hours * 3600e3);
  const reporting = new Set();
  for (let offset = 0, pages = 0; pages < MAX_PAGES; pages++) {
    const { data } = await axios.get(REALTIME_URL, {
      params: { f: 'json', skipGeometry: true, properties: 'STATION_NUMBER', limit: 10000, offset, datetime: `${start.toISOString()}/${now.toISOString()}` },
      timeout: 120000
    });
    const features = data?.features || [];
    for (const f of features) reporting.add(f.properties.STATION_NUMBER);
    if (features.length < 10000) return reporting;
    offset += features.length;
  }
  return reporting;
}

const stationsToAdd = (findings, reporting) => findings.notListed
  .filter(c => reporting.has(c.stationId) && PROVINCES.has(c.province) && Number.isFinite(c.latitude) && Number.isFinite(c.longitude) && c.name)
  .map(c => ({ stationName: c.name.trim(), station_id: c.stationId, province: c.province, latitude: String(c.latitude), longitude: String(c.longitude), realtime: true, catalogueStatus: 'Active' }));

const addStations = async stations => (stations.length ? (await StationCoordinates.insertMany(stations), stations.length) : 0);

async function findDeadStations(findings, reporting) {
  const dead = [];
  for (const station of findings.notInCatalogue) {
    if (reporting.has(station.station_id)) continue;
    const [r, a] = await Promise.all([StationData.exists({ station_id: station.station_id }), StationArchive.exists({ station_id: station.station_id })]);
    if (!r && !a) dead.push(station);
  }
  return dead;
}

const removeStations = async stations => (stations.length ? (await StationCoordinates.deleteMany({ _id: { $in: stations.map(s => s._id) } })).deletedCount || 0 : 0);
const removeDiscontinued = findings => removeStations(findings.discontinued.map(({ station }) => station));
const describe = s => `${s.station_id} ${s.stationName} (${s.province})`;

if (require.main === module) {
  runScript(async () => {
    const args = process.argv.slice(2);
    if (args.some(a => !OPTIONS.includes(a))) throw new Error(`Usage: node scripts/syncStationCatalogue.js [${OPTIONS.join('] [')}]`);
    const [stations, features, reporting] = await Promise.all([StationCoordinates.find().lean(), fetchCatalogue(), fetchReportingStations()]);
    const findings = compareWithCatalogue(stations, features);
    const dead = await findDeadStations(findings, reporting);
    const deadIds = new Set(dead.map(s => s.station_id));
    const additions = stationsToAdd(findings, reporting);

    console.log(`${stations.length} stations listed; ${features.length} in the catalogue.\n`);
    console.log(`Coordinates more than 1 km from the catalogue: ${findings.moved.length}`);
    findings.moved.sort((a, b) => b.distance - a.distance).forEach(({ station, latitude, longitude, distance }) =>
      console.log(`  ${describe(station)}: ${station.latitude}, ${station.longitude} -> ${latitude}, ${longitude} (${Math.round(distance)} km)`));
    console.log(`\nRenamed in the catalogue: ${findings.renamed.length}`);
    findings.renamed.forEach(({ station, name }) => console.log(`  ${describe(station)} -> ${name}`));
    console.log(`\nNot in the catalogue: ${findings.notInCatalogue.length}; ${dead.length} of them aren't reporting and have never had data (removed by --remove-dead):`);
    findings.notInCatalogue.forEach(s => console.log(`  ${describe(s)}${deadIds.has(s.station_id) ? ' (no data ever)' : ''}`));
    console.log(`\nDiscontinued (candidates to remove): ${findings.discontinued.length}`);
    findings.discontinued.forEach(({ station, status }) => console.log(`  ${describe(station)}: ${status}`));
    console.log(`\nActive but without a real-time feed, so they never show readings: ${findings.noRealtimeFeed.length}`);
    findings.noRealtimeFeed.forEach(({ station }) => console.log(`  ${describe(station)}`));
    console.log(`\nActive real-time stations not listed: ${findings.notListed.length}; ${additions.length} sent readings in the last 3 hours (added by --add-reporting):`);
    additions.forEach(s => console.log(`  ${describe(s)}`));
    console.log(`\nReal-time flags and statuses to record: ${findings.flags.length}`);

    if (args.includes('--remove-discontinued') && findings.discontinued.length) {
      const ids = findings.discontinued.map(({ station }) => station.station_id);
      const saved = await Favorite.countDocuments({ $or: [{ stationId: { $in: ids } }, { 'stations.stationId': { $in: ids } }] });
      if (saved) console.log(`\nNote: ${saved} saved favourite(s) include a discontinued station; they keep their snapshot.`);
      console.log(`Removed ${await removeDiscontinued(findings)} discontinued station(s).`);
    }
    if (args.includes('--remove-dead')) console.log(`\nRemoved ${await removeStations(dead)} station(s) that never had data.`);
    if (args.includes('--add-reporting')) console.log(`\nAdded ${await addStations(additions)} station(s); the next sync starts collecting their readings.`);
    if (args.includes('--apply')) console.log(`\nUpdated ${await applyCorrections(findings)} station(s).`);
    console.log(args.length ? '\nRestart the server (or deploy) to refresh cached river lists.' : '\nDry run. --apply corrects names and coordinates and records the real-time flags; --remove-discontinued, --add-reporting and --remove-dead act on the lists above.');
  });
}

module.exports = { addStations, applyCorrections, compareWithCatalogue, distanceKm, fetchReportingStations, findDeadStations, removeDiscontinued, removeStations, stationsToAdd };

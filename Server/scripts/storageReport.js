const { runScript } = require('../utilities/database');

const mb = bytes => `${(bytes / 1048576).toFixed(1)} MB`;

runScript(async db => {
  const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map(c => c.name).sort();
  const stats = await Promise.all(names.map(async name => {
    const [s] = await db.collection(name).aggregate([{ $collStats: { storageStats: {} } }]).toArray();
    const { count = 0, size = 0, storageSize = 0, totalIndexSize = 0, avgObjSize = 0 } = s?.storageStats || {};
    return { name, count, size, storageSize, totalIndexSize, avgObjSize };
  }));
  console.log('Collection                 Documents        Data        Disk     Indexes   Avg doc');
  for (const s of stats.sort((a, b) => (b.storageSize + b.totalIndexSize) - (a.storageSize + a.totalIndexSize))) {
    console.log(`${s.name.padEnd(24)} ${String(s.count).padStart(11)} ${mb(s.size).padStart(11)} ${mb(s.storageSize).padStart(11)} ${mb(s.totalIndexSize).padStart(11)} ${String(Math.round(s.avgObjSize)).padStart(7)} B`);
  }
  console.log(`\nTotal on disk, including indexes: ${mb(stats.reduce((sum, s) => sum + s.storageSize + s.totalIndexSize, 0))}`);

  const perDoc = s => (s.storageSize + s.totalIndexSize) / Math.max(s.count, 1);
  const raw = stats.find(s => s.name === 'stationdatas');
  const archive = stats.find(s => s.name === 'stationarchives');
  const stations = await db.collection('stationdatas').distinct('station_id');
  if (raw && stations.length) {
    const fullRaw = stations.length * 288 * 7;
    console.log(`\n${stations.length} stations with readings, up to 288 readings per station per day:`);
    const rawNow = `five-minute readings: ${mb(raw.storageSize + raw.totalIndexSize)} now, about ${mb(fullRaw * perDoc(raw))} once only 7 days are kept`;
    console.log(raw.count > fullRaw * 1.1
      ? `  ${rawNow}. Holding about ${Math.round(raw.count / (stations.length * 288))} days, so they haven't been thinned yet.`
      : `  ${rawNow} (${Math.round((raw.count / fullRaw) * 100)}% of that)`);
    if (archive) {
      const pd = perDoc(archive);
      console.log(`  hourly figures: about ${mb(stations.length * 23 * 24 * pd)} for days 8–30`);
      console.log(`  daily means: about ${mb(stations.length * 365 * pd)} once 12 months are kept`);
      console.log(`  monthly means: grow by about ${mb(stations.length * 12 * pd)} a year`);
    }
  }
}, 'Storage report failed');

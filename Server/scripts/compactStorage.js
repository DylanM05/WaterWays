const { runScript } = require('../utilities/database');

const mb = bytes => `${(bytes / 1048576).toFixed(1)} MB`;
const onDisk = async (db, name) => {
  const [stats] = await db.collection(name).aggregate([{ $collStats: { storageStats: {} } }]).toArray();
  return (stats?.storageStats?.storageSize || 0) + (stats?.storageStats?.totalIndexSize || 0);
};

runScript(async db => {
  for (const name of ['stationdatas', 'stationarchives']) {
    const before = await onDisk(db, name);
    console.log(`Compacting ${name} (${mb(before)} on disk)...`);
    try { await db.command({ compact: name }); }
    catch (error) { console.error(`  ${name} could not be compacted: ${error.message}`); continue; }
    const after = await onDisk(db, name);
    console.log(`  ${mb(before)} -> ${mb(after)} (${mb(Math.max(before - after, 0))} released)`);
  }
}, 'Compact failed');

const StationCoordinates = require('../models/StationCoordinates');
const StationData = require('../models/StationData');
const { allStationIds, runPool, runScript } = require('../utilities/database');
const { fillRecentGaps, syncStationRealtime } = require('../utilities/hydrometricData');

const USAGE = 'Usage: node scripts/backfillRecentRealtime.js <stationId|--all> [--full] [--dry-run] [--hours N]';

runScript(async () => {
  const args = process.argv.slice(2);
  const full = args.includes('--full');
  const dryRun = args.includes('--dry-run');
  const hIdx = args.indexOf('--hours');
  const lookbackHours = hIdx === -1 ? 168 : Number.parseInt(args[hIdx + 1], 10);
  const target = args.find((a, i) => !['--full', '--dry-run', '--hours'].includes(a) && i !== hIdx + 1);
  if (!target || (target !== '--all' && !/^[A-Za-z0-9]+$/.test(target)) || (full && dryRun) || !(lookbackHours > 0 && lookbackHours <= 720)) {
    throw new Error(USAGE);
  }
  await StationData.init();
  const stationIds = target === '--all' ? await allStationIds(StationCoordinates) : [target];
  const endDate = new Date();
  let complete = 0, withGaps = 0, missingHours = 0, fetched = 0, inserted = 0, modified = 0, failures = 0;

  await runPool(stationIds, 2, async stationId => {
    try {
      if (full) {
        const res = await syncStationRealtime(stationId, lookbackHours, endDate);
        fetched += res.records.length; inserted += res.inserted; modified += res.modified;
        console.log(`${stationId}: fetched ${res.records.length}, inserted ${res.inserted}, modified ${res.modified}.`);
        return;
      }
      const res = await fillRecentGaps(stationId, lookbackHours, endDate, { dryRun });
      if (!res.gaps.length) { complete++; return; }
      const hrs = res.gaps.reduce((t, g) => t + Math.round((g.end - g.start) / 3600e3), 0);
      withGaps++; missingHours += hrs; fetched += res.records.length; inserted += res.inserted; modified += res.modified;
      const summary = `${stationId}: ${res.storedCount} stored, ${res.gaps.length} gap(s), ~${hrs}h missing`;
      console.log(dryRun ? summary : `${summary}; fetched ${res.records.length}, inserted ${res.inserted}.`);
    } catch (error) {
      failures++;
      console.error(`${stationId}: backfill failed: ${error.message}`);
    }
  });

  console.log(full
    ? `Full backfill complete for ${stationIds.length} station(s): ${fetched} fetched, ${inserted} inserted, ${modified} modified, ${failures} failed.`
    : `${dryRun ? 'Dry run' : 'Gap fill'} complete for ${stationIds.length} station(s): ${complete} complete, ${withGaps} with gaps (~${missingHours}h missing in total)${dryRun ? '' : `, ${fetched} fetched, ${inserted} inserted`}, ${failures} failed.`);
  if (failures) process.exitCode = 1;
});

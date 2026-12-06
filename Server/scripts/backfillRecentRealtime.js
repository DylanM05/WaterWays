const StationCoordinates = require('../models/StationCoordinates');
const StationData = require('../models/StationData');
const { allStationIds, runPool, runScript } = require('../utilities/database');
const { fillRecentGaps, syncStationRealtime } = require('../utilities/hydrometricData');

// The API keeps 30 days; readings older than a week are rolled into hourly figures each night.
const DEFAULT_HOURS = 7 * 24;
const MAX_HOURS = 30 * 24;
const STATION_CONCURRENCY = 2;
const USAGE = 'Usage: node scripts/backfillRecentRealtime.js <stationId|--all> [--full] [--dry-run] [--hours N]\n'
    + '  default    fetch only time ranges missing from the window\n'
    + '  --full     refetch the whole window for each station\n'
    + '  --dry-run  report missing ranges without fetching or writing\n'
    + '  --hours N  window size in hours (default 168, i.e. 7 days; at most 720)';

const hours = milliseconds => Math.round(milliseconds / (60 * 60 * 1000));

if (require.main === module) {
    runScript(async (_db, { target, full, dryRun, lookbackHours }) => {
        await StationData.init();
        const stationIds = target === '--all' ? await allStationIds(StationCoordinates) : [target];
        const endDate = new Date();
        let complete = 0, withGaps = 0, missingHours = 0, fetched = 0, inserted = 0, modified = 0, failures = 0;

        await runPool(stationIds, STATION_CONCURRENCY, async stationId => {
            try {
                if (full) {
                    const result = await syncStationRealtime(stationId, lookbackHours, endDate);
                    fetched += result.records.length;
                    inserted += result.inserted;
                    modified += result.modified;
                    console.log(`${stationId}: fetched ${result.records.length}, inserted ${result.inserted}, modified ${result.modified}.`);
                    return;
                }

                const result = await fillRecentGaps(stationId, lookbackHours, endDate, { dryRun });
                if (!result.gaps.length) {
                    complete += 1;
                    return;
                }

                const stationMissingHours = result.gaps.reduce((total, gap) => total + hours(gap.end - gap.start), 0);
                withGaps += 1;
                missingHours += stationMissingHours;
                fetched += result.records.length;
                inserted += result.inserted;
                modified += result.modified;
                const summary = `${stationId}: ${result.storedCount} stored, ${result.gaps.length} gap(s), ~${stationMissingHours}h missing`;
                console.log(dryRun ? summary : `${summary}; fetched ${result.records.length}, inserted ${result.inserted}.`);
            } catch (error) {
                failures += 1;
                console.error(`${stationId}: backfill failed: ${error.message}`);
            }
        });

        console.log(full
            ? `Full backfill complete for ${stationIds.length} station(s): ${fetched} fetched, ${inserted} inserted, ${modified} modified, ${failures} failed.`
            : `${dryRun ? 'Dry run' : 'Gap fill'} complete for ${stationIds.length} station(s): ${complete} complete, ${withGaps} with gaps (~${missingHours}h missing in total)`
                + `${dryRun ? '' : `, ${fetched} fetched, ${inserted} inserted`}, ${failures} failed.`);
        if (failures) process.exitCode = 1;
    }, {
        logTarget: true,
        prepare: () => {
            const args = process.argv.slice(2);
            const full = args.includes('--full');
            const dryRun = args.includes('--dry-run');
            const hoursIndex = args.indexOf('--hours');
            const lookbackHours = hoursIndex === -1 ? DEFAULT_HOURS : Number.parseInt(args[hoursIndex + 1], 10);
            const target = args.find((arg, index) => !['--full', '--dry-run', '--hours'].includes(arg) && index !== hoursIndex + 1);
            if (!target || (target !== '--all' && !/^[A-Za-z0-9]+$/.test(target)) || (full && dryRun)
                || !(lookbackHours > 0 && lookbackHours <= MAX_HOURS)) {
                throw new Error(USAGE);
            }
            return { target, full, dryRun, lookbackHours };
        },
        apply: ({ dryRun }) => !dryRun
    });
}
